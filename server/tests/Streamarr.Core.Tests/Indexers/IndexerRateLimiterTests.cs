using System.Diagnostics;
using Streamarr.Core.Indexers;

namespace Streamarr.Core.Tests.Indexers;

public class IndexerRateLimiterTests
{
    [Fact]
    public async Task WaitAsync_SpacesConsecutiveRequestsToSameIndexer()
    {
        var interval = TimeSpan.FromMilliseconds(120);
        var limiter = new IndexerRateLimiter(interval); // real clock

        var sw = Stopwatch.StartNew();
        await limiter.WaitAsync("alpha", CancellationToken.None); // immediate
        await limiter.WaitAsync("alpha", CancellationToken.None); // +120ms
        await limiter.WaitAsync("alpha", CancellationToken.None); // +120ms
        sw.Stop();

        // two enforced gaps of 120ms; allow scheduler slack on the lower bound
        Assert.True(sw.Elapsed >= TimeSpan.FromMilliseconds(200),
            $"expected >= 200ms of spacing, got {sw.ElapsedMilliseconds}ms");
    }

    [Fact]
    public async Task Burst_RefillsOnlyOneTokenPerInterval()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.UtcNow);
        var limiter = new IndexerRateLimiter(TimeSpan.FromSeconds(1), clock, burst: 4);
        for (var i = 0; i < 4; i++)
            Assert.True(limiter.WaitAsync("alpha", default).IsCompletedSuccessfully);

        using var cts = new CancellationTokenSource();
        var blocked = limiter.WaitAsync("alpha", cts.Token);
        Assert.False(blocked.IsCompleted);
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => blocked);

        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.True(limiter.WaitAsync("alpha", default).IsCompletedSuccessfully);
        using var nextCts = new CancellationTokenSource();
        var next = limiter.WaitAsync("alpha", nextCts.Token);
        Assert.False(next.IsCompleted);
        nextCts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => next);
    }

    [Fact]
    public async Task BackOff_RespectsRetryAfter_AndSerializesUntilCooldownEnds()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.UtcNow);
        var limiter = new IndexerRateLimiter(TimeSpan.FromSeconds(1), clock, burst: 4,
            sequentialCooldown: TimeSpan.FromSeconds(30));
        limiter.BackOff("alpha", TimeSpan.FromSeconds(8));

        using var cts = new CancellationTokenSource();
        clock.Advance(TimeSpan.FromSeconds(7));
        var blocked = limiter.AcquireAsync("alpha", 4, cts.Token);
        Assert.False(blocked.IsCompleted);
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => blocked);

        clock.Advance(TimeSpan.FromSeconds(1));
        var first = await limiter.AcquireAsync("alpha", 4, default);
        clock.Advance(TimeSpan.FromSeconds(2));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        var second = limiter.AcquireAsync("alpha", 4, timeout.Token);
        Assert.False(second.IsCompleted);
        first.Dispose();
        using var sequential = await second;

        clock.Advance(TimeSpan.FromSeconds(30));
        var parallel = limiter.AcquireAsync("alpha", 4, timeout.Token);
        Assert.True(parallel.IsCompletedSuccessfully);
        using var third = await parallel;
    }

    [Fact]
    public async Task WaitAsync_DifferentIndexersDoNotBlockEachOther()
    {
        var limiter = new IndexerRateLimiter(TimeSpan.FromMilliseconds(500));

        var sw = Stopwatch.StartNew();
        await limiter.WaitAsync("alpha", CancellationToken.None);
        await limiter.WaitAsync("beta", CancellationToken.None);
        await limiter.WaitAsync("gamma", CancellationToken.None);
        sw.Stop();

        // each indexer's first request is immediate — no cross-indexer waiting
        Assert.True(sw.Elapsed < TimeSpan.FromMilliseconds(400),
            $"different indexers should not block; took {sw.ElapsedMilliseconds}ms");
    }

    [Fact]
    public async Task WaitAsync_ZeroInterval_NeverDelays()
    {
        var limiter = new IndexerRateLimiter(TimeSpan.Zero);

        var sw = Stopwatch.StartNew();
        for (var i = 0; i < 5; i++)
            await limiter.WaitAsync("alpha", CancellationToken.None);
        sw.Stop();

        Assert.True(sw.Elapsed < TimeSpan.FromMilliseconds(200));
    }
}
