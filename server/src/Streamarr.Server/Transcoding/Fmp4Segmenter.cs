using System.Buffers.Binary;
using System.Text;

namespace Streamarr.Server.Transcoding;

/// <summary>Splits ffmpeg's fMP4 stdout (short fragments, a new one at every keyframe) into the planned segments; each can be served while it grows and gets its name once complete.</summary>
public sealed class Fmp4Segmenter(
    string directory,
    string initFileName,
    SegmentTimeline timeline,
    int startSegment,
    double tolerance,
    bool dropPreRoll,
    string run,
    Func<byte[], Fmp4Init> adoptInit,
    Action<OpenSegment> segmentOpened,
    Action<int, string> segmentStored,
    Action<int, int> segmentWritten,
    Action<double, long> progress,
    ILogger logger)
{
    private const long MaxBoxBytes = 1L << 30;

    private readonly List<byte[]> _orphans = [];
    private Fmp4Init? _init;
    private Dictionary<uint, long> _editShift = [];
    private byte[]? _ftyp;
    private byte[]? _moof;
    private OpenSegment? _open;
    private FileStream? _file;
    private double? _firstStart;
    private long _frames;

    public int SegmentsWritten { get; private set; }

    /// <summary>Consumes the stream until EOF; the last segment is only written when <paramref name="exitedCleanly"/> confirms a normal end.</summary>
    public async Task RunAsync(Stream input, Func<Task<bool>> exitedCleanly, CancellationToken ct)
    {
        try
        {
            await ReadAsync(input, ct);
            if (await exitedCleanly())
                await CompleteAsync();
        }
        finally
        {
            await AbandonAsync();
        }
    }

    private async Task ReadAsync(Stream input, CancellationToken ct)
    {
        var header = new byte[16];
        while (true)
        {
            if (!await FillAsync(input, header.AsMemory(0, 8), ct))
                break;
            long size = BinaryPrimitives.ReadUInt32BigEndian(header);
            var type = Encoding.ASCII.GetString(header, 4, 4);
            var headerLength = 8;
            if (size == 1)
            {
                if (!await FillAsync(input, header.AsMemory(8, 8), ct))
                    throw new InvalidDataException("Truncated 64-bit box header in the ffmpeg output.");
                size = (long)BinaryPrimitives.ReadUInt64BigEndian(header.AsSpan(8));
                headerLength = 16;
            }
            if (size < headerLength || size > MaxBoxBytes)
                throw new InvalidDataException($"Unexpected '{type}' box of {size} bytes in the ffmpeg output.");
            var box = new byte[size];
            header.AsSpan(0, headerLength).CopyTo(box);
            if (!await FillAsync(input, box.AsMemory(headerLength), ct))
                throw new InvalidDataException($"Truncated '{type}' box in the ffmpeg output.");
            await HandleAsync(type, box, ct);
        }
    }

    private async Task HandleAsync(string type, byte[] box, CancellationToken ct)
    {
        switch (type)
        {
            case "ftyp":
                _ftyp = box;
                break;
            case "moov":
                var init = _ftyp is null ? box : [.. _ftyp, .. box];
                _init = Fmp4.ParseInit(init);
                var served = adoptInit(init);
                _editShift = _init.Tracks
                    .Select(t => (t.TrackId, Shift: served.Tracks.FirstOrDefault(r => r.TrackId == t.TrackId && r.Timescale == t.Timescale) is { } r
                        ? r.EditMediaTime - t.EditMediaTime
                        : 0))
                    .Where(t => t.Shift != 0)
                    .ToDictionary(t => t.TrackId, t => t.Shift);
                if (_editShift.Count > 0)
                    logger.LogDebug("Run from segment {Start} shifts decode times to the served init: {Shifts}", startSegment, _editShift);
                _init = served;
                await WriteAtomicallyAsync(Path.Combine(directory, initFileName), [init], ct);
                break;
            case "moof":
                _moof = box;
                break;
            case "mdat" when _moof is not null && _init is not null:
                var moof = _moof;
                _moof = null;
                await RouteAsync(moof, box, ct);
                break;
        }
    }

    private async Task RouteAsync(byte[] moof, byte[] mdat, CancellationToken ct)
    {
        if (_editShift.Count > 0)
            Fmp4.ShiftDecodeTimes(moof, _editShift);
        moof = Fmp4.ClampDecodeTimes(moof, _init!);
        var fragment = Fmp4.ParseSegment(moof, _init!);
        var video = fragment.Timings(_init!).FirstOrDefault(t => t.Handler == "vide");
        if (video is null)
        {
            if (_open is not null)
                await AppendAsync([moof, mdat], ct);
            else
                _orphans.AddRange([moof, mdat]);
            return;
        }

        var start = video.StartSeconds;
        _frames += video.Samples;
        _firstStart ??= start;
        progress(start + video.DurationSeconds - _firstStart.Value, _frames);

        // A keyframe starts a segment; other fragments continue the open one or the pre-roll. An encoder that misses a boundary is cut behind it.
        var belongs = !dropPreRoll || start + tolerance >= timeline.StartOf(startSegment);
        var segment = Math.Max(startSegment, timeline.IndexAt(video.StartsWithKeyframe ? start + tolerance : start - tolerance));
        if (belongs && (video.StartsWithKeyframe || !dropPreRoll) && (_open is null || segment > _open.Index))
        {
            await CompleteAsync();
            await OpenAsync(segment, start, ct);
        }
        if (_open is null)
        {
            _orphans.Clear();
            return;
        }
        await AppendAsync([moof, mdat], ct);
    }

    private async Task OpenAsync(int segment, double start, CancellationToken ct)
    {
        if (SegmentsWritten == 0 && segment > startSegment)
            logger.LogWarning("Run from segment {Start} began at segment {Actual} ({Seconds:0.000}s); earlier segments are unavailable", startSegment, segment, start);
        var path = SegmentPath(segment) + ".tmp";
        _file = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read | FileShare.Delete, 64 * 1024, useAsync: true);
        _open = new OpenSegment(segment, path, run);
        await AppendAsync(_orphans, ct);
        _orphans.Clear();
        segmentOpened(_open);
    }

    private async Task AppendAsync(IReadOnlyList<byte[]> boxes, CancellationToken ct)
    {
        foreach (var box in boxes)
            await _file!.WriteAsync(box, ct);
        await _file!.FlushAsync(ct);
        _open!.Append(boxes.Sum(b => (long)b.Length));
    }

    private async Task CompleteAsync()
    {
        if (_open is not { } open)
            return;
        await _file!.DisposeAsync();
        // A segment an earlier run stored stays: players may hold a part of it, and its neighbours were cut to fit.
        if (File.Exists(SegmentPath(open.Index)))
        {
            File.Delete(open.Path);
        }
        else
        {
            File.Move(open.Path, SegmentPath(open.Index));
            segmentStored(open.Index, run);
        }
        (_open, _file) = (null, null);
        open.Complete();
        SegmentsWritten++;
        segmentWritten(startSegment, open.Index);
    }

    private async Task AbandonAsync()
    {
        if (_open is not { } open)
            return;
        _open = null;
        open.Abandon();
        await _file!.DisposeAsync();
        File.Delete(open.Path);
    }

    private string SegmentPath(int segment) => Path.Combine(directory, $"{segment}.m4s");

    private static async Task WriteAtomicallyAsync(string path, IReadOnlyList<byte[]> parts, CancellationToken ct)
    {
        var temp = path + ".tmp";
        await using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 64 * 1024, useAsync: true))
        {
            foreach (var part in parts)
                await file.WriteAsync(part, ct);
        }
        File.Move(temp, path, overwrite: true);
    }

    private static async Task<bool> FillAsync(Stream input, Memory<byte> buffer, CancellationToken ct)
    {
        var read = 0;
        while (read < buffer.Length)
        {
            var n = await input.ReadAsync(buffer[read..], ct);
            if (n == 0)
            {
                if (read == 0)
                    return false;
                throw new EndOfStreamException("The ffmpeg output ended inside a box.");
            }
            read += n;
        }
        return true;
    }
}
