using System.Buffers.Binary;
using System.Diagnostics;
using System.Net.Http.Headers;
using Streamarr.Server.Transcoding;

namespace Streamarr.Tools.SeekBench;

/// <summary>Milliseconds from the seek until the first byte, 2 s and 10 s of media arrived; null when it never did.</summary>
public sealed record SeekTiming(double? FirstByteMs, double? TwoSecondsMs, double? TenSecondsMs);

public interface IPlayer : IAsyncDisposable
{
    double Playhead { get; }

    /// <summary>Drops the running download, continues at <paramref name="seconds"/> and returns once 10 s of media arrived.</summary>
    Task<SeekTiming> SeekAsync(double seconds, bool wait = true);

    /// <summary>Lets the buffer fill up, then plays <paramref name="seconds"/> of it.</summary>
    Task PlayAsync(double seconds);
}

/// <summary>Buffering shared by both players: one download loop per seek, 30 s ahead of the playhead at most.</summary>
public abstract class BufferingPlayer(double bufferSeconds) : IPlayer
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(40);
    private CancellationTokenSource _cancel = new();
    private Task _loop = Task.CompletedTask;
    private double _playhead;
    private double _bufferedTo;

    public double Playhead => Volatile.Read(ref _playhead);

    public async Task<SeekTiming> SeekAsync(double seconds, bool wait = true)
    {
        var clock = Stopwatch.StartNew();
        await StopAsync();
        _cancel = new CancellationTokenSource();
        Volatile.Write(ref _playhead, seconds);
        Volatile.Write(ref _bufferedTo, seconds);
        double? first = null;
        var token = _cancel.Token;
        _loop = Task.Run(async () =>
        {
            try
            {
                await DownloadAsync(seconds, () => first ??= clock.Elapsed.TotalMilliseconds, buffered => Volatile.Write(ref _bufferedTo, buffered), token);
            }
            catch (Exception) when (token.IsCancellationRequested)
            {
            }
        });
        if (!wait)
            return new SeekTiming(null, null, null);
        double? two = null, ten = null;
        while (ten is null && clock.Elapsed < Limit)
        {
            if (_loop.IsFaulted)
                await _loop;
            var ahead = Volatile.Read(ref _bufferedTo) - seconds;
            if (ahead >= 2)
                two ??= clock.Elapsed.TotalMilliseconds;
            if (ahead >= 10)
                ten = clock.Elapsed.TotalMilliseconds;
            await Task.Delay(2);
        }
        return new SeekTiming(first, two, ten);
    }

    public async Task PlayAsync(double seconds)
    {
        var clock = Stopwatch.StartNew();
        while (Volatile.Read(ref _bufferedTo) < _playhead + bufferSeconds - 4 && clock.Elapsed < Limit)
            await Task.Delay(50);
        Volatile.Write(ref _playhead, _playhead + seconds);
        while (Volatile.Read(ref _bufferedTo) < _playhead + bufferSeconds - 4 && clock.Elapsed < Limit)
            await Task.Delay(50);
    }

    protected async Task WaitForRoomAsync(double bufferedTo, CancellationToken ct)
    {
        while (bufferedTo > Playhead + bufferSeconds)
            await Task.Delay(20, ct);
    }

    /// <summary>Downloads from <paramref name="from"/> on, reporting the first byte and how far the media is buffered.</summary>
    protected abstract Task DownloadAsync(double from, Action firstByte, Action<double> buffered, CancellationToken ct);

    private async Task StopAsync()
    {
        await _cancel.CancelAsync();
        try
        {
            await _loop;
        }
        catch (Exception e) when (e is IOException or HttpRequestException or OperationCanceledException)
        {
        }
        _cancel.Dispose();
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        await ReleaseAsync();
        GC.SuppressFinalize(this);
    }

    protected virtual Task ReleaseAsync() => Task.CompletedTask;
}

/// <summary>Direct play like ExoPlayer: every seek is a new open-ended Range request, back-pressured once the buffer is full.</summary>
public sealed class DirectPlayer(HttpClient http, string url, long size, double duration, double bufferSeconds) : BufferingPlayer(bufferSeconds)
{
    protected override async Task DownloadAsync(double from, Action firstByte, Action<double> buffered, CancellationToken ct)
    {
        var bytesPerSecond = size / duration;
        var position = (long)(from * bytesPerSecond);
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Range = new RangeHeaderValue(position, null);
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        response.EnsureSuccessStatusCode();
        await using var body = await response.Content.ReadAsStreamAsync(ct);
        var buffer = new byte[256 * 1024];
        int read;
        while ((read = await body.ReadAsync(buffer, ct)) > 0)
        {
            firstByte();
            position += read;
            buffered(position / bytesPerSecond);
            await WaitForRoomAsync(position / bytesPerSecond, ct);
        }
    }
}

/// <summary>HLS like hls.js/ExoPlayer: segments one after another, the running request is dropped on a seek.</summary>
public sealed class HlsPlayer : BufferingPlayer
{
    private readonly HttpClient _http;
    private readonly Uri _playlist;
    private readonly Fmp4Init _init;
    private readonly List<(double Start, double Duration, string Uri)> _segments;

    private HlsPlayer(HttpClient http, Uri playlist, Fmp4Init init, List<(double, double, string)> segments, double bufferSeconds) : base(bufferSeconds)
    {
        _http = http;
        _playlist = playlist;
        _init = init;
        _segments = segments;
    }

    public static async Task<HlsPlayer> OpenAsync(HttpClient http, Uri master, double bufferSeconds)
    {
        var variant = (await http.GetStringAsync(master)).Split('\n').Last(l => l.Length > 0 && l[0] != '#');
        var playlist = new Uri(master, variant);
        var segments = new List<(double, double, string)>();
        double start = 0, duration = 0;
        foreach (var line in (await http.GetStringAsync(playlist)).Split('\n'))
        {
            if (line.StartsWith("#EXTINF:", StringComparison.Ordinal))
            {
                duration = double.Parse(line[8..].TrimEnd(','), System.Globalization.CultureInfo.InvariantCulture);
            }
            else if (line.Length > 0 && line[0] != '#')
            {
                segments.Add((start, duration, line));
                start += duration;
            }
        }
        var init = Fmp4.ParseInit(await http.GetByteArrayAsync(new Uri(playlist, "init.mp4")));
        return new HlsPlayer(http, playlist, init, segments, bufferSeconds);
    }

    protected override async Task DownloadAsync(double from, Action firstByte, Action<double> buffered, CancellationToken ct)
    {
        for (var i = _segments.FindLastIndex(s => s.Start <= from + 1e-6); i < _segments.Count; i++)
        {
            for (var attempt = 0; ; attempt++)
            {
                using var response = await _http.GetAsync(new Uri(_playlist, _segments[i].Uri), HttpCompletionOption.ResponseHeadersRead, ct);
                if (!response.IsSuccessStatusCode && attempt < 20)
                {
                    await Task.Delay(1000, ct);
                    continue;
                }
                response.EnsureSuccessStatusCode();
                await using var body = await response.Content.ReadAsStreamAsync(ct);
                await ReadFragmentsAsync(body, _segments[i].Start, firstByte, buffered, ct);
                break;
            }
            var end = _segments[i].Start + _segments[i].Duration;
            buffered(end);
            await WaitForRoomAsync(end, ct);
        }
    }

    /// <summary>Counts media fragment by fragment, as a player that parses the segment while it loads.</summary>
    private async Task ReadFragmentsAsync(Stream body, double at, Action firstByte, Action<double> buffered, CancellationToken ct)
    {
        var header = new byte[8];
        var moof = Array.Empty<byte>();
        while (await body.ReadAtLeastAsync(header, 8, throwOnEndOfStream: false, ct) == 8)
        {
            firstByte();
            var box = new byte[BinaryPrimitives.ReadUInt32BigEndian(header)];
            header.CopyTo(box, 0);
            await body.ReadExactlyAsync(box.AsMemory(8), ct);
            if (header.AsSpan(4).SequenceEqual("moof"u8))
            {
                moof = box;
            }
            else if (header.AsSpan(4).SequenceEqual("mdat"u8))
            {
                at += Fmp4.ParseSegment(moof, _init).Timings(_init).FirstOrDefault(t => t.Handler == "vide")?.DurationSeconds ?? 0;
                buffered(at);
            }
        }
    }

    protected override Task ReleaseAsync() => _http.DeleteAsync(new Uri(_playlist, "."));
}
