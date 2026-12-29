using System.Buffers;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Streamarr.Tests.Shared;
using Streamarr.Usenet.Yenc;

namespace Streamarr.Tools.SeekBench;

/// <summary>A provider with a round trip, a speed limit per connection and one shared line; articles are cut from files on disk on demand.</summary>
public sealed class SlowNntpServer : IAsyncDisposable
{
    public const int PartSize = 716_800;
    private const int ChunkBytes = 32 * 1024;

    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly List<(string Path, string Name, long Size)> _files = [];
    private readonly TimeSpan _roundTrip;
    private readonly double _connectionBytesPerSecond;
    private readonly SharedBodyRate _line;
    private int _bodies;
    private int _connections;

    public SlowNntpServer(int port, TimeSpan roundTrip, double connectionBytesPerSecond, double lineBytesPerSecond)
    {
        _roundTrip = roundTrip;
        _connectionBytesPerSecond = connectionBytesPerSecond;
        _line = new SharedBodyRate((long)lineBytesPerSecond);
        _listener = new TcpListener(IPAddress.Loopback, port);
        _listener.Start();
        _ = AcceptAsync();
    }

    /// <summary>Articles requested over the wire so far.</summary>
    public int Bodies => Volatile.Read(ref _bodies);

    public int Connections => Volatile.Read(ref _connections);

    public PublishedNzbFile Publish(string path)
    {
        var size = new FileInfo(path).Length;
        var file = _files.Count;
        _files.Add((path, Path.GetFileName(path), size));
        var parts = (int)((size + PartSize - 1) / PartSize);
        return new PublishedNzbFile
        {
            FileName = Path.GetFileName(path),
            SegmentIds = Enumerable.Range(0, parts).Select(i => $"{file}.{i}@seekbench").ToArray(),
            SegmentEncodedBytes = Enumerable.Repeat((long)(PartSize * 1.03), parts).ToArray(),
        };
    }

    private async Task AcceptAsync()
    {
        try
        {
            while (true)
                _ = ServeAsync(await _listener.AcceptTcpClientAsync(_cts.Token));
        }
        catch (Exception e) when (e is OperationCanceledException or SocketException or ObjectDisposedException)
        {
        }
    }

    private async Task ServeAsync(TcpClient client)
    {
        Interlocked.Increment(ref _connections);
        try
        {
            using var _ = client;
            client.NoDelay = true;
            await using var stream = client.GetStream();
            using var reader = new StreamReader(stream, Encoding.Latin1);
            await Task.Delay(_roundTrip, _cts.Token);
            await SendAsync(stream, "200 ready\r\n");
            while (await reader.ReadLineAsync(_cts.Token) is { } line)
            {
                await Task.Delay(_roundTrip, _cts.Token);
                var parts = line.Split(' ', 3);
                switch (parts[0].ToUpperInvariant())
                {
                    case "AUTHINFO":
                        await SendAsync(stream, parts[1].Equals("USER", StringComparison.OrdinalIgnoreCase) ? "381 more\r\n" : "281 ok\r\n");
                        break;
                    case "STAT":
                        await SendAsync(stream, $"223 0 {parts[1]}\r\n");
                        break;
                    case "DATE":
                        await SendAsync(stream, "111 20260712120000\r\n");
                        break;
                    case "BODY":
                        await SendBodyAsync(stream, parts[1]);
                        break;
                    case "QUIT":
                        return;
                    default:
                        await SendAsync(stream, "500 unknown\r\n");
                        break;
                }
            }
        }
        catch (Exception e) when (e is IOException or OperationCanceledException or SocketException or ObjectDisposedException)
        {
        }
        finally
        {
            Interlocked.Decrement(ref _connections);
        }
    }

    private Task SendAsync(Stream stream, string text) => stream.WriteAsync(Encoding.Latin1.GetBytes(text), _cts.Token).AsTask();

    private async Task SendBodyAsync(Stream stream, string id)
    {
        var numbers = id.Trim('<', '>').Split('@')[0].Split('.');
        var (path, name, size) = _files[int.Parse(numbers[0])];
        var index = int.Parse(numbers[1]);
        Interlocked.Increment(ref _bodies);
        var data = ArrayPool<byte>.Shared.Rent(PartSize);
        var encoded = ArrayPool<byte>.Shared.Rent(PartSize * 2 + 1024);
        try
        {
            var offset = (long)index * PartSize;
            var count = (int)Math.Min(PartSize, size - offset);
            using (var handle = File.OpenHandle(path))
            {
                for (var read = 0; read < count;)
                    read += RandomAccess.Read(handle, data.AsSpan(read, count - read), offset + read);
            }
            var length = Encode(data.AsSpan(0, count), encoded, name, index, offset, size);
            await SendAsync(stream, $"222 0 {id}\r\n");
            var clock = Stopwatch.StartNew();
            for (var sent = 0; sent < length;)
            {
                var chunk = Math.Min(ChunkBytes, length - sent);
                await stream.WriteAsync(encoded.AsMemory(sent, chunk), _cts.Token);
                sent += chunk;
                await _line.PaceAsync(chunk, _cts.Token);
                var ahead = sent / _connectionBytesPerSecond - clock.Elapsed.TotalSeconds;
                if (ahead > 0.001)
                    await Task.Delay(TimeSpan.FromSeconds(ahead), _cts.Token);
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(data);
            ArrayPool<byte>.Shared.Return(encoded);
        }
    }

    private static int Encode(ReadOnlySpan<byte> data, Span<byte> output, string name, int index, long offset, long size)
    {
        var total = (size + PartSize - 1) / PartSize;
        var length = Encoding.Latin1.GetBytes(
            $"=ybegin part={index + 1} total={total} line=128 size={size} name={name}\r\n=ypart begin={offset + 1} end={offset + data.Length}\r\n", output);
        var column = 0;
        foreach (var b in data)
        {
            var value = unchecked((byte)(b + 42));
            if (value is 0 or 10 or 13 or 61 || (value == 46 && column == 0))
            {
                output[length++] = 61;
                value = unchecked((byte)(value + 64));
                column++;
            }
            output[length++] = value;
            if (++column < 128)
                continue;
            output[length++] = 13;
            output[length++] = 10;
            column = 0;
        }
        if (column > 0)
        {
            output[length++] = 13;
            output[length++] = 10;
        }
        return length + Encoding.Latin1.GetBytes($"=yend size={data.Length} part={index + 1} pcrc32={Crc32.Compute(data):x8}\r\n.\r\n", output[length..]);
    }

    public async ValueTask DisposeAsync()
    {
        await _cts.CancelAsync();
        _listener.Stop();
    }
}
