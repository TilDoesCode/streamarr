using OptionsFactory = Microsoft.Extensions.Options.Options;
using Streamarr.Server.Options;
using Streamarr.Server.Tests.Integration;
using Streamarr.Server.Viewers.Catalog;

namespace Streamarr.Server.Tests.Viewers;

public sealed class ViewerVersionCacheTests
{
    private readonly ManualClock _time = new(DateTimeOffset.UtcNow);
    private sealed record List(string Name, bool Incomplete = false);

    [Fact]
    public async Task Expiry_ServesStaleWhileOneRefreshRuns_ThenHardExpiryWaits()
    {
        var cache = new ViewerVersionCache(OptionsFactory.Create(new StreamarrOptions()), _time);
        var initial = new List("initial");
        var first = await Find(_ => Task.FromResult(initial));
        Assert.False(first.FromCache);
        var calls = 0;
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pending = new TaskCompletionSource<List>(TaskCreationOptions.RunContinuationsAsynchronously);
        Task<List> Compute(Action<List> publish)
        {
            Interlocked.Increment(ref calls);
            started.TrySetResult();
            publish(new List("preview", Incomplete: true));
            return pending.Task;
        }
        _time.Advance(TimeSpan.FromSeconds(601));

        var stale = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Find(Compute)));
        Assert.All(stale, lookup =>
        {
            Assert.True(lookup.Stale);
            Assert.True(lookup.FromCache);
            Assert.Same(initial, lookup.Value);
            Assert.Equal(first.CheckedAt, lookup.CheckedAt);
        });

        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(1, calls);
        _time.Advance(TimeSpan.FromHours(1));
        var wait = Find(Compute);
        Assert.False(wait.IsCompleted);
        pending.SetResult(new List("refresh"));
        Assert.Equal("refresh", (await wait).Value.Name);
        Assert.Equal(1, calls);
        Assert.False((await Find(Compute)).Stale);

        Task<CachedLookup<List>> Find(Func<Action<List>, Task<List>> lookup)
            => cache.GetAsync<List>("work", false, lookup, list => list.Incomplete, default, allowEarly: true);
    }

    [Fact]
    public async Task PreviewIsReplacedBySettledPartial_AndRetriedOnlyAfterShortTtl()
    {
        var cache = new ViewerVersionCache(OptionsFactory.Create(new StreamarrOptions()), _time);
        var pending = new TaskCompletionSource<List>(TaskCreationOptions.RunContinuationsAsynchronously);
        Task<List> Compute(Action<List> publish)
        {
            publish(new List("preview", Incomplete: true));
            return pending.Task;
        }

        Assert.Equal("preview", (await Find(Compute, early: true)).Value.Name);
        Assert.Equal("preview", cache.TryPeekLookup<List>("work")?.Value.Name);
        pending.SetResult(new List("settled", Incomplete: true));
        Assert.Equal("settled", (await Find(Compute, early: false)).Value.Name);
        var beforeRetry = await Find(_ => throw new InvalidOperationException("The partial list should still be fresh."), early: false);
        Assert.Equal(90, beforeRetry.RetryAfterSeconds);
        _time.Advance(TimeSpan.FromSeconds(91));
        var retried = await Find(_ => Task.FromResult(new List("recovered")), early: false);
        Assert.Equal("recovered", retried.Value.Name);
        Assert.False(retried.Value.Incomplete);

        Task<CachedLookup<List>> Find(Func<Action<List>, Task<List>> lookup, bool early)
            => cache.GetAsync<List>("work", false, lookup, list => list.Incomplete, default, allowEarly: early);
    }
}
