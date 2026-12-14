using Microsoft.Extensions.Options;
using Streamarr.Server.Options;

namespace Streamarr.Server.Viewers.Catalog;

public sealed record CachedLookup<T>(T Value, DateTimeOffset CheckedAt, bool FromCache, bool Stale = false, int? RetryAfterSeconds = null);

/// <summary>Single-flight cache for ranked versions, with independently readable snapshots during a refresh.</summary>
public sealed class ViewerVersionCache(IOptions<StreamarrOptions> options, TimeProvider time)
{
    private const int MaxEntries = 512;
    private const int RefreshPollSeconds = 5;

    public static readonly TimeSpan MinRefreshAge = TimeSpan.FromSeconds(60);
    private readonly object _gate = new();
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private readonly TimeSpan _ttl = TimeSpan.FromSeconds(options.Value.ViewerVersionsCacheSeconds);
    private readonly TimeSpan _incompleteTtl = TimeSpan.FromSeconds(options.Value.ViewerVersionsIncompleteCacheSeconds);
    private readonly TimeSpan _maxAge = TimeSpan.FromSeconds(options.Value.ViewerVersionsMaxAgeSeconds);

    public async Task<CachedLookup<T>> GetAsync<T>(
        string key,
        bool refresh,
        Func<Action<T>, Task<T>> compute,
        Func<T, bool> incomplete,
        CancellationToken ct,
        bool allowEarly = false) where T : class
    {
        Entry entry;
        Flight flight;
        CachedLookup<T>? early = null;
        bool start;
        lock (_gate)
        {
            var now = time.GetUtcNow();
            if (!_entries.TryGetValue(key, out entry!))
            {
                Prune(now);
                _entries.Add(key, entry = new Entry());
            }

            var snapshot = entry.Value;
            if (snapshot is not null && snapshot.ExpiresAt > now
                && (!refresh || now - snapshot.CheckedAt < MinRefreshAge || snapshot.Incomplete))
                return Lookup<T>(snapshot, now);

            if (snapshot is not null && snapshot.DiscardAt <= now)
                allowEarly = false;

            if (allowEarly && snapshot is not null)
            {
                early = Lookup<T>(snapshot, now);
                if (entry.RetryAt > now)
                    return early with { RetryAfterSeconds = SecondsUntil(entry.RetryAt, now) };
                early = early with { RetryAfterSeconds = RefreshPollSeconds };
            }

            start = entry.Pending is null;
            flight = entry.Pending ??= new Flight();
        }

        if (start)
        {
            if (early is not null)
                _ = Task.Run(() => RunAsync(key, entry, flight, compute, incomplete));
            else
                _ = RunAsync(key, entry, flight, compute, incomplete);
        }

        if (early is not null)
            return early;
        var result = await (allowEarly ? flight.First.Task : flight.Final.Task).WaitAsync(ct);
        return Lookup<T>(result, time.GetUtcNow(), fromCache: !start);
    }

    /// <summary>A fresh value for consumers that need a settled search.</summary>
    public T? TryPeek<T>(string key) where T : class
    {
        lock (_gate)
        {
            return _entries.TryGetValue(key, out var entry) && entry.Value is { } value && value.ExpiresAt > time.GetUtcNow()
                ? (T)value.Value : null;
        }
    }

    /// <summary>An available picker snapshot without starting a search.</summary>
    public CachedLookup<T>? TryPeekLookup<T>(string key) where T : class
    {
        lock (_gate)
        {
            var now = time.GetUtcNow();
            if (!_entries.TryGetValue(key, out var entry))
                return null;
            if (entry.Value is { } value && value.DiscardAt > now)
                return entry.RetryAt > now
                    ? Lookup<T>(value, now) with { RetryAfterSeconds = SecondsUntil(entry.RetryAt, now) }
                    : Lookup<T>(value, now);
            return entry.Pending?.First.Task.IsCompletedSuccessfully == true
                ? Lookup<T>(entry.Pending.First.Task.Result, now) : null;
        }
    }

    private async Task RunAsync<T>(string key, Entry entry, Flight flight, Func<Action<T>, Task<T>> compute, Func<T, bool> incomplete)
        where T : class
    {
        try
        {
            var value = await compute(preview =>
            {
                var checkedAt = time.GetUtcNow();
                flight.First.TrySetResult(new Snapshot(preview, checkedAt, checkedAt, checkedAt, Incomplete: true, Provisional: true));
            });
            var now = time.GetUtcNow();
            var partial = incomplete(value);
            var ttl = partial && _incompleteTtl < _ttl ? _incompleteTtl : _ttl;
            var snapshot = new Snapshot(value, now, now + (ttl < _maxAge ? ttl : _maxAge), now + (_ttl > TimeSpan.Zero ? _maxAge : TimeSpan.Zero), partial);
            lock (_gate)
            {
                entry.Pending = null;
                entry.RetryAt = default;
                if (_ttl <= TimeSpan.Zero)
                    _entries.Remove(key);
                else
                    entry.Value = snapshot;
                flight.First.TrySetResult(snapshot);
                flight.Final.TrySetResult(snapshot);
            }
        }
        catch (Exception error)
        {
            lock (_gate)
            {
                entry.Pending = null;
                var now = time.GetUtcNow();
                if (entry.Value is null || entry.Value.DiscardAt <= now)
                    _entries.Remove(key);
                else
                    entry.RetryAt = now + _incompleteTtl;
                Fail(flight.First, error);
                Fail(flight.Final, error);
            }
        }
    }

    private static void Fail(TaskCompletionSource<Snapshot> completion, Exception error)
    {
        if (completion.TrySetException(error))
            _ = completion.Task.Exception;
    }

    private static CachedLookup<T> Lookup<T>(Snapshot snapshot, DateTimeOffset now, bool fromCache = true)
        where T : class
        => new((T)snapshot.Value, snapshot.CheckedAt, fromCache,
            Stale: !snapshot.Provisional && snapshot.ExpiresAt <= now && snapshot.DiscardAt > now,
            RetryAfterSeconds: snapshot.Provisional ? RefreshPollSeconds
                : snapshot.ExpiresAt <= now && snapshot.DiscardAt > now ? RefreshPollSeconds
                : snapshot.Incomplete ? SecondsUntil(snapshot.ExpiresAt, now) : null);

    private static int SecondsUntil(DateTimeOffset deadline, DateTimeOffset now)
        => Math.Max(1, (int)Math.Ceiling((deadline - now).TotalSeconds));

    private void Prune(DateTimeOffset now)
    {
        foreach (var (key, entry) in _entries)
        {
            if (entry.Pending is null && (entry.Value is null || entry.Value.DiscardAt <= now))
                _entries.Remove(key);
        }
        if (_entries.Count >= MaxEntries)
        {
            var oldest = _entries.Where(p => p.Value.Pending is null).MinBy(p => p.Value.Value?.CheckedAt);
            if (oldest.Key is not null)
                _entries.Remove(oldest.Key);
        }
    }

    private sealed record Snapshot(object Value, DateTimeOffset CheckedAt, DateTimeOffset ExpiresAt,
        DateTimeOffset DiscardAt, bool Incomplete, bool Provisional = false);

    private sealed class Entry
    {
        public Snapshot? Value { get; set; }
        public Flight? Pending { get; set; }
        public DateTimeOffset RetryAt { get; set; }
    }

    private sealed class Flight
    {
        public TaskCompletionSource<Snapshot> First { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource<Snapshot> Final { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
