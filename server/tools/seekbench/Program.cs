using System.Diagnostics;
using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Streamarr.Core.Media;
using Streamarr.Server;
using Streamarr.Server.Services;
using Streamarr.Server.Transcoding;
using Streamarr.Tests.Shared;
using Streamarr.Tools.SeekBench;

const string ApiKey = "seekbench-api-key-0123456789abcdef";
const string WorkId = "tmdb-movie-1";
const double BufferSeconds = 30;
string[] allModes = ["direct", "rar", "rar-encrypted", "remux", "transcode"];

var arguments = args.Chunk(2).Where(p => p.Length == 2).ToDictionary(p => p[0].TrimStart('-'), p => p[1]);
if (args.Contains("--help"))
{
    Console.WriteLine($"""
        Measures seeks end to end: real server, real ffmpeg, a provider with latency and speed limits.
          --modes {string.Join(',', allModes)}
          --runs 3  --rtt 60 (ms)  --conn-mbit 32  --line-mbit 500  --connections 20  --cache-mb 512
          --mbit 70  --seconds 480 (source)  --dir <media and state directory>  --port 39310 (and +1 for NNTP)
          --json <result file>  --keep-media true  --rival true (a second viewer plays along)
        """);
    return 0;
}
int Int(string name, int fallback) => arguments.TryGetValue(name, out var v) ? int.Parse(v, CultureInfo.InvariantCulture) : fallback;
var modes = arguments.GetValueOrDefault("modes", string.Join(',', allModes)).Split(',');
var (runs, port, seconds, connections) = (Int("runs", 3), Int("port", 39310), Int("seconds", 480), Int("connections", 20));
var directory = Path.GetFullPath(arguments.GetValueOrDefault("dir", Path.Combine(Path.GetTempPath(), "streamarr-seekbench")));
Directory.CreateDirectory(directory);

var mkv = await Media.EnsureMkvAsync(directory, Int("mbit", 70), seconds);
await using var nntp = new SlowNntpServer(port + 1, TimeSpan.FromMilliseconds(Int("rtt", 60)), Int("conn-mbit", 32) * 125_000d, Int("line-mbit", 500) * 125_000d);
var results = new List<(string Mode, string Case, SeekTiming Timing, int Articles, int Restarts)>();
foreach (var mode in modes)
{
    var files = mode is "rar" or "rar-encrypted" ? await Media.EnsureRarAsync(directory, mkv, mode == "rar-encrypted") : [mkv];
    var xml = NzbTestFixtures.BuildNzbXml(files.Select(nntp.Publish).ToArray());
    if (mode == "rar-encrypted")
        xml = xml.Insert(xml.IndexOf("<file ", StringComparison.Ordinal), $"<head><meta type=\"password\">{Media.RarPassword}</meta></head>");
    var nzb = Path.Combine(directory, $"{mode}.nzb");
    await File.WriteAllTextAsync(nzb, xml);
    for (var run = 0; run < runs; run++)
        await RunAsync(mode, nzb, run);
}

Print();
if (arguments.TryGetValue("json", out var json))
{
    await File.WriteAllTextAsync(json, JsonSerializer.Serialize(
        results.Select(r => new { r.Mode, r.Case, r.Timing.FirstByteMs, r.Timing.TwoSecondsMs, r.Timing.TenSecondsMs, r.Articles, r.Restarts }),
        new JsonSerializerOptions { WriteIndented = true }));
}
if (arguments.GetValueOrDefault("keep-media") != "true")
    Directory.Delete(directory, recursive: true);
return 0;

async Task RunAsync(string mode, string nzb, int run)
{
    var state = Directory.CreateDirectory(Path.Combine(directory, $"state-{Guid.NewGuid():N}")).FullName;
    var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = Environments.Production });
    builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
    builder.Logging.SetMinimumLevel(LogLevel.Warning);
    builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["Serilog:MinimumLevel:Default"] = "Fatal",
        ["Streamarr:ApiKey"] = ApiKey,
        ["Streamarr:Admin:Password"] = "seekbench-admin-password",
        ["Streamarr:ConnectionString"] = $"Data Source={Path.Combine(state, "streamarr.db")}",
        ["Streamarr:DataProtectionKeysPath"] = Path.Combine(state, "keys"),
        ["Streamarr:AllowLocalNzbFiles"] = "true",
        ["Streamarr:ConnectionBudget"] = connections.ToString(CultureInfo.InvariantCulture),
        ["Streamarr:SegmentCacheSizeMb"] = Int("cache-mb", 512).ToString(CultureInfo.InvariantCulture),
        ["Streamarr:PreDownload:CachePath"] = Path.Combine(state, "pre-download"),
        ["Streamarr:Repair:WorkspacePath"] = Path.Combine(state, "repair"),
        ["Streamarr:Transcoding:WorkspacePath"] = Path.Combine(state, "transcode"),
        ["Streamarr:Providers:0:Name"] = "slow",
        ["Streamarr:Providers:0:Host"] = "127.0.0.1",
        ["Streamarr:Providers:0:Port"] = (port + 1).ToString(CultureInfo.InvariantCulture),
        ["Streamarr:Providers:0:UseSsl"] = "false",
        ["Streamarr:Providers:0:Username"] = "user",
        ["Streamarr:Providers:0:Password"] = "pass",
        ["Streamarr:Providers:0:MaxConnections"] = connections.ToString(CultureInfo.InvariantCulture),
    });
    builder.AddStreamarrServer();
    builder.Services.Configure<HostOptions>(o => o.BackgroundServiceExceptionBehavior = BackgroundServiceExceptionBehavior.Ignore);
    await using var app = builder.Build();
    app.UseStreamarrServer();
    await app.StartAsync();
    app.Services.GetRequiredService<IReleaseStore>().Register(WorkId, new Release
    {
        ReleaseId = "seekbench", Title = "Seek.Bench.2024.1080p.BluRay.H.264", Indexer = "seekbench", SizeBytes = new FileInfo(mkv).Length, Score = 900, NzbUrl = nzb,
    });
    using var http = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}"), Timeout = TimeSpan.FromMinutes(3) };
    http.DefaultRequestHeaders.Authorization = new("Bearer", ApiKey);
    while (nntp.Connections < connections)
        await Task.Delay(50);
    await Task.Delay(500);

    var resolved = await http.PostAsJsonAsync("/api/v1/resolve", new { releaseId = "seekbench", workId = WorkId, client = "seekbench" });
    var stream = (await resolved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("streamUrl").GetString()!;
    var transcodes = app.Services.GetRequiredService<TranscodeSessionManager>();
    var hls = mode is "remux" or "transcode";
    var resume = seconds / 2;
    IPlayer? player = null;
    using var ended = new CancellationTokenSource();
    var rival = arguments.GetValueOrDefault("rival") == "true" ? RivalAsync(http, stream, FileSize(app, stream), ended.Token) : null;
    try
    {
        // A player that resumes: the HLS session is created at the position, direct play opens the file there.
        await MeasureAsync("resume", async () =>
        {
            var clock = Stopwatch.StartNew();
            player = hls ? await OpenHlsAsync(resume) : new DirectPlayer(http, stream, FileSize(app, stream), seconds, BufferSeconds);
            var opened = clock.Elapsed.TotalMilliseconds;
            var timing = await player.SeekAsync(resume);
            return new SeekTiming(opened + timing.FirstByteMs, opened + timing.TwoSecondsMs, opened + timing.TenSecondsMs);
        });
        await MeasureAsync("resume, then -10", () => player!.SeekAsync(resume - 10));
        await player!.PlayAsync(12);
        await MeasureAsync("-10", () => player.SeekAsync(player.Playhead - 10));
        await player.PlayAsync(10);
        await MeasureAsync("-20", () => player.SeekAsync(player.Playhead - 20));
        await player.PlayAsync(10);
        await MeasureAsync("+10", () => player.SeekAsync(player.Playhead + 10));
        await player.PlayAsync(2);
        await MeasureAsync("+30", () => player.SeekAsync(player.Playhead + 30));
        await player.PlayAsync(2);
        var before = player.Playhead;
        await MeasureAsync("far (to 1/8)", () => player.SeekAsync(seconds / 8d));
        await player.PlayAsync(2);
        await MeasureAsync("-10 after far", () => player.SeekAsync(player.Playhead - 10));
        await player.PlayAsync(2);
        await MeasureAsync("far and back", () => player.SeekAsync(before));
        await player.PlayAsync(2);
        await MeasureAsync("5 quick -10", () => QuickAsync(player, -10));
        await player.PlayAsync(2);
        await MeasureAsync("5 quick +10", () => QuickAsync(player, 10));
        await player.PlayAsync(2);
        await MeasureAsync("far (to 7/8)", () => player.SeekAsync(seconds * 7 / 8d));
        await MeasureAsync("5 quick -10, cold", () => QuickAsync(player, -10));
        if (!hls)
            await MeasureAsync("start at 0", () => player.SeekAsync(0));
    }
    finally
    {
        if (player is not null)
            await player.DisposeAsync();
        await ended.CancelAsync();
        if (rival is not null)
        {
            var stalled = await rival;
            Console.WriteLine(string.Create(CultureInfo.InvariantCulture, $"[{mode} #{run + 1}] the other viewer stalled for {stalled:0.0} s"));
        }
        await app.StopAsync();
        Directory.Delete(state, recursive: true);
    }

    async Task<IPlayer> OpenHlsAsync(double start)
    {
        var created = await http.PostAsJsonAsync("/api/v1/transcoding/sessions", new Dictionary<string, object?>
        {
            ["streamToken"] = stream.Split('/').Last(),
            ["startPositionSeconds"] = start,
            ["mode"] = mode,
            ["maxHeight"] = mode == "transcode" ? 480 : null,
            ["client"] = new { videoCodecs = new[] { "h264" }, audioCodecs = new[] { "aac", "ac3" }, containers = new[] { "mp4" }, maxAudioChannels = 6 },
        });
        var body = await created.Content.ReadFromJsonAsync<JsonElement>();
        if (!created.IsSuccessStatusCode)
            throw new InvalidOperationException($"session create failed: {body}");
        return await HlsPlayer.OpenAsync(http, new Uri(http.BaseAddress!, body.GetProperty("playlistUrl").GetString()!), BufferSeconds);
    }

    async Task MeasureAsync(string name, Func<Task<SeekTiming>> seek)
    {
        var (articles, restarts) = (nntp.Bodies, transcodes.Sessions.Sum(s => s.Restarts));
        var timing = await seek();
        results.Add((mode, name, timing, nntp.Bodies - articles, transcodes.Sessions.Sum(s => s.Restarts) - restarts));
        Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
            $"[{mode} #{run + 1}] {name,-18} first {timing.FirstByteMs,6:0} ms  2 s {timing.TwoSecondsMs,6:0} ms  10 s {timing.TenSecondsMs,6:0} ms  articles {results[^1].Articles,3}  restarts {results[^1].Restarts}"));
    }
}

/// <summary>A second viewer from the start of the file with a buffer of 10 s; returns how long it had nothing to play.</summary>
async Task<double> RivalAsync(HttpClient http, string stream, long size, CancellationToken ct)
{
    var (rate, position, stalled) = ((double)size / seconds, 0L, 0d);
    try
    {
        await using var body = await http.GetStreamAsync(stream, ct);
        var buffer = new byte[256 * 1024];
        var clock = Stopwatch.StartNew();
        while (await body.ReadAsync(buffer, ct) is > 0 and var read)
        {
            position += read;
            var ahead = position / rate - (clock.Elapsed.TotalSeconds - stalled);
            if (ahead < 0)
                stalled -= ahead;
            else if (ahead > 10)
                await Task.Delay(TimeSpan.FromSeconds(ahead - 10), ct);
        }
    }
    catch (OperationCanceledException)
    {
    }
    return stalled;
}

static async Task<SeekTiming> QuickAsync(IPlayer player, double step)
{
    for (var i = 0; i < 4; i++)
    {
        await player.SeekAsync(player.Playhead + step, wait: false);
        await Task.Delay(300);
    }
    return await player.SeekAsync(player.Playhead + step);
}

static long FileSize(WebApplication app, string stream)
    => app.Services.GetRequiredService<SessionManager>().TryGetSession(stream.Split('/').Last(), out var session)
        ? session.File.SizeBytes
        : throw new InvalidOperationException("The stream session is gone.");

void Print()
{
    Console.WriteLine();
    Console.WriteLine("| Mode | Seek | First byte | 2 s | 10 s | Articles | Restarts |");
    Console.WriteLine("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
    foreach (var group in results.GroupBy(r => (r.Mode, r.Case)))
    {
        Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
            $"| {group.Key.Mode} | {group.Key.Case} | {Median(group.Select(r => r.Timing.FirstByteMs))} | {Median(group.Select(r => r.Timing.TwoSecondsMs))} | {Median(group.Select(r => r.Timing.TenSecondsMs))} | {Median(group.Select(r => (double?)r.Articles))} | {Median(group.Select(r => (double?)r.Restarts))} |"));
    }
}

static string Median(IEnumerable<double?> values)
{
    var sorted = values.Select(v => v ?? double.PositiveInfinity).Order().ToList();
    var middle = sorted[sorted.Count / 2];
    return double.IsInfinity(middle) ? "never" : middle.ToString("0", CultureInfo.InvariantCulture);
}
