using System.Collections.Concurrent;
using Streamarr.Core.Indexers;
using Streamarr.Core.Providers;

namespace Streamarr.Core.Tests.Indexers;

public class IndexerSearchServiceTests
{
    private static readonly NewznabQuery Query = new() { Term = "example movie" };

    private static IndexerSearchService Service(
        INewznabClient client,
        IEnumerable<IndexerConfig> indexers,
        IndexerSearchOptions? options = null,
        TimeProvider? time = null,
        SearchCache? cache = null)
    {
        options ??= new IndexerSearchOptions { PerIndexerRateLimitMilliseconds = 0 };
        time ??= TimeProvider.System;
        var limiter = new IndexerRateLimiter(options.RateLimitInterval, time);
        cache ??= new SearchCache(options.CacheTtl, time);
        return new IndexerSearchService(new InMemoryIndexerConfigStore(indexers), client, limiter, cache, options, time);
    }

    [Theory]
    [InlineData(false, 262, 3)]
    [InlineData(true, 100, 3)]
    public async Task Pagination_LoadsAllPages_AndStopsWhenIndexerIgnoresOffset(
        bool ignoresOffset, int expectedItems, int expectedRequests)
    {
        var offsets = new ConcurrentBag<int>();
        var handler = new StubHttpMessageHandler(request =>
        {
            var offsetParameter = request.RequestUri!.Query.TrimStart('?').Split('&')
                .FirstOrDefault(parameter => parameter.StartsWith("offset="));
            var offset = offsetParameter is null ? 0 : int.Parse(offsetParameter[7..]);
            offsets.Add(offset);
            var start = ignoresOffset ? 0 : offset;
            var items = string.Concat(Enumerable.Range(start, Math.Min(100, 262 - start))
                .Select(i => $"<item><title>Example.S06E{i:000}.WEB-DL</title><guid>{i}</guid><enclosure url='https://alpha.example/{i}' length='{1000 + i}' type='application/x-nzb'/></item>"));
            return StubHttpMessageHandler.Xml(
                $"<rss xmlns:newznab='http://www.newznab.com/DTD/2010/feeds/attributes/'><channel><newznab:response offset='{start}' total='262'/>{items}</channel></rss>");
        });
        var client = new NewznabClient(new HttpClient(handler));
        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")])
            .SearchAsync(new NewznabQuery { Kind = NewznabSearchKind.Tv, Season = 6 }, CancellationToken.None);

        Assert.Equal(expectedItems, result.Releases.Count);
        Assert.Equal(expectedItems, Assert.Single(result.Outcomes).ItemCount);
        Assert.Equal(262, Assert.Single(result.Outcomes).TotalCount);
        Assert.Equal(expectedRequests, offsets.Count);
        Assert.Equal(Enumerable.Range(0, expectedRequests).Select(i => i * 100), offsets.Order());
    }

    [Fact]
    public async Task Pages_RunConcurrently_AndMergeByOffset_DedupingGuids()
    {
        var offsetTwoStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var client = new PagingClient(async (query, ct) =>
        {
            if (query.Offset == 2)
                await offsetTwoStarted.Task.WaitAsync(ct);
            if (query.Offset == 4)
                offsetTwoStarted.SetResult();
            return Feed(query.Offset, 6, query.Offset switch { 0 => [0, 1], 2 => [1, 3], _ => [4, 5] });
        });
        var options = new IndexerSearchOptions { PerIndexerPageConcurrency = 2, PerIndexerRateLimitMilliseconds = 0 };
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")], options).SearchAsync(Query, timeout.Token);

        Assert.Equal(["0", "1", "3", "4", "5"], result.Releases.Select(r => r.Title));
        Assert.True(Assert.Single(result.Outcomes).Succeeded);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task PageFailure_RetriesOnlyThatOffset_AndKeepsOtherPages(bool recovers)
    {
        var requests = new ConcurrentDictionary<int, int>();
        var client = new PagingClient((query, _) =>
        {
            var attempts = requests.AddOrUpdate(query.Offset, 1, (_, count) => count + 1);
            if (query.Offset == 2 && (!recovers || attempts == 1))
                throw new NewznabRequestException("Temporary failure");
            return Task.FromResult(Feed(query.Offset, 6, [query.Offset, query.Offset + 1]));
        });
        var options = new IndexerSearchOptions
        {
            PerIndexerRateLimitMilliseconds = 0,
            MaxTransientRetries = 1,
            RetryBaseDelayMilliseconds = 0,
            RetryMaxDelayMilliseconds = 0,
        };
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")], options);
        var result = await service.SearchAsync(Query, default);

        Assert.Equal([1, 2, 1], requests.OrderBy(pair => pair.Key).Select(pair => pair.Value));
        Assert.Equal(recovers, Assert.Single(result.Outcomes).Succeeded);
        Assert.Equal(recovers ? ["0", "1", "2", "3", "4", "5"] : new[] { "0", "1", "4", "5" },
            result.Releases.Select(r => r.Title));
    }

    [Theory]
    [InlineData(4, 8, 4)]
    [InlineData(8, 4, 3)]
    public async Task Pagination_UsesUpdatedTotalForLaterBatches(int initial, int updated, int expectedRequests)
    {
        var offsets = new ConcurrentBag<int>();
        var client = new PagingClient((query, _) =>
        {
            offsets.Add(query.Offset);
            var total = query.Offset == 0 ? initial : updated;
            return Task.FromResult(Feed(query.Offset, total,
                Enumerable.Range(query.Offset, Math.Clamp(total - query.Offset, 0, 2)).ToArray()));
        });
        var options = new IndexerSearchOptions { PerIndexerPageConcurrency = 2, PerIndexerRateLimitMilliseconds = 0 };
        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")], options).SearchAsync(Query, default);

        Assert.Equal(updated, result.Releases.Count);
        Assert.Equal(Enumerable.Range(0, expectedRequests).Select(i => i * 2), offsets.Order());
    }

    [Fact]
    public async Task BogusTotal_StillStopsAfterOneHundredOffsets()
    {
        var offsets = new ConcurrentBag<int>();
        var client = new PagingClient((query, _) =>
        {
            offsets.Add(query.Offset);
            return Task.FromResult(Feed(query.Offset, int.MaxValue, [query.Offset]));
        });
        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")]).SearchAsync(Query, default);

        Assert.Equal(Enumerable.Range(0, 100), offsets.Order());
        Assert.Equal(100, result.Releases.Count);
    }

    [Fact]
    public async Task CachedCaps_SetPageSize_WithoutAnExtraLookup()
    {
        var indexer = NewznabFixtures.Indexer("Alpha");
        var limits = new IndexerPageLimits(TimeProvider.System);
        var handler = new StubHttpMessageHandler(request =>
        {
            var query = request.RequestUri!.Query;
            if (query.Contains("t=caps", StringComparison.Ordinal))
                return StubHttpMessageHandler.Xml("<caps><limits max='400'/></caps>");
            Assert.Contains("limit=400", query);
            return StubHttpMessageHandler.Xml("<rss><channel/></rss>");
        });
        using var http = new HttpClient(handler);
        var client = new NewznabClient(http, pageLimits: limits);
        await client.GetCapabilitiesAsync(indexer, default);
        var options = new IndexerSearchOptions { PerIndexerRateLimitMilliseconds = 0 };
        var service = new IndexerSearchService(new InMemoryIndexerConfigStore([indexer]), client,
            new IndexerRateLimiter(TimeSpan.Zero), new SearchCache(TimeSpan.Zero), options, pageLimits: limits);

        await service.SearchAsync(Query, default);
        Assert.Equal(2, handler.Requests.Count);
    }

    private static NewznabSearchResponse Feed(int offset, int total, int[] items)
        => new()
        {
            Offset = offset,
            Total = total,
            Items = items.Select(i => FakeNewznabClient.Item(i.ToString(), 1000 + i, i.ToString())).ToArray(),
        };

    private sealed class PagingClient(Func<NewznabQuery, CancellationToken, Task<NewznabSearchResponse>> search) : INewznabClient
    {
        public Task<NewznabCapabilities> GetCapabilitiesAsync(IndexerConfig indexer, CancellationToken ct)
            => throw new InvalidOperationException("The search must not ask for caps.");

        public Task<NewznabSearchResponse> SearchAsync(IndexerConfig indexer, NewznabQuery query, CancellationToken ct)
            => search(query, ct);
    }

    [Fact]
    public async Task FanOut_MergesReleasesFromEveryEnabledIndexer()
    {
        var client = new FakeNewznabClient()
            .ReturnsTotal("Alpha", 750, FakeNewznabClient.Item("Alpha.Release.2021-A", 1000, "a"))
            .Returns("Beta", FakeNewznabClient.Item("Beta.Release.2021-B", 2000, "b"));

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)])
            .SearchAsync(Query, CancellationToken.None);

        Assert.Equal(2, result.Releases.Count);
        Assert.Contains(result.Outcomes, o => o.IndexerName == "Alpha" && o.Succeeded);
        Assert.Contains(result.Outcomes, o => o.IndexerName == "Beta" && o.Succeeded);
        Assert.Equal(750, result.Outcomes.Single(o => o.IndexerName == "Alpha").TotalCount);
        Assert.Null(result.Outcomes.Single(o => o.IndexerName == "Beta").TotalCount);
        Assert.Contains(result.Releases, release => release.IndexerId == "alpha");
        Assert.Contains(result.Releases, release => release.IndexerId == "beta");
        Assert.False(result.FromCache);
    }

    [Fact]
    public void ReleaseId_IsBoundToStableIndexerConfigId_NotDisplayName()
    {
        var beforeRename = IndexerSearchService.ReleaseId("indexer-config-id", "upstream-guid");
        var afterRename = IndexerSearchService.ReleaseId("indexer-config-id", "upstream-guid");
        var anotherIndexer = IndexerSearchService.ReleaseId("other-config-id", "upstream-guid");

        Assert.Equal(beforeRename, afterRename);
        Assert.NotEqual(beforeRename, anotherIndexer);
    }

    [Fact]
    public async Task FanOut_DisabledIndexerIsNotQueried()
    {
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));

        var result = await Service(client,
                [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1, enabled: false)])
            .SearchAsync(Query, CancellationToken.None);

        Assert.Single(result.Releases);
        Assert.Single(result.Outcomes);
        Assert.Equal(1, client.SearchCallCount);
    }

    [Fact]
    public async Task FanOut_CapsIndexerCountAndProcessWideConcurrency()
    {
        var options = new IndexerSearchOptions
        {
            PerIndexerRateLimitMilliseconds = 0,
            MaxIndexersPerSearch = 4,
            MaxConcurrentIndexerRequests = 2,
        };
        var indexers = Enumerable.Range(0, 6)
            .Select(i => NewznabFixtures.Indexer($"Indexer{i}", i))
            .ToArray();
        var client = new FakeNewznabClient();
        foreach (var indexer in indexers)
            client.Delays(indexer.Name, TimeSpan.FromMilliseconds(30));

        var result = await Service(client, indexers, options)
            .SearchAsync(Query, CancellationToken.None);

        Assert.Equal(4, result.Outcomes.Count);
        Assert.Equal(4, client.SearchCallCount);
        Assert.InRange(client.MaxObservedConcurrentCalls, 1, 2);
    }

    [Fact]
    public async Task Dedupe_ByNormalizedTitleAndSize_KeepsHigherPriorityIndexer()
    {
        // same normalized title + size on both indexers; alpha has the better priority
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Example.Movie.2021.1080p.WEB-DL-GROUP", 5000, "a"))
            .Returns("Beta", FakeNewznabClient.Item("example.movie.2021.1080p.web-dl-group", 5000, "b"));

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)])
            .SearchAsync(Query, CancellationToken.None);

        var release = Assert.Single(result.Releases);
        Assert.Equal("Alpha", release.Indexer);
        // both indexers still report their raw item count in the outcomes
        Assert.All(result.Outcomes, o => Assert.Equal(1, o.ItemCount));
    }

    [Fact]
    public async Task Dedupe_DifferentSize_IsNotCollapsed()
    {
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Example.Movie.2021-GROUP", 5000, "a"))
            .Returns("Beta", FakeNewznabClient.Item("Example.Movie.2021-GROUP", 5001, "b"));

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)])
            .SearchAsync(Query, CancellationToken.None);

        Assert.Equal(2, result.Releases.Count);
    }

    [Fact]
    public async Task ErrorIsolation_OneIndexerThrows_OthersStillReturn()
    {
        var client = new FakeNewznabClient()
            .Throws("Alpha", new NewznabRequestException("boom"))
            .Returns("Beta", FakeNewznabClient.Item("Beta.Release-B", 2000, "b"));

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)])
            .SearchAsync(Query, CancellationToken.None);

        var release = Assert.Single(result.Releases);
        Assert.Equal("Beta", release.Indexer);

        var alpha = result.Outcomes.Single(o => o.IndexerName == "Alpha");
        Assert.Equal(IndexerOutcomeStatus.Failed, alpha.Status);
        Assert.Equal("Indexer request failed", alpha.Error);
    }

    [Fact]
    public async Task TransientFailure_IsRetriedAndSuccessfulAttemptIsReturned()
    {
        var client = new FakeNewznabClient()
            .FailsThenReturns(
                "Alpha",
                1,
                new NewznabRequestException("temporary", isTransient: true),
                FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var options = new IndexerSearchOptions
        {
            PerIndexerRateLimitMilliseconds = 0,
            MaxTransientRetries = 2,
            RetryBaseDelayMilliseconds = 0,
            RetryMaxDelayMilliseconds = 0,
        };

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")], options)
            .SearchAsync(Query, CancellationToken.None);

        Assert.Single(result.Releases);
        Assert.True(Assert.Single(result.Outcomes).Succeeded);
        Assert.Equal(2, client.SearchCallCount);
    }

    [Fact]
    public async Task PermanentFailure_IsNotRetried()
    {
        var client = new FakeNewznabClient()
            .Throws("Alpha", new NewznabRequestException("unauthorized", isTransient: false));
        var options = new IndexerSearchOptions
        {
            PerIndexerRateLimitMilliseconds = 0,
            MaxTransientRetries = 2,
            RetryBaseDelayMilliseconds = 0,
        };

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")], options)
            .SearchAsync(Query, CancellationToken.None);

        Assert.Empty(result.Releases);
        Assert.Equal(IndexerOutcomeStatus.Failed, Assert.Single(result.Outcomes).Status);
        Assert.Equal(1, client.SearchCallCount);
    }

    [Fact]
    public async Task DegradedFanOut_IsNotCached()
    {
        var client = new FakeNewznabClient()
            .Throws("Alpha", new NewznabRequestException("unauthorized", isTransient: false))
            .Returns("Beta");
        var options = new IndexerSearchOptions
        {
            PerIndexerRateLimitMilliseconds = 0,
            MaxTransientRetries = 0,
        };
        var service = Service(
            client,
            [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)],
            options);

        var first = await service.SearchAsync(Query, CancellationToken.None);
        var second = await service.SearchAsync(Query, CancellationToken.None);

        Assert.False(first.FromCache);
        Assert.False(second.FromCache);
        Assert.Equal(4, client.SearchCallCount);
    }

    [Fact]
    public async Task ErrorIsolation_SlowIndexerTimesOut_FastOneStillReturns()
    {
        var client = new FakeNewznabClient()
            .Delays("Alpha", TimeSpan.FromSeconds(10), FakeNewznabClient.Item("Alpha.Slow-A", 1000, "a"))
            .Returns("Beta", FakeNewznabClient.Item("Beta.Fast-B", 2000, "b"));

        var options = new IndexerSearchOptions { PerIndexerTimeoutSeconds = 1, PerIndexerRateLimitMilliseconds = 0 };
        var result = await Service(client, [NewznabFixtures.Indexer("Alpha", 0), NewznabFixtures.Indexer("Beta", 1)], options)
            .SearchAsync(Query, CancellationToken.None);

        var release = Assert.Single(result.Releases);
        Assert.Equal("Beta", release.Indexer);
        Assert.Equal(IndexerOutcomeStatus.TimedOut, result.Outcomes.Single(o => o.IndexerName == "Alpha").Status);
    }

    [Fact]
    public async Task NoEnabledIndexers_ReturnsEmpty()
    {
        var result = await Service(new FakeNewznabClient(), [NewznabFixtures.Indexer("Alpha", enabled: false)])
            .SearchAsync(Query, CancellationToken.None);

        Assert.Empty(result.Releases);
        Assert.Empty(result.Outcomes);
    }

    [Fact]
    public async Task Cache_SecondIdenticalSearch_IsServedFromCache_WithoutRequeryingIndexers()
    {
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")]);

        var first = await service.SearchAsync(Query, CancellationToken.None);
        var second = await service.SearchAsync(Query, CancellationToken.None);

        Assert.False(first.FromCache);
        Assert.True(second.FromCache);
        Assert.Equal(1, client.SearchCallCount); // second call served from cache
        Assert.Equal(first.Releases.Count, second.Releases.Count);
    }

    [Fact]
    public async Task ConcurrentIdenticalSearches_ShareOneFanOut()
    {
        var client = new FakeNewznabClient()
            .Delays(
                "Alpha",
                TimeSpan.FromMilliseconds(75),
                FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")]);

        var first = service.SearchAsync(Query, CancellationToken.None);
        var second = service.SearchAsync(Query, CancellationToken.None);
        var results = await Task.WhenAll(first, second);

        Assert.All(results, result => Assert.Single(result.Releases));
        Assert.Equal(1, client.SearchCallCount);
    }

    [Fact]
    public async Task CancelledWaiter_DoesNotCancelSharedFanOut()
    {
        var indexerAnswers = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var client = new FakeNewznabClient()
            .WaitsFor("Alpha", indexerAnswers.Task, FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")]);
        using var cancelled = new CancellationTokenSource();

        var abandoned = service.SearchAsync(Query, cancelled.Token);
        var surviving = service.SearchAsync(Query, CancellationToken.None);
        for (var i = 0; i < 500 && client.SearchCallCount == 0; i++)
            await Task.Delay(10);
        Assert.Equal(1, client.SearchCallCount);
        await cancelled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => abandoned);
        Assert.False(surviving.IsCompleted);
        indexerAnswers.SetResult();
        Assert.Single((await surviving).Releases);
        Assert.Equal(1, client.SearchCallCount);
    }

    [Fact]
    public async Task Cache_DifferentQuery_IsNotServedFromCache()
    {
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")]);

        await service.SearchAsync(new NewznabQuery { Term = "first" }, CancellationToken.None);
        await service.SearchAsync(new NewznabQuery { Term = "second" }, CancellationToken.None);

        Assert.Equal(2, client.SearchCallCount);
    }

    [Fact]
    public async Task Cache_ChangedDefaultLimit_TriggersFreshFanOut()
    {
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var options = new IndexerSearchOptions
        {
            DefaultLimit = 100,
            PerIndexerRateLimitMilliseconds = 0,
        };
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")], options);

        await service.SearchAsync(Query, CancellationToken.None);
        options.DefaultLimit = 250;
        var afterChange = await service.SearchAsync(Query, CancellationToken.None);

        Assert.False(afterChange.FromCache);
        Assert.Equal(2, client.SearchCallCount);
    }

    [Fact]
    public async Task Cache_ExpiresAfterTtl_TriggersFreshFanOut()
    {
        var time = new ManualTimeProvider(new DateTimeOffset(2026, 7, 12, 0, 0, 0, TimeSpan.Zero));
        var client = new FakeNewznabClient()
            .Returns("Alpha", FakeNewznabClient.Item("Alpha.Release-A", 1000, "a"));
        var options = new IndexerSearchOptions { SearchCacheTtlSeconds = 60, PerIndexerRateLimitMilliseconds = 0 };
        var service = Service(client, [NewznabFixtures.Indexer("Alpha")], options, time);

        await service.SearchAsync(Query, CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(61)); // past the 60s TTL
        var afterExpiry = await service.SearchAsync(Query, CancellationToken.None);

        Assert.False(afterExpiry.FromCache);
        Assert.Equal(2, client.SearchCallCount);
    }

    [Fact]
    public async Task Release_AgeDays_ComputedFromUsenetDate()
    {
        var time = new ManualTimeProvider(new DateTimeOffset(2026, 7, 12, 0, 0, 0, TimeSpan.Zero));
        var posted = new DateTimeOffset(2026, 7, 2, 0, 0, 0, TimeSpan.Zero); // 10 days earlier
        var client = new FakeNewznabClient();
        client.Returns("Alpha", new NewznabItem
        {
            Title = "Aged.Release-A",
            Guid = "a",
            SizeBytes = 1000,
            UsenetDate = posted,
        });

        var result = await Service(client, [NewznabFixtures.Indexer("Alpha")], time: time)
            .SearchAsync(Query, CancellationToken.None);

        Assert.Equal(10, Assert.Single(result.Releases).AgeDays);
    }

    [Fact]
    public async Task Integration_TwoRealClientsOverFixtures_DedupeOverlap()
    {
        HttpResponseMessage Route(HttpRequestMessage req)
        {
            var host = req.RequestUri!.Host;
            return host switch
            {
                "alpha.example" => StubHttpMessageHandler.Xml(NewznabFixtures.Load("alpha-search.xml")),
                "beta.example" => StubHttpMessageHandler.Xml(NewznabFixtures.Load("beta-search.xml")),
                _ => StubHttpMessageHandler.Status(System.Net.HttpStatusCode.NotFound),
            };
        }

        var realClient = new NewznabClient(new HttpClient(new StubHttpMessageHandler(Route)));
        var indexers = new[]
        {
            NewznabFixtures.Indexer("Alpha", 0, baseUrl: "https://alpha.example"),
            NewznabFixtures.Indexer("Beta", 1, baseUrl: "https://beta.example"),
        };

        var result = await Service(realClient, indexers).SearchAsync(Query, CancellationToken.None);

        // alpha: a1,a2,a3 (3) · beta: b1(dup of a1),b2,b3 → +b2,b3 → 5 unique
        Assert.Equal(5, result.Releases.Count);

        // the a1/b1 overlap collapses to a single release, kept from higher-priority Alpha
        var overlap = result.Releases.Where(r => r.SizeBytes == 5368709120).ToList();
        var single = Assert.Single(overlap);
        Assert.Equal("Alpha", single.Indexer);
    }
}
