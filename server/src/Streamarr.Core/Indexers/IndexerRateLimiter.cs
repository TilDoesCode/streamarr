using System.Collections.Concurrent;

namespace Streamarr.Core.Indexers;

public interface IIndexerRateLimiter
{
    Task<IDisposable> AcquireAsync(string indexerId, int concurrency, CancellationToken cancellationToken);
    void BackOff(string indexerId, TimeSpan? retryAfter);
}

/// <summary>Shares a token bucket and a request limit across searches of each indexer.</summary>
public sealed class IndexerRateLimiter(
    TimeSpan interval, TimeProvider? timeProvider = null, int burst = 1, TimeSpan? sequentialCooldown = null) : IIndexerRateLimiter
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly ConcurrentDictionary<string, Gate> _gates = new(StringComparer.OrdinalIgnoreCase);
    private readonly TimeSpan _burstWindow = Math.Max(0, burst - 1) * interval;

    public async Task WaitAsync(string indexerId, CancellationToken cancellationToken)
    {
        using var request = await AcquireAsync(indexerId, int.MaxValue, cancellationToken);
    }

    public async Task<IDisposable> AcquireAsync(string indexerId, int concurrency, CancellationToken cancellationToken)
    {
        var gate = _gates.GetOrAdd(indexerId, static _ => new Gate());
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Task? slot = null;
            TimeSpan delay = default;
            lock (gate)
            {
                var now = _time.GetUtcNow();
                var sequential = now < gate.SequentialUntil;
                if (gate.Active >= (sequential ? 1 : concurrency))
                    slot = gate.Released.Task;
                else
                {
                    var earliest = gate.NextToken > gate.BlockedUntil ? gate.NextToken : gate.BlockedUntil;
                    if (earliest <= now)
                    {
                        var floor = sequential ? now : now - _burstWindow;
                        gate.NextToken = (earliest > floor ? earliest : floor) + interval;
                        gate.Active++;
                        return new Admission(gate);
                    }
                    delay = earliest - now;
                }
            }

            if (slot is not null)
                await slot.WaitAsync(cancellationToken);
            else
                await Task.Delay(delay, _time, cancellationToken);
        }
    }

    public void BackOff(string indexerId, TimeSpan? retryAfter)
    {
        var gate = _gates.GetOrAdd(indexerId, static _ => new Gate());
        lock (gate)
        {
            var until = _time.GetUtcNow() + (retryAfter ?? (interval > TimeSpan.Zero ? interval : TimeSpan.FromSeconds(1)));
            if (until > gate.BlockedUntil)
                gate.BlockedUntil = until;
            gate.NextToken = gate.BlockedUntil;
            gate.SequentialUntil = gate.BlockedUntil + (sequentialCooldown ?? TimeSpan.FromSeconds(30));
        }
    }

    private sealed class Gate
    {
        public int Active { get; set; }
        public DateTimeOffset NextToken { get; set; }
        public DateTimeOffset BlockedUntil { get; set; }
        public DateTimeOffset SequentialUntil { get; set; }
        public TaskCompletionSource Released { get; set; } = NewSignal();

        public static TaskCompletionSource NewSignal() => new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed class Admission(Gate gate) : IDisposable
    {
        public void Dispose()
        {
            lock (gate)
            {
                gate.Active--;
                gate.Released.TrySetResult();
                gate.Released = Gate.NewSignal();
            }
        }
    }
}
