using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Streamarr.Core.Media;
using Streamarr.Core.Providers;

namespace Streamarr.Core.Indexers;

/// <summary>
/// The Prowlarr role (BRIEF §6.1 module 1): fans a query out concurrently to every
/// enabled indexer with a per-indexer timeout and full error isolation (one dead
/// indexer never fails the search), rate-limits per indexer, dedupes results by
/// normalized title + size, and serves repeats from a short-lived cache.
/// </summary>
public sealed class IndexerSearchService(
    IIndexerConfigStore configStore,
    INewznabClient client,
    IIndexerRateLimiter rateLimiter,
    SearchCache cache,
    IndexerSearchOptions options,
    TimeProvider? timeProvider = null,
    ILogger<IndexerSearchService>? logger = null,
    IIndexerLatencyRecorder? latencyRecorder = null,
    Func<TimeSpan, CancellationToken, Task>? retryDelay = null,
    IndexerPageLimits? pageLimits = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly ILogger _logger = logger ?? NullLogger<IndexerSearchService>.Instance;
    private readonly SemaphoreSlim _requestGate = new(Math.Max(1, options.MaxConcurrentIndexerRequests));
    private readonly ConcurrentDictionary<string, Lazy<Task<IndexerSearchResult>>> _inflight =
        new(StringComparer.Ordinal);
    private readonly Func<TimeSpan, CancellationToken, Task> _delay =
        retryDelay ?? ((delay, ct) => Task.Delay(delay, ct));

    public async Task<IndexerSearchResult> SearchAsync(NewznabQuery query, CancellationToken cancellationToken)
    {
        var effectiveQuery = query.Limit is null
            ? query with { Limit = options.DefaultLimit }
            : query;
        var cacheKey = effectiveQuery.CacheKey();
        if (cache.TryGet(cacheKey, out var cached))
        {
            _logger.LogDebug("Search cache hit");
            return cached with { FromCache = true };
        }

        var pending = _inflight.GetOrAdd(
            cacheKey,
            _ => new Lazy<Task<IndexerSearchResult>>(
                () => SearchUncachedAsync(query, cacheKey),
                LazyThreadSafetyMode.ExecutionAndPublication));
        var shared = pending.Value;
        _ = shared.ContinueWith(
            _ => _inflight.TryRemove(
                new KeyValuePair<string, Lazy<Task<IndexerSearchResult>>>(cacheKey, pending)),
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
        return await shared.WaitAsync(cancellationToken);
    }

    private async Task<IndexerSearchResult> SearchUncachedAsync(
        NewznabQuery query,
        string cacheKey)
    {
        if (cache.TryGet(cacheKey, out var cached))
            return cached with { FromCache = true };

        var indexers = EnabledIndexers();
        if (indexers.Length == 0)
            return IndexerSearchResult.Empty;

        // Fan out; each task is fully isolated and never throws (except on caller
        // cancellation) so a single failure can't abort Task.WhenAll.
        var tasks = indexers
            .Select(indexer => QueryOneAsync(indexer, query, CancellationToken.None))
            .ToArray();

        var perIndexer = await Task.WhenAll(tasks);

        var result = Complete(perIndexer);
        if (result.Outcomes.All(outcome => outcome.Succeeded))
            cache.Set(cacheKey, result);
        return result;
    }

    public async Task<IndexerSearchResult> SearchViewerAsync(
        NewznabQuery query, int maxPages, int maxResults, TimeSpan previewAfter,
        Func<IndexerSearchResult, Task> publish, CancellationToken ct)
    {
        var indexers = EnabledIndexers();
        var pages = indexers.Select(_ => new ConcurrentDictionary<int, NewznabSearchResponse>()).ToArray();
        var pending = Task.WhenAll(indexers.Select((indexer, i) =>
            QueryOneAsync(indexer, query, ct, maxPages, maxResults, (offset, page) => pages[i][offset] = page)));

        if (previewAfter > TimeSpan.Zero && !pending.IsCompleted)
        {
            using var timer = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var delay = Task.Delay(previewAfter, timer.Token);
            var completed = await Task.WhenAny(pending, delay);
            timer.Cancel();
            if (completed == delay && !ct.IsCancellationRequested)
            {
                var snapshot = indexers.Select((indexer, i) =>
                {
                    var releases = pages[i].OrderBy(p => p.Key)
                        .SelectMany(p => p.Value.Items)
                        .DistinctBy(item => item.Guid, StringComparer.Ordinal)
                        .Take(maxResults)
                        .Select(item => ToRelease(indexer, item))
                        .ToArray();
                    return Outcome(indexer, releases, IndexerOutcomeStatus.Succeeded, null, _time.GetTimestamp());
                }).ToArray();
                try
                {
                    await publish(BuildResult(snapshot));
                }
                finally
                {
                    await pending;
                }
            }
        }
        return Complete(await pending);
    }

    private IndexerConfig[] EnabledIndexers() => configStore.GetEnabled()
        .Take(Math.Max(1, options.MaxIndexersPerSearch))
        .ToArray();

    private IndexerSearchResult Complete(IReadOnlyList<IndexerResult> perIndexer)
    {
        foreach (var r in perIndexer)
        {
            latencyRecorder?.Record(
                r.Outcome.IndexerId,
                r.Outcome.IndexerName,
                r.Outcome.Elapsed.TotalMilliseconds,
                r.Outcome.Succeeded);
        }
        return BuildResult(perIndexer);
    }

    private static IndexerSearchResult BuildResult(IReadOnlyList<IndexerResult> perIndexer) => new()
    {
        Releases = Dedupe(perIndexer),
        Outcomes = perIndexer.Select(r => r.Outcome).ToArray(),
    };

    private async Task<IndexerResult> QueryOneAsync(
        IndexerConfig indexer, NewznabQuery query, CancellationToken cancellationToken,
        int maxPages = 100, int maxResults = int.MaxValue, Action<int, NewznabSearchResponse>? publish = null)
    {
        var started = _time.GetTimestamp();
        var advertisedLimit = pageLimits?.GetMax(indexer);
        var limit = query.Limit is { } requested ? Math.Min(requested, advertisedLimit ?? requested) : advertisedLimit ?? options.DefaultLimit;
        query = query with { Limit = Math.Min(limit, maxResults) };
        var concurrency = Math.Max(1, options.PerIndexerPageConcurrency);
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var retries = options.TransientRetryCount;
        lifetime.CancelAfter(options.PerIndexerTimeout * (1 + retries) + options.RetryMaxDelay * retries);

        var first = await FetchPageAsync(indexer, query, concurrency, lifetime.Token, cancellationToken);
        if (first.Response is not { } initial)
            return Outcome(indexer, [], first.Status, null, started);

        var collected = new List<Release>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        Add(query.Offset, initial);
        var stride = initial.Items.Count;
        var total = initial.Total ?? 0;
        var status = IndexerOutcomeStatus.Succeeded;
        var offset = (long)query.Offset + stride;
        var remaining = stride == 0 ? 0 : (int)Math.Min(maxPages - 1, (maxResults - 1L) / stride);
        while (stride > 0 && offset < total && remaining > 0 && !lifetime.IsCancellationRequested)
        {
            var count = Math.Min(Math.Min(concurrency, remaining), (int)((total - offset + stride - 1) / stride));
            var offsets = Enumerable.Range(0, count).Select(i => (int)(offset + (long)i * stride)).ToArray();
            var pages = await Task.WhenAll(offsets.Select(at => FetchPageAsync(indexer,
                query with { Offset = at }, concurrency, lifetime.Token, cancellationToken,
                response => publish?.Invoke(at, response))));
            var before = collected.Count;
            var batchFailed = false;
            for (var i = 0; i < pages.Length; i++)
            {
                var page = pages[i];
                if (page.Response is not { } response)
                {
                    if (status == IndexerOutcomeStatus.Succeeded)
                        status = page.Status;
                    batchFailed = true;
                    continue;
                }

                if (response.Offset is { } reported && reported != offsets[i])
                    continue;
                Add(offsets[i], response, publishPage: false);
                total = response.Total ?? total;
            }
            if (collected.Count == before && !batchFailed)
                break;
            remaining -= count;
            offset += (long)stride * count;
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (lifetime.IsCancellationRequested && offset < total && remaining > 0 && status == IndexerOutcomeStatus.Succeeded)
            status = IndexerOutcomeStatus.TimedOut;
        return Outcome(indexer, collected, status, initial.Total, started);

        void Add(int at, NewznabSearchResponse response, bool publishPage = true)
        {
            foreach (var item in response.Items)
                if (collected.Count < maxResults && seen.Add(item.Guid))
                    collected.Add(ToRelease(indexer, item));
            if (publishPage)
                publish?.Invoke(at, response);
        }
    }

    private async Task<Page> FetchPageAsync(
        IndexerConfig indexer, NewznabQuery query, int concurrency, CancellationToken lifetime, CancellationToken caller,
        Action<NewznabSearchResponse>? publish = null)
    {
        var maxAttempts = 1 + options.TransientRetryCount;
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
                timeout.CancelAfter(options.PerIndexerTimeout);
                using var admission = await rateLimiter.AcquireAsync(indexer.Id, concurrency, timeout.Token);
                await _requestGate.WaitAsync(timeout.Token);
                try
                {
                    var response = await client.SearchAsync(indexer, query, timeout.Token);
                    if (response.Offset is null || response.Offset == query.Offset)
                        publish?.Invoke(response);
                    return new Page(response, IndexerOutcomeStatus.Succeeded);
                }
                catch (NewznabRequestException error) when (error.RateLimited)
                {
                    rateLimiter.BackOff(indexer.Id, error.RetryAfter);
                    throw;
                }
                finally
                {
                    _requestGate.Release();
                }
            }
            catch (Exception error) when (error is OperationCanceledException or NewznabRequestException { IsTransient: true } or IOException)
            {
                caller.ThrowIfCancellationRequested();
                if (attempt >= maxAttempts || lifetime.IsCancellationRequested)
                    return PageFailed(indexer, query.Offset, attempt, error);
                try
                {
                    var retry = error as NewznabRequestException;
                    await WaitToRetryAsync(indexer, attempt, maxAttempts, error.GetType().Name, retry?.RetryAfter, lifetime);
                }
                catch (OperationCanceledException cancelled)
                {
                    caller.ThrowIfCancellationRequested();
                    return PageFailed(indexer, query.Offset, attempt, cancelled);
                }
            }
            catch (Exception error)
            {
                return PageFailed(indexer, query.Offset, attempt, error);
            }
        }
    }

    private Page PageFailed(IndexerConfig indexer, int offset, int attempts, Exception error)
    {
        _logger.LogWarning("Indexer {Indexer} failed at offset {Offset} after {Attempts} attempt(s) with {FailureType}",
            indexer.Name, offset, attempts, error.GetType().Name);
        return new Page(null, error is OperationCanceledException ? IndexerOutcomeStatus.TimedOut : IndexerOutcomeStatus.Failed);
    }

    private async Task WaitToRetryAsync(
        IndexerConfig indexer,
        int attempt,
        int maxAttempts,
        string failureType,
        TimeSpan? retryAfter,
        CancellationToken cancellationToken)
    {
        var capMs = options.RetryMaxDelay.TotalMilliseconds;
        var exponentialMs = options.RetryBaseDelay.TotalMilliseconds * Math.Pow(2, attempt - 1);
        var jitteredMs = exponentialMs * (0.8 + Random.Shared.NextDouble() * 0.4);
        var requestedMs = retryAfter is { } advertised && advertised > TimeSpan.Zero
            ? advertised.TotalMilliseconds
            : jitteredMs;
        var delay = TimeSpan.FromMilliseconds(Math.Min(requestedMs, capMs));
        _logger.LogDebug(
            "Indexer {Indexer} transient {FailureType}; retrying (attempt {Attempt}/{Max}) after {DelayMs} ms",
            indexer.Name,
            failureType,
            attempt,
            maxAttempts,
            (int)delay.TotalMilliseconds);
        await _delay(delay, cancellationToken);
    }

    private IndexerResult Outcome(
        IndexerConfig indexer, IReadOnlyList<Release> releases, IndexerOutcomeStatus status, int? total, long started)
        => new(indexer, releases, new IndexerOutcome
        {
            IndexerId = indexer.Id,
            IndexerName = indexer.Name,
            Status = status,
            ItemCount = releases.Count,
            TotalCount = total,
            Elapsed = _time.GetElapsedTime(started),
            Error = status switch
            {
                IndexerOutcomeStatus.TimedOut => "Timed out",
                IndexerOutcomeStatus.Failed => "Indexer request failed",
                _ => null,
            },
        });

    private sealed record Page(NewznabSearchResponse? Response, IndexerOutcomeStatus Status);

    /// <summary>
    /// Dedupe by normalized title + size, keeping the copy from the highest-priority
    /// indexer (results already arrive in priority order). Ties on title+size across
    /// indexers collapse to one release (BRIEF §6.1).
    /// </summary>
    private static IReadOnlyList<Release> Dedupe(IReadOnlyList<IndexerResult> perIndexer)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<Release>();

        foreach (var indexerResult in perIndexer)
        {
            foreach (var release in indexerResult.Releases)
            {
                var key = $"{NewznabQuery.NormalizeTerm(release.Title)}|{release.SizeBytes}";
                if (seen.Add(key))
                    result.Add(release);
            }
        }

        return result;
    }

    private Release ToRelease(IndexerConfig indexer, NewznabItem item)
    {
        var postedAt = item.UsenetDate ?? item.PublishDate;
        var ageDays = postedAt is { } posted
            ? Math.Max(0, (int)(_time.GetUtcNow() - posted).TotalDays)
            : 0;

        return new Release
        {
            ReleaseId = ReleaseId(indexer.Id, item.Guid),
            Title = item.Title,
            Indexer = indexer.Name,
            IndexerId = indexer.Id,
            SizeBytes = item.SizeBytes,
            Grabs = item.Grabs,
            AgeDays = ageDays,
            NzbUrl = item.NzbUrl,
        };
    }

    /// <summary>Stable release id: sha256 of the config id + indexer guid (BRIEF §6.2).</summary>
    internal static string ReleaseId(string indexerId, string guid)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes($"{indexerId}\n{guid}"));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    private sealed record IndexerResult(IndexerConfig Indexer, IReadOnlyList<Release> Releases, IndexerOutcome Outcome);
}
