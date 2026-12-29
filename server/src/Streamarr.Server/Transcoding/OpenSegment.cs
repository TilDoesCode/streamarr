namespace Streamarr.Server.Transcoding;

/// <summary>A segment ffmpeg is still producing: its finished fragments are in <see cref="Path"/> and can be served while the rest follows.</summary>
public sealed class OpenSegment(int index, string path, string run = "")
{
    private readonly object _lock = new();
    private TaskCompletionSource _changed = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private long _length;
    private bool _complete;
    private bool _abandoned;

    public int Index { get; } = index;
    public string Path { get; } = path;

    /// <summary>Tag of the run that writes it.</summary>
    public string Run { get; } = run;

    /// <summary>Bytes of whole fragments written so far.</summary>
    public long Length => Interlocked.Read(ref _length);

    /// <summary>Waits for fragments behind <paramref name="position"/> and returns where they end; null once the finished segment ends there.</summary>
    public async Task<long?> WaitBeyondAsync(long position, CancellationToken ct)
    {
        while (true)
        {
            Task changed;
            lock (_lock)
            {
                if (_length > position)
                    return _length;
                if (_complete)
                    return null;
                if (_abandoned)
                    throw new IOException($"The run ended before segment {Index} was complete.");
                changed = _changed.Task;
            }
            await changed.WaitAsync(ct);
        }
    }

    internal void Append(long bytes) => Change(() => _length += bytes);

    internal void Complete() => Change(() => _complete = true);

    /// <summary>No effect on a completed segment.</summary>
    internal void Abandon() => Change(() => _abandoned = true);

    private void Change(Action apply)
    {
        TaskCompletionSource changed;
        lock (_lock)
        {
            apply();
            changed = _changed;
            _changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        }
        changed.TrySetResult();
    }
}
