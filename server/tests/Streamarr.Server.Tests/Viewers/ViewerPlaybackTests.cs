using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Streamarr.Core.Media;
using Streamarr.Server.Contracts;
using Streamarr.Server.Services;
using Streamarr.Server.Tests.Transcoding;
using Streamarr.Server.Transcoding;
using Streamarr.Server.Viewers.Playback;
using Streamarr.Usenet.Exceptions;

namespace Streamarr.Server.Tests.Viewers;

/// <summary>Viewer playback over the real HTTP pipeline: every state, decision and enforcement path with fake resolve and ffmpeg boundaries.</summary>
public sealed class ViewerPlaybackTests(ViewerPlaybackFactory factory) : IClassFixture<ViewerPlaybackFactory>, IAsyncLifetime
{
    private const string Password = "correct horse battery";
    private const string Base = "/api/v1/viewer/playback";
    private const string Movie = "tmdb-movie-501";
    private HttpClient _admin = null!;

    public async Task InitializeAsync()
    {
        _admin = await factory.AdminAsync();
        await ViewerApi.ConfigureAsync(_admin, new { enabled = true });
        factory.Resolver.Script = null;
        factory.Resolver.Repairs.Clear();
        factory.Media.FailModes.Clear();
        factory.Media.DeadStreams.Clear();
        factory.Media.Server = FakePlaybackMedia.Available();
        factory.Media.StartGate = null;
        factory.Media.StartIgnoresCancellation = false;
        factory.Media.ProbeGate = null;
    }

    public Task DisposeAsync()
    {
        _admin.Dispose();
        return Task.CompletedTask;
    }

    private static readonly object AppleTv = Device("tvos", vlc: false, Native(["mp4"], [Video("h264"), Video("hevc", 10, "hdr10", "hlg")], ["aac", "ac3", "eac3"], ["webvtt", "mov_text"], 6));
    private static readonly object AppleTvWithVlc = Device("tvos", vlc: true, Native(["mp4"], [Video("h264"), Video("hevc", 10, "hdr10", "hlg")], ["aac", "ac3", "eac3"], ["webvtt", "mov_text"], 6));
    private static readonly object Chrome = Device("web", vlc: false, new
    {
        engine = "web", hls = true, maxAudioChannels = 2, containers = new[] { "mp4", "webm" },
        videoCodecs = new[] { Video("h264"), Video("av1", 10) }, audioCodecs = new[] { new { codec = "aac" }, new { codec = "opus" } },
        subtitleFormats = new[] { "webvtt" },
    });

    private static object Device(string platform, bool vlc, params object[] engines) => new { platform, vlcAvailable = vlc, engines };

    private static object Native(string[] containers, object[] video, string[] audio, string[] subtitles, int channels)
        => new { engine = "native", hls = true, maxAudioChannels = channels, containers, videoCodecs = video, audioCodecs = audio.Select(a => new { codec = a }).ToArray(), subtitleFormats = subtitles };

    private static object Video(string codec, int? maxBitDepth = null, params string[] hdrFormats) => new { codec, maxBitDepth, hdrFormats };

    private static SourceMediaInfo Mp4() => TranscodeTestData.Media(container: "mov,mp4,m4a,3gp,3g2,mj2", audioCodec: "aac", channels: 2);

    private static SourceMediaInfo Mkv(params SourceSubtitleStream[] subtitles)
        => TranscodeTestData.Media(container: "matroska,webm", audioCodec: "eac3", channels: 6, subtitles: subtitles);

    private static SourceMediaInfo Mpeg2() => TranscodeTestData.Media(codec: "mpeg2video", width: 720, height: 576, container: "mpeg", audioCodec: "ac3", channels: 2);

    private static SourceMediaInfo DualAudio() => Mkv() with
    {
        Audio =
        [
            new SourceAudioStream { Index = 1, Codec = "ac3", Channels = 6, Language = "ger", IsDefault = true, SampleRate = 48_000 },
            new SourceAudioStream { Index = 2, Codec = "ac3", Channels = 2, Language = "eng", SampleRate = 48_000 },
        ],
        Subtitles =
        [
            TranscodeTestData.Subtitle(3, "ass", "ger"),
            TranscodeTestData.Subtitle(4, "ass", "eng"),
            TranscodeTestData.Subtitle(5, "subrip", "ger", forced: true),
        ],
    };

    private string Release(SourceMediaInfo media, string workId = Movie, string title = "Catalog.Movie.2021.1080p.WEB-DL.DDP5.1.H.264-GRP")
    {
        var id = factory.Releases.Register(workId, title);
        factory.Media.Sources[id] = media;
        return id;
    }

    private async Task<(HttpClient Client, string Username)> ViewerAsync(string name, object? permissions = null, string device = "Living Room TV")
    {
        var (client, username, _) = await ViewerWithIdAsync(name, permissions, device);
        return (client, username);
    }

    private async Task<(HttpClient Client, string Username, string Id)> ViewerWithIdAsync(string name, object? permissions = null, string device = "Living Room TV")
    {
        var username = $"{name}-{Guid.NewGuid():N}"[..24];
        var created = await ViewerApi.CreateAsync(_admin, new { username, password = Password, permissions });
        return (await DeviceAsync(username, device), username, created.GetProperty("viewer").GetProperty("id").GetString()!);
    }

    private async Task<HttpClient> DeviceAsync(string username, string device)
    {
        using var anon = factory.CreateClient();
        var login = await ViewerApi.LoginAsync(anon, username, Password, device);
        Assert.True(login.IsSuccessStatusCode, await login.Content.ReadAsStringAsync());
        var body = await login.Content.ReadFromJsonAsync<JsonElement>();
        return factory.Bearer(body.GetProperty("session").GetProperty("accessToken").GetString()!);
    }

    private static async Task<JsonElement> StartAsync(HttpClient client, object body, HttpStatusCode expected = HttpStatusCode.Accepted)
    {
        var response = await client.PostAsJsonAsync(Base, body);
        var text = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == expected, $"expected {(int)expected}, got {(int)response.StatusCode}: {text}");
        return JsonDocument.Parse(text).RootElement;
    }

    private static JsonValueKind ValueKind(JsonElement body, string name) => body.TryGetProperty(name, out var value) ? value.ValueKind : JsonValueKind.Null;

    private static object Play(string? releaseId, object device, object? preferences = null, long? start = null, int? audio = null, int? subtitle = null, string workId = Movie)
        => new { workId, releaseId, device, preferences, startPositionTicks = start, audioStreamIndex = audio, subtitleStreamIndex = subtitle };

    private static async Task<JsonElement> GetAsync(HttpClient client, string id, HttpStatusCode expected = HttpStatusCode.OK)
    {
        var response = await client.GetAsync($"{Base}/{id}");
        var text = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == expected, $"expected {(int)expected}, got {(int)response.StatusCode}: {text}");
        return JsonDocument.Parse(text).RootElement;
    }

    private static async Task<JsonElement> WaitAsync(HttpClient client, string id, Func<JsonElement, bool>? until = null)
    {
        until ??= b => b.GetProperty("state").GetString() is "ready" or "failed";
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (true)
        {
            var body = await GetAsync(client, id);
            if (until(body))
                return body;
            Assert.True(DateTime.UtcNow < deadline, $"timed out waiting; last state: {body}");
            await Task.Delay(10);
        }
    }

    private static string State(JsonElement body) => body.GetProperty("state").GetString()!;

    private static string Id(JsonElement body) => body.GetProperty("playbackId").GetString()!;

    private static string[] Codes(JsonElement reasons) => reasons.EnumerateArray().Select(r => r.GetProperty("code").GetString()!).ToArray();

    private static JsonElement Error(JsonElement body) => body.GetProperty("error");

    private async Task<JsonElement> ReadyAsync(HttpClient client, object body)
    {
        var created = await StartAsync(client, body);
        var ready = await WaitAsync(client, Id(created));
        Assert.True(State(ready) == "ready", ready.ToString());
        return ready;
    }

    [Fact]
    public async Task Start_Answers202_ThenResolvesPlans_AndIsReadyForDirectPlay()
    {
        var (viewer, _) = await ViewerAsync("direct");
        var release = Release(Mp4());
        var hold = new TaskCompletionSource();
        factory.Resolver.Script = async (call, observer, ct) =>
        {
            observer.HopStarted(call.ReleaseId, 0);
            await hold.Task.WaitAsync(ct);
            observer.HopFinished(call.ReleaseId, "ready");
            return FakePlaybackResolver.Ready(call.ReleaseId);
        };

        var response = await viewer.PostAsJsonAsync(Base, Play(release, AppleTv, start: 42 * TimeSpan.TicksPerSecond));
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal((true, true, TimeSpan.Zero), (response.Headers.CacheControl!.Private, response.Headers.CacheControl.NoStore, response.Headers.CacheControl.MaxAge));
        var created = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal($"{Base}/{Id(created)}", response.Headers.Location?.AbsolutePath);
        Assert.Equal(0, created.GetProperty("revision").GetInt32());

        var resolving = await WaitAsync(viewer, Id(created), b => State(b) == "resolving" && b.GetProperty("attempts").GetArrayLength() == 1);
        Assert.Equal("resolving", resolving.GetProperty("attempts")[0].GetProperty("status").GetString());
        Assert.Equal(500, resolving.GetProperty("pollAfterMs").GetInt32());
        Assert.Equal(JsonValueKind.Null, resolving.GetProperty("url").ValueKind);
        factory.Media.ProbeGate = new TaskCompletionSource();
        hold.SetResult();
        var planning = await WaitAsync(viewer, Id(created), b => State(b) == "planning");
        Assert.Equal(release, planning.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(JsonValueKind.Null, planning.GetProperty("streamToken").ValueKind);
        factory.Media.ProbeGate.SetResult();

        var ready = await WaitAsync(viewer, Id(created));
        Assert.Equal("ready", State(ready));
        Assert.Equal(0, ready.GetProperty("pollAfterMs").GetInt32());
        Assert.Equal(("direct", "native"), (ready.GetProperty("method").GetString(), ready.GetProperty("engine").GetString()));
        Assert.Equal($"/api/v1/stream/{FakePlaybackResolver.Token(release)}", ready.GetProperty("url").GetString());
        Assert.Equal(FakePlaybackResolver.Token(release), ready.GetProperty("streamToken").GetString());
        Assert.Equal(42 * TimeSpan.TicksPerSecond, ready.GetProperty("startPositionTicks").GetInt64());
        Assert.Equal(release, ready.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal("ready", ready.GetProperty("attempts")[0].GetProperty("status").GetString());
        Assert.Contains("direct_play", Codes(ready.GetProperty("decision").GetProperty("reasons")));
        var media = ready.GetProperty("mediaInfo");
        Assert.Equal("mp4", media.GetProperty("container").GetString());
        Assert.Equal(6_000_000_000L, media.GetProperty("durationTicks").GetInt64());
        Assert.Equal("original", media.GetProperty("audioTracks")[0].GetProperty("deliveredAs").GetString());
        Assert.True(media.GetProperty("audioTracks")[0].GetProperty("selected").GetBoolean());
        Assert.Equal(JsonValueKind.Null, ready.GetProperty("error").ValueKind);
        var call = Assert.Single(factory.Resolver.Calls, c => c.ReleaseId == release);
        Assert.True(call.AutoFallback);
        Assert.Equal(Movie, call.WorkId);
    }

    [Fact]
    public async Task Buffer_ReportsWhatTheServerHoldsOfThePlayingFile_OnlyToTheOwningDevice()
    {
        var (viewer, username) = await ViewerAsync("buffer");
        var release = Release(Mp4());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        var url = $"{Base}/{Id(ready)}/buffer";

        var unknown = await viewer.GetFromJsonAsync<JsonElement>(url);
        Assert.False(unknown.GetProperty("known").GetBoolean());
        Assert.Equal(0, unknown.GetProperty("ranges").GetArrayLength());

        factory.Media.Buffers[FakePlaybackResolver.Token(release)] = new PlaybackBufferResponse
        {
            Known = true,
            Percent = 40,
            Ranges = [new ByteRangeResponse { Start = 0, End = 0.3 }, new ByteRangeResponse { Start = 0.5, End = 0.6 }],
        };
        var known = await viewer.GetFromJsonAsync<JsonElement>(url);
        Assert.True(known.GetProperty("known").GetBoolean());
        Assert.Equal(40, known.GetProperty("percent").GetDouble());
        Assert.False(known.GetProperty("complete").GetBoolean());
        Assert.Equal([0.3, 0.6], known.GetProperty("ranges").EnumerateArray().Select(r => r.GetProperty("end").GetDouble()));

        using var otherDevice = await DeviceAsync(username, "Phone");
        Assert.Equal(HttpStatusCode.NotFound, (await otherDevice.GetAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await viewer.GetAsync($"{Base}/nope/buffer")).StatusCode);
    }

    [Fact]
    public async Task MkvOnAppleTv_IsRemuxedIntoHls_WithTheEngineProfile_AtTheStartPosition()
    {
        var (viewer, _) = await ViewerAsync("remux");
        var release = Release(Mkv(TranscodeTestData.Subtitle(2, "subrip", "eng")));

        var ready = await ReadyAsync(viewer, Play(release, AppleTv, start: 90 * TimeSpan.TicksPerSecond));

        Assert.Equal(("remux", "native"), (ready.GetProperty("method").GetString(), ready.GetProperty("engine").GetString()));
        var started = factory.Media.Starts.Single(s => s.StreamToken == FakePlaybackResolver.Token(release));
        Assert.Equal($"/api/v1/transcode/{started.Id}/master.m3u8", ready.GetProperty("url").GetString());
        Assert.Equal(ModePreference.Remux, started.Mode);
        Assert.Equal(90, started.StartSeconds);
        Assert.Equal(["mp4"], started.Client.Containers);
        Assert.True(started.Client.Supports10Bit is false);
        Assert.Equal(6, started.Client.MaxAudioChannels);
        var reasons = Codes(ready.GetProperty("decision").GetProperty("reasons"));
        Assert.Contains("container_unsupported", reasons);
        Assert.Contains("audio_copied", reasons);
        var skipped = ready.GetProperty("decision").GetProperty("skipped");
        Assert.Equal("direct", skipped[0].GetProperty("method").GetString());
        Assert.Contains("container_unsupported", Codes(skipped[0].GetProperty("reasons")));
        var audio = ready.GetProperty("mediaInfo").GetProperty("audioTracks")[0];
        Assert.Equal(("copy", "eac3"), (audio.GetProperty("deliveredAs").GetString(), audio.GetProperty("deliveredCodec").GetString()));
        Assert.Equal("webvtt", ready.GetProperty("mediaInfo").GetProperty("subtitleTracks")[0].GetProperty("deliveredAs").GetString());
    }

    [Fact]
    public async Task RemuxThatCannotStart_FallsThroughToVlc_AndSaysWhy()
    {
        var (viewer, _) = await ViewerAsync("remuxfail");
        var release = Release(Mkv());
        factory.Media.FailModes[ModePreference.Remux] = "remux_not_possible";

        var ready = await ReadyAsync(viewer, Play(release, AppleTvWithVlc));

        Assert.Equal(("direct", "vlc"), (ready.GetProperty("method").GetString(), ready.GetProperty("engine").GetString()));
        Assert.Contains("vlc_fallback", Codes(ready.GetProperty("decision").GetProperty("reasons")));
        var skipped = ready.GetProperty("decision").GetProperty("skipped").EnumerateArray().ToList();
        Assert.Contains(skipped, s => s.GetProperty("method").GetString() == "remux" && Codes(s.GetProperty("reasons")).Contains("remux_not_possible"));
    }

    [Fact]
    public async Task AllHlsStartsFailing_Fails_WithTheStartErrorAndSuggestions()
    {
        var (viewer, _) = await ViewerAsync("hlsfail");
        var release = Release(Mpeg2());
        factory.Media.FailModes[ModePreference.Transcode] = "transcode_capacity";

        var created = await StartAsync(viewer, Play(release, Chrome));
        var failed = await WaitAsync(viewer, Id(created));

        Assert.Equal("failed", State(failed));
        Assert.Equal("transcode_capacity", Error(failed).GetProperty("code").GetString());
        Assert.Contains("retry", failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()));
        Assert.Equal(JsonValueKind.Null, failed.GetProperty("url").ValueKind);
    }

    [Fact]
    public async Task DeadRelease_FallsBack_AndTheAttemptsAndFallbackStateShowIt()
    {
        var (viewer, _) = await ViewerAsync("fallback");
        var dead = Release(Mp4(), title: "Catalog.Movie.2021.2160p.UHD.BluRay.TrueHD.Atmos.7.1.DV.HDR10.x265-GRP");
        var good = Release(Mp4());
        var hold = new TaskCompletionSource();
        factory.Resolver.Script = async (call, observer, ct) =>
        {
            observer.HopStarted(dead, 0);
            observer.HopFinished(dead, "dead");
            observer.HopStarted(good, 1);
            await hold.Task.WaitAsync(ct);
            observer.HopFinished(good, "ready");
            return FakePlaybackResolver.Ready(good) with
            {
                FallbackFromReleaseId = dead,
                Attempts = [new ResolveAttempt { ReleaseId = dead, Status = "dead" }, new ResolveAttempt { ReleaseId = good, Status = "ready" }],
            };
        };

        var created = await StartAsync(viewer, Play(dead, AppleTv));
        var fallback = await WaitAsync(viewer, Id(created), b => State(b) == "fallback");
        Assert.Equal(["dead", "resolving"], fallback.GetProperty("attempts").EnumerateArray().Select(a => a.GetProperty("status").GetString()));
        Assert.Equal(dead, fallback.GetProperty("fallbackFrom").GetProperty("releaseId").GetString());
        Assert.Equal("Catalog.Movie.2021.2160p.UHD.BluRay.TrueHD.Atmos.7.1.DV.HDR10.x265-GRP", fallback.GetProperty("fallbackFrom").GetProperty("name").GetString());
        hold.SetResult();

        var ready = await WaitAsync(viewer, Id(created));
        Assert.Equal("ready", State(ready));
        Assert.Equal([dead, good], ready.GetProperty("attempts").EnumerateArray().Select(a => a.GetProperty("releaseId").GetString()));
        Assert.Equal(["dead", "ready"], ready.GetProperty("attempts").EnumerateArray().Select(a => a.GetProperty("status").GetString()));
        Assert.Equal(good, ready.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(FakePlaybackResolver.Token(good), ready.GetProperty("streamToken").GetString());
        Assert.Contains("fallback_used", Codes(ready.GetProperty("decision").GetProperty("reasons")));
    }

    [Fact]
    public async Task DeadWithoutAWayOut_Fails_WithReleaseDead()
    {
        var (viewer, _) = await ViewerAsync("dead");
        var dead = Release(Mp4());
        factory.Resolver.Script = (call, observer, _) =>
        {
            observer.HopStarted(dead, 0);
            observer.HopFinished(dead, "dead");
            return Task.FromResult(new ResolveResponse { ReleaseId = dead, Status = "dead", Attempts = [new ResolveAttempt { ReleaseId = dead, Status = "dead" }] });
        };

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(dead, AppleTv))));

        Assert.Equal("release_dead", Error(failed).GetProperty("code").GetString());
        Assert.Equal(dead, Error(failed).GetProperty("params").GetProperty("releaseId").GetString());
        Assert.False(Error(failed).GetProperty("params").TryGetProperty("suggestedReleaseId", out _));
        Assert.Equal(["otherVersion", "retry"], failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()));
        Assert.Equal("dead", failed.GetProperty("attempts")[0].GetProperty("status").GetString());
    }

    [Fact]
    public async Task Repair_ShowsProgressAndEta_ThenPlaysTheRepairedCopy()
    {
        var (viewer, _) = await ViewerAsync("repair");
        var release = Release(Mp4());
        var repair = new RepairStatusInfo { JobId = "job-1", Disposition = "repairable", State = "downloadingRecovery", Phase = "recovery", ProgressPercent = 40, EtaSeconds = 12, RetryAfterSeconds = 5 };
        factory.Resolver.Repairs[release] = repair;
        factory.Resolver.Script = (call, observer, _) =>
        {
            observer.HopStarted(release, 0);
            if (call.AutoFallback)
            {
                observer.HopFinished(release, "dead");
                return Task.FromResult(new ResolveResponse { ReleaseId = release, Status = "dead", Playability = "repairing", Repair = repair });
            }
            observer.HopFinished(release, "ready");
            return Task.FromResult(FakePlaybackResolver.Ready(release) with { OriginHealth = "dead", Playability = "repairedReady" });
        };

        var created = await StartAsync(viewer, Play(release, AppleTv));
        var repairing = await WaitAsync(viewer, Id(created), b => State(b) == "repairing");
        Assert.Equal(40, repairing.GetProperty("repair").GetProperty("progressPercent").GetInt32());
        Assert.Equal(12, repairing.GetProperty("repair").GetProperty("etaSeconds").GetDouble());
        Assert.Equal(5000, repairing.GetProperty("pollAfterMs").GetInt32());
        factory.Resolver.Repairs[release] = repair with { State = "ready", ProgressPercent = 100, EtaSeconds = null, RetryAfterSeconds = null };

        var ready = await WaitAsync(viewer, Id(created));
        Assert.Equal("ready", State(ready));
        Assert.Contains("repaired_copy", Codes(ready.GetProperty("decision").GetProperty("reasons")));
        Assert.Contains(factory.Resolver.Calls, c => c.ReleaseId == release && !c.AutoFallback);
    }

    [Fact]
    public async Task DuringPlay_TheGetReportsTheLiveRepairState_UntilItIsTerminal_ThenKeepsIt()
    {
        var (viewer, _) = await ViewerAsync("liverepair");
        var release = Release(Mp4());
        var repair = new RepairStatusInfo { JobId = "job-live", Disposition = "repairable", State = "downloadingRecovery", Phase = "recovery", ProgressPercent = 10, EtaSeconds = 80, RetryAfterSeconds = 5, ProgressiveEligible = true };
        factory.Resolver.Script = (_, observer, _) =>
        {
            observer.HopStarted(release, 0);
            observer.HopFinished(release, "ready");
            return Task.FromResult(FakePlaybackResolver.Ready(release) with { Playability = "repairing", Repair = repair });
        };
        factory.Resolver.Repairs[release] = repair;
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        Assert.Equal("downloadingRecovery", ready.GetProperty("repair").GetProperty("state").GetString());

        async Task<JsonElement> NextAsync()
        {
            factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
            return (await GetAsync(viewer, Id(ready))).GetProperty("repair");
        }

        factory.Resolver.Repairs[release] = repair with { State = "reconstructing", Phase = "reconstruct", ProgressPercent = 70, EtaSeconds = 20, ProgressiveEligible = false };
        var moving = await NextAsync();
        Assert.Equal("reconstructing", moving.GetProperty("state").GetString());
        Assert.Equal(70, moving.GetProperty("progressPercent").GetInt32());
        Assert.Equal(20, moving.GetProperty("etaSeconds").GetDouble());
        Assert.True(moving.GetProperty("progressiveEligible").GetBoolean());

        factory.Resolver.Repairs[release] = repair with { State = "ready", Phase = null, ProgressPercent = 100, EtaSeconds = null, RetryAfterSeconds = null };
        Assert.Equal("ready", (await NextAsync()).GetProperty("state").GetString());
        factory.Resolver.Repairs[release] = repair with { JobId = "job-later", State = "failed" };
        Assert.Equal("ready", (await NextAsync()).GetProperty("state").GetString());
    }

    [Fact]
    public async Task DuringPlay_ARepairThatFailsOrVanishes_IsReportedAsTerminal()
    {
        var (viewer, _) = await ViewerAsync("liverepairfail");
        var release = Release(Mp4());
        var repair = new RepairStatusInfo { JobId = "job-dies", Disposition = "repairable", State = "downloadingRecovery", Phase = "recovery", ProgressPercent = 10, EtaSeconds = 80, RetryAfterSeconds = 5 };
        factory.Resolver.Script = (_, _, _) => Task.FromResult(FakePlaybackResolver.Ready(release) with { Playability = "repairing", Repair = repair });
        factory.Resolver.Repairs[release] = repair;
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        await GetAsync(viewer, Id(ready));

        factory.Resolver.Repairs[release] = repair with { State = "failed", Phase = null, EtaSeconds = null, RetryAfterSeconds = null, FailureReason = "insufficient parity" };
        Assert.Equal("downloadingRecovery", (await GetAsync(viewer, Id(ready))).GetProperty("repair").GetProperty("state").GetString());
        factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
        var failed = (await GetAsync(viewer, Id(ready))).GetProperty("repair");
        Assert.Equal("failed", failed.GetProperty("state").GetString());
        Assert.Equal("insufficient parity", failed.GetProperty("failureReason").GetString());
        Assert.Equal("ready", State(await GetAsync(viewer, Id(ready))));

        var (other, _) = await ViewerAsync("liverepairgone");
        factory.Resolver.Repairs[release] = repair;
        var second = await ReadyAsync(other, Play(release, AppleTv));
        factory.Resolver.Repairs.TryRemove(release, out _);
        factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
        var gone = (await GetAsync(other, Id(second))).GetProperty("repair");
        Assert.Equal("cancelled", gone.GetProperty("state").GetString());
        Assert.Equal("repair_job_gone", gone.GetProperty("failureReason").GetString());
    }

    [Fact]
    public async Task DuringPlay_ARepairThatStartsLater_IsShown_ButAnOldFinishedJobIsNot()
    {
        var (viewer, _) = await ViewerAsync("liverepairlate");
        var release = Release(Mp4());
        factory.Resolver.Repairs[release] = new RepairStatusInfo { JobId = "job-old", Disposition = "repairable", State = "ready", ProgressPercent = 100 };
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
        Assert.Equal(JsonValueKind.Null, ValueKind(await GetAsync(viewer, Id(ready)), "repair"));

        factory.Resolver.Repairs[release] = new RepairStatusInfo { JobId = "job-new", Disposition = "repairable", State = "planning", Phase = "plan", RetryAfterSeconds = 5 };
        factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
        Assert.Equal("job-new", (await GetAsync(viewer, Id(ready))).GetProperty("repair").GetProperty("jobId").GetString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ARetryThatFallsBackToAnotherRelease_DropsTheFailedRepairOfTheFirst_OrShowsTheOthersOwn(bool otherRepairs)
    {
        var (viewer, _) = await ViewerAsync(otherRepairs ? "retryrepairown" : "retryrepair");
        var x = Release(Mp4());
        var y = Release(Mkv(), title: "Catalog.Movie.2021.2160p.WEB-DL.DDP5.1.H.265-GRP");
        var repair = new RepairStatusInfo { JobId = "job-x", Disposition = "repairable", State = "reconstructing", ProgressPercent = 70 };
        factory.Resolver.Repairs[x] = repair with { State = "failed", FailureReason = "no parity" };
        var own = new RepairStatusInfo { JobId = "job-y", Disposition = "repairable", State = "downloadingRecovery", Phase = "recovery", ProgressPercent = 30, RetryAfterSeconds = 5 };
        if (otherRepairs)
            factory.Resolver.Repairs[y] = own;
        var calls = 0;
        factory.Resolver.Script = (_, observer, _) =>
        {
            if (Interlocked.Increment(ref calls) == 1)
            {
                observer.HopStarted(x, 0);
                observer.HopFinished(x, "dead");
                return Task.FromResult(new ResolveResponse { ReleaseId = x, Status = "dead", Playability = "repairing", Repair = repair });
            }
            observer.HopStarted(x, 0);
            observer.HopFinished(x, "dead");
            observer.HopStarted(y, 1);
            observer.HopFinished(y, "ready");
            return Task.FromResult(FakePlaybackResolver.Ready(y) with { FallbackFromReleaseId = x, Repair = otherRepairs ? own : null, Playability = otherRepairs ? "repairing" : "remoteReady" });
        };

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(x, AppleTv))));
        Assert.Equal("repair_failed", Error(failed).GetProperty("code").GetString());
        Assert.Equal("failed", failed.GetProperty("repair").GetProperty("state").GetString());

        Assert.Equal(HttpStatusCode.Accepted, (await viewer.PostAsJsonAsync($"{Base}/{Id(failed)}/switch", new { })).StatusCode);
        await WaitAsync(viewer, Id(failed), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        factory.Clock.Advance(ViewerPlaybackService.RepairRefreshInterval);
        var ready = await GetAsync(viewer, Id(failed));
        Assert.Equal("ready", State(ready));
        Assert.Equal(y, ready.GetProperty("version").GetProperty("releaseId").GetString());
        if (otherRepairs)
            Assert.Equal("job-y", ready.GetProperty("repair").GetProperty("jobId").GetString());
        else
            Assert.Equal(JsonValueKind.Null, ValueKind(ready, "repair"));
    }

    [Fact]
    public async Task RepairFailure_Fails_WithRepairFailed()
    {
        var (viewer, _) = await ViewerAsync("repairfail");
        var release = Release(Mp4());
        var repair = new RepairStatusInfo { JobId = "job-2", Disposition = "repairable", State = "reconstructing", ProgressPercent = 70 };
        factory.Resolver.Repairs[release] = repair with { State = "failed", FailureReason = "insufficient parity" };
        factory.Resolver.Script = (call, observer, _)
            => Task.FromResult(new ResolveResponse { ReleaseId = release, Status = "dead", Playability = "repairing", Repair = repair });

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(release, AppleTv))));

        Assert.Equal("repair_failed", Error(failed).GetProperty("code").GetString());
        Assert.Equal("insufficient parity", Error(failed).GetProperty("params").GetProperty("reason").GetString());
    }

    public static TheoryData<Exception, string, string> ResolveErrors => new()
    {
        { new ReleaseNotFoundException("x"), "release_not_found", "otherVersion" },
        { new NoPlayableFileException("no media"), "no_playable_file", "otherVersion" },
        { new HttpRequestException("indexer down"), "nzb_fetch_failed", "retry" },
        { new UsenetConnectionException("down"), "usenet_unreachable", "retry" },
        { new InvalidDataException("bad nzb"), "invalid_release", "otherVersion" },
        { new InvalidOperationException("boom"), "playback_failed", "retry" },
    };

    [Theory]
    [MemberData(nameof(ResolveErrors))]
    public async Task ResolveErrors_Fail_WithStableCodes(Exception error, string code, string suggestion)
    {
        var (viewer, _) = await ViewerAsync("errors");
        var release = Release(Mp4());
        factory.Resolver.Script = (_, _, _) => Task.FromException<ResolveResponse>(error);

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(release, AppleTv))));

        Assert.Equal("failed", State(failed));
        Assert.Equal(code, Error(failed).GetProperty("code").GetString());
        Assert.Contains(suggestion, failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()));
        Assert.DoesNotContain("boom", Error(failed).GetProperty("message").GetString());
    }

    [Fact]
    public async Task BusyResolvePipeline_QueuesThePlayback_UntilASlotFrees()
    {
        var (viewer, _) = await ViewerAsync("queued");
        var release = Release(Mp4());
        var busy = 0;
        var free = new TaskCompletionSource();
        factory.Resolver.Script = (call, observer, _) =>
        {
            if (!free.Task.IsCompleted)
            {
                Interlocked.Increment(ref busy);
                return Task.FromException<ResolveResponse>(new ResourceCapacityException("The concurrent resolve limit has been reached."));
            }
            observer.HopStarted(call.ReleaseId, 0);
            observer.HopFinished(call.ReleaseId, "ready");
            return Task.FromResult(FakePlaybackResolver.Ready(call.ReleaseId));
        };

        var created = await StartAsync(viewer, Play(release, AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "queued");
        free.SetResult();
        var ready = await WaitAsync(viewer, Id(created));

        Assert.Equal("ready", State(ready));
        Assert.True(busy >= 1);
    }

    [Fact]
    public async Task ResolvePipelineBusyForTooLong_Fails_WithCapacityReached()
    {
        var (viewer, _) = await ViewerAsync("capacity");
        var release = Release(Mp4());
        factory.Resolver.Script = (_, _, _) => Task.FromException<ResolveResponse>(new ResourceCapacityException("full"));

        var created = await StartAsync(viewer, Play(release, AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "queued");
        factory.Clock.Advance(ViewerPlaybackFactory.Timings.CapacityWait + TimeSpan.FromSeconds(1));
        var failed = await WaitAsync(viewer, Id(created));

        Assert.Equal("capacity_reached", Error(failed).GetProperty("code").GetString());
        Assert.Equal(["retry"], failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()));
    }

    [Fact]
    public async Task WithoutReleaseId_TheRecommendedVersionPlays()
    {
        var (viewer, _) = await ViewerAsync("recommended");
        var versions = await viewer.GetFromJsonAsync<JsonElement>($"/api/v1/viewer/catalog/works/{Movie}/versions");
        var recommended = versions.GetProperty("versions")[0].GetProperty("releaseId").GetString()!;

        var ready = await ReadyAsync(viewer, Play(null, AppleTv));

        Assert.Equal(recommended, ready.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(1, ready.GetProperty("version").GetProperty("rank").GetInt32());
        Assert.True(ready.GetProperty("version").GetProperty("recommended").GetBoolean());
    }

    [Theory]
    [InlineData(null, null, 0)]
    [InlineData(null, "de-DE,en;q=0.5", 1)]
    [InlineData("fr", "de-DE", 2)]
    [InlineData("eng", "de-DE", 0)]
    public async Task WithoutReleaseId_TheRecommendedVersion_FollowsTheAudioLanguage_ThenTheAppLanguage(string? audioLanguage, string? acceptLanguage, int expected)
    {
        var (viewer, _) = await ViewerAsync("language");
        if (acceptLanguage is not null)
            viewer.DefaultRequestHeaders.TryAddWithoutValidation("Accept-Language", acceptLanguage);

        var ready = await ReadyAsync(viewer, Play(null, AppleTv, audioLanguage is null ? null : new { audioLanguage }, workId: $"tmdb-movie-{CatalogTmdbFake.LanguageMovie}"));

        Assert.Equal(CatalogNewznabFake.LanguageReleases[expected], ready.GetProperty("version").GetProperty("name").GetString());
        Assert.Equal((1, true), (ready.GetProperty("version").GetProperty("rank").GetInt32(), ready.GetProperty("version").GetProperty("recommended").GetBoolean()));
    }

    [Fact]
    public async Task VersionIsRankedFromTheCachedList_WithoutAnIndexerSearch()
    {
        var (viewer, _) = await ViewerAsync("ranked");
        var versions = await viewer.GetFromJsonAsync<JsonElement>($"/api/v1/viewer/catalog/works/{Movie}/versions");
        var second = versions.GetProperty("versions")[1].GetProperty("releaseId").GetString()!;
        var searches = factory.Newznab.Searches;

        var ready = await ReadyAsync(viewer, Play(second, AppleTv));

        Assert.Equal(2, ready.GetProperty("version").GetProperty("rank").GetInt32());
        Assert.Equal(searches, factory.Newznab.Searches);
    }

    [Fact]
    public async Task ReleaseOfAnotherWork_Fails_WithReleaseNotFound()
    {
        var (viewer, _) = await ViewerAsync("otherwork");
        var foreign = Release(Mp4(), workId: "tmdb-movie-504");

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(foreign, AppleTv))));

        Assert.Equal("release_not_found", Error(failed).GetProperty("code").GetString());
        Assert.Equal("otherTitle", Error(failed).GetProperty("params").GetProperty("reason").GetString());
        Assert.Equal(foreign, Error(failed).GetProperty("params").GetProperty("releaseId").GetString());
        Assert.Equal("This version belongs to another title.", Error(failed).GetProperty("message").GetString());
        Assert.DoesNotContain(factory.Resolver.Calls, c => c.ReleaseId == foreign);
    }

    [Fact]
    public async Task UnknownRelease_Fails_WithReleaseNotFound_ReasonUnknown()
    {
        var (viewer, _) = await ViewerAsync("unknownrelease");

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play("rel-never-registered", AppleTv))));

        Assert.Equal("release_not_found", Error(failed).GetProperty("code").GetString());
        Assert.Equal("unknown", Error(failed).GetProperty("params").GetProperty("reason").GetString());
    }

    private async Task<string> ListedAsync(HttpClient viewer, int index = 1)
    {
        var versions = await viewer.GetFromJsonAsync<JsonElement>($"/api/v1/viewer/catalog/works/{Movie}/versions?refresh=true");
        return versions.GetProperty("versions")[index].GetProperty("releaseId").GetString()!;
    }

    private void Forget(string releaseId)
    {
        var store = factory.Services.GetRequiredService<IReleaseStore>();
        store.ForgetEverything();
        Assert.Null(store.Get(releaseId));
    }

    [Fact]
    public async Task AListedVersion_StillPlays_WhenTheStoreForgotIt_WithoutAnIndexerSearch()
    {
        var (viewer, _) = await ViewerAsync("forgotten");
        var listed = await ListedAsync(viewer);
        var searches = factory.Newznab.Searches;
        Forget(listed);

        var ready = await ReadyAsync(viewer, Play(listed, AppleTv));

        Assert.Equal(listed, ready.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(searches, factory.Newznab.Searches);
    }

    [Fact]
    public async Task AVersionFromAnOldList_StillPlays_WhenListAndStoreForgotIt()
    {
        var (viewer, _) = await ViewerAsync("oldlist");
        var listed = await ListedAsync(viewer);
        Forget(listed);
        factory.Clock.Advance(TimeSpan.FromHours(2));
        (viewer, _) = await ViewerAsync("oldlist-later");

        var ready = await ReadyAsync(viewer, Play(listed, AppleTv));

        Assert.Equal(listed, ready.GetProperty("version").GetProperty("releaseId").GetString());
    }

    [Fact]
    public async Task AVersionMissingFromTheCachedList_IsSearchedAgain_BeforeItCountsAsNotFound()
    {
        const string episode = "tmdb-tv-604-s02e01";
        (string, long)[] both = [("Pack.Show.S02E01.1080p.WEB.H264-ONE", 2_000_000_000), ("Pack.Show.S02E01.1080p.WEB.H264-TWO", 2_500_000_000)];
        factory.Newznab.Extra[(CatalogTmdbFake.PackShow, 2)] = both;
        var (viewer, _) = await ViewerAsync("listedagain");
        var listed = (await viewer.GetFromJsonAsync<JsonElement>($"/api/v1/viewer/catalog/works/{episode}/versions")).GetProperty("versions").EnumerateArray()
            .Single(v => v.GetProperty("name").GetString()!.EndsWith("TWO", StringComparison.Ordinal)).GetProperty("releaseId").GetString()!;

        factory.Newznab.Extra[(CatalogTmdbFake.PackShow, 2)] = [both[0]];
        Forget(listed);
        factory.Clock.Advance(TimeSpan.FromHours(2));
        (viewer, _) = await ViewerAsync("listedagain-later");
        var shorter = await viewer.GetFromJsonAsync<JsonElement>($"/api/v1/viewer/catalog/works/{episode}/versions");
        Assert.Equal(1, shorter.GetProperty("versions").GetArrayLength());
        factory.Newznab.Extra[(CatalogTmdbFake.PackShow, 2)] = both;
        factory.Clock.Advance(TimeSpan.FromMinutes(2));

        var ready = await ReadyAsync(viewer, Play(listed, AppleTv, workId: episode));

        Assert.Equal(listed, ready.GetProperty("version").GetProperty("releaseId").GetString());
    }

    [Fact]
    public async Task AMissingVersion_IsNotCalledNotFound_WhileNoIndexerAnswers()
    {
        var (viewer, _) = await ViewerAsync("indexersdown");

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play("rel-lost", AppleTv, workId: "tmdb-movie-505"))));

        Assert.Equal("search_temporarily_unavailable", Error(failed).GetProperty("code").GetString());
    }

    [Fact]
    public async Task TheSameRelease_StartsAgainMinutesLater_AndAfterTheTitleIsSearchedAgain()
    {
        var (viewer, _) = await ViewerAsync("samerelease");
        var release = Release(Mp4());
        var first = await ReadyAsync(viewer, Play(release, AppleTv));
        Assert.Equal(release, first.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(HttpStatusCode.NoContent, (await viewer.PostAsync($"{Base}/{Id(first)}/stop", null)).StatusCode);

        factory.Clock.Advance(TimeSpan.FromMinutes(11));
        using (var refreshed = await viewer.GetAsync($"/api/v1/viewer/catalog/works/{Movie}/versions?refresh=true"))
            Assert.Equal(HttpStatusCode.OK, refreshed.StatusCode);
        var again = await ReadyAsync(viewer, Play(release, AppleTv));

        Assert.Equal(release, again.GetProperty("version").GetProperty("releaseId").GetString());
    }

    [Fact]
    public async Task AgeGate_Answers403_BeforeAnyWork()
    {
        var (kid, _) = await ViewerAsync("kid", new { maxAge = 12, blockUnrated = true });
        var calls = factory.Resolver.Calls.Count;

        var rated = await StartAsync(kid, Play(null, AppleTv, workId: "tmdb-movie-502"), HttpStatusCode.Forbidden);
        var unrated = await StartAsync(kid, Play(null, AppleTv, workId: "tmdb-movie-503"), HttpStatusCode.Forbidden);

        Assert.Equal("age_restricted", Error(rated).GetProperty("code").GetString());
        Assert.Equal("above_age_limit", Error(rated).GetProperty("params").GetProperty("reason").GetString());
        Assert.Equal("R", Error(rated).GetProperty("params").GetProperty("rating").GetString());
        Assert.Equal("unrated_blocked", Error(unrated).GetProperty("params").GetProperty("reason").GetString());
        Assert.Equal(calls, factory.Resolver.Calls.Count);
        await ReadyAsync(kid, Play(Release(Mp4(), workId: "tmdb-movie-504", title: "Kids.Movie.2018.1080p.WEB-DL.AAC2.0.H.264-GRP"), AppleTv, workId: "tmdb-movie-504"));
    }

    [Fact]
    public async Task WithoutTranscoding_FullTranscodesFail_ButRemuxStaysAllowed()
    {
        var (guest, _) = await ViewerAsync("guest", new { allowTranscoding = false });

        var failed = await WaitAsync(guest, Id(await StartAsync(guest, Play(Release(Mpeg2()), Chrome))));
        var remux = await ReadyAsync(guest, Play(Release(Mkv()), AppleTv));

        Assert.Equal("transcoding_not_allowed", Error(failed).GetProperty("code").GetString());
        Assert.Equal(["otherVersion"], failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()));
        var skipped = failed.GetProperty("decision").GetProperty("skipped").EnumerateArray().ToList();
        Assert.Contains(skipped, s => s.GetProperty("method").GetString() == "transcode" && Codes(s.GetProperty("reasons")).Contains("transcoding_not_allowed"));
        Assert.Contains(skipped, s => s.GetProperty("method").GetString() == "remux" && Codes(s.GetProperty("reasons")).Contains("video_codec_not_remuxable"));
        Assert.Equal("remux", remux.GetProperty("method").GetString());
    }

    [Fact]
    public async Task ServerTranscodingDisabled_LeavesDirectPlayOnly()
    {
        var (viewer, _) = await ViewerAsync("disabled");
        factory.Media.Server = FakePlaybackMedia.Available(enabled: false);

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(Release(Mkv()), AppleTv))));
        var vlc = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTvWithVlc));
        var direct = await ReadyAsync(viewer, Play(Release(Mp4()), AppleTv));

        Assert.Equal("transcoding_unavailable", Error(failed).GetProperty("code").GetString());
        Assert.Equal("transcoding_disabled", Error(failed).GetProperty("params").GetProperty("reason").GetString());
        Assert.Equal(("direct", "vlc"), (vlc.GetProperty("method").GetString(), vlc.GetProperty("engine").GetString()));
        Assert.Equal("direct", direct.GetProperty("method").GetString());
    }

    [Fact]
    public async Task UnreadableSource_PlaysDirectWithVlc_OrFailsWithProbeFailed()
    {
        var (viewer, _) = await ViewerAsync("probe");
        var unreadable = Release(null!);
        factory.Media.Sources[unreadable] = null;

        var vlc = await ReadyAsync(viewer, Play(unreadable, AppleTvWithVlc));
        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(unreadable, AppleTv))));

        Assert.Equal(("direct", "vlc"), (vlc.GetProperty("method").GetString(), vlc.GetProperty("engine").GetString()));
        Assert.Contains("probe_failed", Codes(vlc.GetProperty("decision").GetProperty("reasons")));
        Assert.Equal("probe_failed", Error(failed).GetProperty("code").GetString());
    }

    [Fact]
    public async Task StreamLimit_AnotherDeviceGets409NamingTheFirst_UntilItStops()
    {
        var (tv, username) = await ViewerAsync("limit", new { maxConcurrentStreams = 1 }, device: "Living Room TV");
        using var phone = await DeviceAsync(username, "Kitchen Phone");
        var release = Release(Mp4());
        var first = await ReadyAsync(tv, Play(release, AppleTv));

        var conflict = await StartAsync(phone, Play(release, Chrome), HttpStatusCode.Conflict);

        Assert.Equal("too_many_streams", Error(conflict).GetProperty("code").GetString());
        var parameters = Error(conflict).GetProperty("params");
        Assert.Equal("Living Room TV", parameters.GetProperty("device").GetString());
        Assert.Equal("1", parameters.GetProperty("limit").GetString());
        Assert.Equal(Movie, parameters.GetProperty("workId").GetString());
        Assert.Equal("Catalog.Movie.2021.1080p.WEB-DL.DDP5.1.H.264-GRP", parameters.GetProperty("releaseName").GetString());
        Assert.Equal(HttpStatusCode.NoContent, (await tv.PostAsync($"{Base}/{Id(first)}/stop", null)).StatusCode);
        await ReadyAsync(phone, Play(release, Chrome));
    }

    [Fact]
    public async Task StreamLimit_TheSameDeviceReplacesItsOwnPlayback()
    {
        var (tv, _) = await ViewerAsync("replace", new { maxConcurrentStreams = 1 });
        var first = await ReadyAsync(tv, Play(Release(Mkv()), AppleTv));
        var firstHls = factory.Media.Starts.Last().Id;

        var second = await ReadyAsync(tv, Play(Release(Mp4()), AppleTv));

        await GetAsync(tv, Id(first), HttpStatusCode.NotFound);
        Assert.Equal("ready", State(second));
        Assert.Contains(firstHls, factory.Media.Closed);
    }

    [Fact]
    public async Task StreamLimit_CountsOnlyPlaybacksWithARecentHeartbeat()
    {
        var (tv, username) = await ViewerAsync("heartbeat", new { maxConcurrentStreams = 1 });
        using var phone = await DeviceAsync(username, "Phone");
        var release = Release(Mp4());
        var first = await ReadyAsync(tv, Play(release, AppleTv));

        factory.Clock.Advance(TimeSpan.FromSeconds(50));
        var progress = await tv.PostAsJsonAsync("/api/v1/viewer/watch/progress", new { @event = "progress", workId = Movie, positionTicks = 100_000_000L, playbackId = Id(first) });
        Assert.Equal(HttpStatusCode.OK, progress.StatusCode);
        factory.Clock.Advance(TimeSpan.FromSeconds(50));
        await StartAsync(phone, Play(release, Chrome), HttpStatusCode.Conflict);

        factory.Clock.Advance(TimeSpan.FromSeconds(11));
        var second = await ReadyAsync(phone, Play(release, Chrome));
        Assert.Equal("ready", State(second));
        Assert.Equal("ready", State(await GetAsync(tv, Id(first))));
    }

    [Fact]
    public async Task FailedPlaybacks_DoNotHoldTheStreamSlot()
    {
        var (tv, username) = await ViewerAsync("failedslot", new { maxConcurrentStreams = 1, allowTranscoding = false });
        using var phone = await DeviceAsync(username, "Phone");
        var failed = await WaitAsync(tv, Id(await StartAsync(tv, Play(Release(Mpeg2()), Chrome))));
        Assert.Equal("failed", State(failed));

        await ReadyAsync(phone, Play(Release(Mp4()), Chrome));
    }

    [Fact]
    public async Task Playbacks_BelongToOneDevice_OthersGet404()
    {
        var (tv, username) = await ViewerAsync("owner");
        using var phone = await DeviceAsync(username, "Phone");
        var (stranger, _) = await ViewerAsync("stranger");
        var ready = await ReadyAsync(tv, Play(Release(Mp4()), AppleTv));
        var id = Id(ready);

        foreach (var other in new[] { phone, stranger })
        {
            await GetAsync(other, id, HttpStatusCode.NotFound);
            Assert.Equal(HttpStatusCode.NotFound, (await other.PostAsJsonAsync($"{Base}/{id}/switch", new { audioStreamIndex = 1 })).StatusCode);
            var stop = await other.PostAsync($"{Base}/{id}/stop", null);
            Assert.Equal(HttpStatusCode.NotFound, stop.StatusCode);
            Assert.Equal("playback_not_found", await ViewerApi.ErrorCodeAsync(stop));
            var progress = await other.PostAsJsonAsync("/api/v1/viewer/watch/progress", new { @event = "progress", workId = Movie, positionTicks = 10L, playbackId = id });
            Assert.Equal(HttpStatusCode.OK, progress.StatusCode);
            Assert.Equal(JsonValueKind.Null, (await progress.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("lastReleaseId").ValueKind);
        }
        Assert.Equal("ready", State(await GetAsync(tv, id)));
        await GetAsync(tv, "missing-playback", HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Switch_ReplansWithOtherTracks_AndKeepsThePreviousUrlForAGracePeriod()
    {
        var (viewer, _) = await ViewerAsync("switch");
        var release = Release(DualAudio());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv, new { audioLanguage = "de", subtitleMode = "forced" }));
        var firstHls = factory.Media.Starts.Last().Id;
        Assert.True(ready.GetProperty("mediaInfo").GetProperty("audioTracks")[0].GetProperty("selected").GetBoolean());
        Assert.True(ready.GetProperty("mediaInfo").GetProperty("subtitleTracks")[2].GetProperty("selected").GetBoolean());

        var response = await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { positionTicks = 600_000_000L, audioStreamIndex = 2, subtitleStreamIndex = 4 });
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var switched = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(1, switched.GetProperty("revision").GetInt32());
        Assert.NotEqual("ready", State(switched));

        var again = await WaitAsync(viewer, Id(ready));
        Assert.Equal("ready", State(again));
        var started = factory.Media.Starts.Last();
        Assert.NotEqual(firstHls, started.Id);
        Assert.Equal((2, 4, 60d), (started.Limits.AudioStreamIndex, started.Limits.SubtitleStreamIndex, started.StartSeconds));
        Assert.Equal(600_000_000L, again.GetProperty("startPositionTicks").GetInt64());
        var audio = again.GetProperty("mediaInfo").GetProperty("audioTracks");
        Assert.True(audio[1].GetProperty("selected").GetBoolean());
        Assert.Equal("copy", audio[1].GetProperty("deliveredAs").GetString());
        Assert.Equal("copy", audio[0].GetProperty("deliveredAs").GetString());
        Assert.Equal([2, 1], started.Limits.AudioRenditions!);
        Assert.True(again.GetProperty("inSessionAudioSwitch").GetBoolean());
        Assert.Equal([(1, false), (2, true)], again.GetProperty("audioRenditions").EnumerateArray()
            .Select(r => (r.GetProperty("streamIndex").GetInt32(), r.GetProperty("default").GetBoolean())));
        Assert.Equal(["1", "2"], audio.EnumerateArray().Select(a => a.GetProperty("renditionId").GetString()));
        Assert.True(again.GetProperty("mediaInfo").GetProperty("subtitleTracks")[1].GetProperty("selected").GetBoolean());
        Assert.Single(factory.Resolver.Calls, c => c.ReleaseId == release);

        await factory.Playbacks.SweepAsync();
        Assert.DoesNotContain(firstHls, factory.Media.Closed);
        factory.Clock.Advance(TimeSpan.FromSeconds(31));
        await factory.Playbacks.SweepAsync();
        Assert.Contains(firstHls, factory.Media.Closed);
        Assert.DoesNotContain(started.Id, factory.Media.Closed);
    }

    [Fact]
    public async Task Switch_RechecksTheAgeGate_AndTheCurrentTranscodingPermission()
    {
        var (viewer, _, id) = await ViewerWithIdAsync("recheck");
        var rated = await ReadyAsync(viewer, Play(Release(Mkv(), workId: "tmdb-movie-502"), AppleTv, workId: "tmdb-movie-502"));
        var mkv = await ReadyAsync(viewer, Play(Release(Mkv(), workId: "tmdb-movie-504", title: "Kids.Movie.2018.1080p.WEB-DL.DDP5.1.H.264-GRP"), AppleTv, workId: "tmdb-movie-504"));
        var patched = await _admin.PatchAsJsonAsync($"/api/v1/config/viewers/{id}", new { permissions = new { maxAge = 12, allowTranscoding = false } });
        Assert.True(patched.IsSuccessStatusCode, await patched.Content.ReadAsStringAsync());

        var blocked = await viewer.PostAsJsonAsync($"{Base}/{Id(rated)}/switch", new { audioStreamIndex = 1 });
        var lowered = await viewer.PostAsJsonAsync($"{Base}/{Id(mkv)}/switch", new { preferences = new { maxHeight = 720 } });

        Assert.Equal(HttpStatusCode.Forbidden, blocked.StatusCode);
        Assert.Equal("age_restricted", await ViewerApi.ErrorCodeAsync(blocked));
        Assert.Equal(HttpStatusCode.Accepted, lowered.StatusCode);
        var failed = await WaitAsync(viewer, Id(mkv), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal("transcoding_not_allowed", Error(failed).GetProperty("code").GetString());
    }

    [Fact]
    public async Task Switch_ToAnotherVersion_ResolvesAgain()
    {
        var (viewer, _) = await ViewerAsync("switchrelease");
        var first = Release(Mp4());
        var second = Release(Mkv(), title: "Catalog.Movie.2021.1080p.WEB-DL.Opus.5.1.AV1-GRP");
        var ready = await ReadyAsync(viewer, Play(first, AppleTv));

        var response = await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { releaseId = second });
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var again = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");

        Assert.Equal(second, again.GetProperty("version").GetProperty("releaseId").GetString());
        Assert.Equal(FakePlaybackResolver.Token(second), again.GetProperty("streamToken").GetString());
        Assert.Equal([second], again.GetProperty("attempts").EnumerateArray().Select(a => a.GetProperty("releaseId").GetString()));
        Assert.Equal("remux", again.GetProperty("method").GetString());
    }

    [Fact]
    public async Task Switch_StepDown_ContinuesWithTheNextMethod_UntilNoneIsLeft()
    {
        var (viewer, _) = await ViewerAsync("stepdown");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTvWithVlc));
        Assert.Equal("remux", ready.GetProperty("method").GetString());

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var vlc = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal(("direct", "vlc"), (vlc.GetProperty("method").GetString(), vlc.GetProperty("engine").GetString()));

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var transcode = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 2 && State(b) is "ready" or "failed");
        Assert.Equal("transcode", transcode.GetProperty("method").GetString());
        Assert.Contains("step_down", transcode.GetProperty("decision").GetProperty("skipped").EnumerateArray().SelectMany(s => Codes(s.GetProperty("reasons"))));

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var none = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 3 && State(b) is "ready" or "failed");
        Assert.Equal("no_more_methods", Error(none).GetProperty("code").GetString());
    }

    [Fact]
    public async Task Switch_WhilePreparing_SupersedesTheOldRevision()
    {
        var (viewer, _) = await ViewerAsync("supersede");
        var release = Release(Mkv());
        factory.Media.StartGate = new TaskCompletionSource();
        var created = await StartAsync(viewer, Play(release, AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "starting");

        var response = await viewer.PostAsJsonAsync($"{Base}/{Id(created)}/switch", new { preferences = new { maxHeight = 720 } });
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        factory.Media.StartGate.SetResult();
        var ready = await WaitAsync(viewer, Id(created), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");

        Assert.Equal("transcode", ready.GetProperty("method").GetString());
        Assert.Equal(720, ready.GetProperty("mediaInfo").GetProperty("video").GetProperty("deliveredHeight").GetInt32());
        await WaitUntilAsync(() => factory.Media.CancelledStarts.Contains(FakePlaybackResolver.Token(release)));
        Assert.DoesNotContain(factory.Media.Starts, s => s.StreamToken == FakePlaybackResolver.Token(release) && s.Mode == ModePreference.Remux);
    }

    [Fact]
    public async Task Switch_WhoseStartNeverReturns_FailsWithStartTimeout_WithinTheBudget()
    {
        var (viewer, _) = await ViewerAsync("stuckswitch");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        factory.Media.StartGate = new TaskCompletionSource();
        var clock = System.Diagnostics.Stopwatch.StartNew();

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { preferences = new { maxHeight = 720 } });
        var failed = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");

        Assert.Equal("failed", State(failed));
        Assert.Equal("start_timeout", failed.GetProperty("error").GetProperty("code").GetString());
        Assert.InRange(clock.Elapsed.TotalSeconds, 4.5, 15);
        Assert.Equal(new[] { "retry", "lowerQuality" }, failed.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()).Take(2));
        Assert.Contains(failed.GetProperty("decision").GetProperty("skipped").EnumerateArray(),
            s => s.GetProperty("reasons").EnumerateArray().Any(r => r.GetProperty("code").GetString() == "start_timeout"));
    }

    [Fact]
    public async Task RapidSwitches_OnlyTheLastRevisionPlays_AndEveryLateSessionIsClosed()
    {
        var (viewer, _) = await ViewerAsync("rapid");
        var release = Release(DualAudio());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        factory.Media.StartGate = new TaskCompletionSource();

        var switches = await Task.WhenAll(
            viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 2 }),
            viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 1, subtitleStreamIndex = 4 }),
            viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { subtitleStreamIndex = -1 }));
        Assert.All(switches, r => Assert.Equal(HttpStatusCode.Accepted, r.StatusCode));
        factory.Media.StartGate.SetResult();
        var last = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 3 && State(b) is "ready" or "failed");
        Assert.Equal("ready", State(last));

        Assert.Equal(HttpStatusCode.NoContent, (await viewer.PostAsync($"{Base}/{Id(ready)}/stop", null)).StatusCode);
        var started = factory.Media.Starts.Where(s => s.StreamToken == FakePlaybackResolver.Token(release)).Select(s => s.Id).ToList();
        await WaitUntilAsync(() => started.All(factory.Media.Closed.Contains));
    }

    [Fact]
    public async Task Switch_AfterTheStreamExpired_ResolvesAgain()
    {
        var (viewer, _) = await ViewerAsync("expired");
        var release = Release(Mp4());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        factory.Media.DeadStreams.Add(FakePlaybackResolver.Token(release));
        factory.Resolver.Script = (call, observer, _) =>
        {
            factory.Media.DeadStreams.Clear();
            return Task.FromResult(FakePlaybackResolver.Ready(call.ReleaseId));
        };

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 1 });
        var again = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");

        Assert.Equal("ready", State(again));
        Assert.Equal(2, factory.Resolver.Calls.Count(c => c.ReleaseId == release));
    }

    [Fact]
    public async Task Stop_EndsTheSessions_AndForgetsThePlayback()
    {
        var (viewer, _) = await ViewerAsync("stop");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;

        var stop = await viewer.PostAsync($"{Base}/{Id(ready)}/stop", null);

        Assert.Equal(HttpStatusCode.NoContent, stop.StatusCode);
        Assert.Contains(hls, factory.Media.Closed);
        await GetAsync(viewer, Id(ready), HttpStatusCode.NotFound);
        Assert.Equal(HttpStatusCode.NotFound, (await viewer.PostAsync($"{Base}/{Id(ready)}/stop", null)).StatusCode);
    }

    [Fact]
    public async Task Stop_WhileStarting_CancelsTheStart_SoNoSessionIsCreated()
    {
        var (viewer, _) = await ViewerAsync("stopcancel");
        var release = Release(Mkv());
        factory.Media.StartGate = new TaskCompletionSource();
        var created = await StartAsync(viewer, Play(release, AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "starting");

        Assert.Equal(HttpStatusCode.NoContent, (await viewer.PostAsync($"{Base}/{Id(created)}/stop", null)).StatusCode);

        await WaitUntilAsync(() => factory.Media.CancelledStarts.Contains(FakePlaybackResolver.Token(release)));
        Assert.DoesNotContain(factory.Media.Starts, s => s.StreamToken == FakePlaybackResolver.Token(release));
    }

    [Fact]
    public async Task Stop_WhileStarting_ClosesTheSessionThatStartsLate()
    {
        var (viewer, _) = await ViewerAsync("stoplate");
        var release = Release(Mkv());
        factory.Media.StartIgnoresCancellation = true;
        factory.Media.StartGate = new TaskCompletionSource();
        var created = await StartAsync(viewer, Play(release, AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "starting");

        Assert.Equal(HttpStatusCode.NoContent, (await viewer.PostAsync($"{Base}/{Id(created)}/stop", null)).StatusCode);
        factory.Media.StartGate.SetResult();

        await WaitUntilAsync(() => factory.Media.Starts.Any(s => s.StreamToken == FakePlaybackResolver.Token(release)));
        var late = factory.Media.Starts.Single(s => s.StreamToken == FakePlaybackResolver.Token(release));
        await WaitUntilAsync(() => factory.Media.Closed.Contains(late.Id));
    }

    [Fact]
    public async Task IdlePlaybacks_Expire_AndPollsKeepThemAlive()
    {
        var (viewer, _) = await ViewerAsync("idle");
        var kept = await ReadyAsync(viewer, Play(Release(Mp4()), AppleTv));
        var idle = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;

        factory.Clock.Advance(TimeSpan.FromSeconds(400));
        await GetAsync(viewer, Id(kept));
        factory.Clock.Advance(TimeSpan.FromSeconds(201));
        await factory.Playbacks.SweepAsync();

        await GetAsync(viewer, Id(idle), HttpStatusCode.NotFound);
        Assert.Contains(hls, factory.Media.Closed);
        Assert.Equal("ready", State(await GetAsync(viewer, Id(kept))));
    }

    [Fact]
    public async Task WatchProgress_OfADownloadedFile_HoldsNoStreamCapability()
    {
        var (viewer, _) = await ViewerAsync("local-progress");
        var release = Release(Mkv());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        var heldBefore = factory.Media.Held.Count;

        // A download plays its file: its reports carry a local id the server never issued.
        var progress = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "progress", workId = Movie, positionTicks = 1_200_000_000L, durationTicks = 6_000_000_000L, playbackId = "local-d1-mh0x" });
        Assert.Equal(HttpStatusCode.OK, progress.StatusCode);
        Assert.Equal(heldBefore, factory.Media.Held.Count);

        await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "stop", workId = Movie, positionTicks = 1_200_000_000L, playbackId = Id(ready) });
    }

    [Fact]
    public async Task WatchProgress_WithAPlaybackId_FillsReleaseAndToken_KeepsItAlive_AndStopEndsIt()
    {
        var (viewer, _) = await ViewerAsync("progress");
        var release = Release(Mkv());
        var ready = await ReadyAsync(viewer, Play(release, AppleTv));
        var hls = factory.Media.Starts.Last().Id;

        var progress = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "progress", workId = Movie, positionTicks = 1_200_000_000L, durationTicks = 6_000_000_000L, playbackId = Id(ready) });
        Assert.Equal(HttpStatusCode.OK, progress.StatusCode);
        Assert.Equal(release, (await progress.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("lastReleaseId").GetString());
        Assert.Contains(hls, factory.Media.Touched);
        // The capability the playback streams outlives its hard TTL while the viewer keeps reporting (2026-11-06).
        Assert.Contains(FakePlaybackResolver.Token(release), factory.Media.Held);
        var events = await _admin.GetFromJsonAsync<JsonElement>("/api/v1/events?limit=50");
        var forwarded = events.EnumerateArray().First(e => e.GetProperty("playbackSessionId").GetString() == Id(ready));
        Assert.Equal("streamarr-viewer", forwarded.GetProperty("source").GetString());
        Assert.Equal(FakePlaybackResolver.Token(release), forwarded.GetProperty("sessionToken").GetString());
        Assert.Equal(release, forwarded.GetProperty("releaseId").GetString());

        var otherWork = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress", new { @event = "progress", workId = "tmdb-movie-504", positionTicks = 5L, playbackId = Id(ready) });
        Assert.Equal(JsonValueKind.Null, (await otherWork.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("lastReleaseId").ValueKind);

        var stop = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "stop", workId = Movie, positionTicks = 1_300_000_000L, durationTicks = 6_000_000_000L, playbackId = Id(ready) });
        Assert.Equal(HttpStatusCode.OK, stop.StatusCode);
        await GetAsync(viewer, Id(ready), HttpStatusCode.NotFound);
        Assert.Contains(hls, factory.Media.Closed);
    }

    [Fact]
    public async Task WatchProgress_SaysWhetherTheServerPlaybackIsStillAlive()
    {
        var (viewer, _) = await ViewerAsync("alive");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        async Task<JsonElement> ReportAsync(string? playbackId, long position)
        {
            var response = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
                new { @event = "progress", workId = Movie, positionTicks = position, durationTicks = 6_000_000_000L, playbackId });
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        Assert.True((await ReportAsync(Id(ready), 100_000_000L)).GetProperty("playbackAlive").GetBoolean());
        Assert.Equal(JsonValueKind.Null, (await ReportAsync(null, 110_000_000L)).GetProperty("playbackAlive").ValueKind);
        Assert.False((await ReportAsync("pb-unknown", 120_000_000L)).GetProperty("playbackAlive").GetBoolean());

        factory.Clock.Advance(TimeSpan.FromSeconds(601));
        await factory.Playbacks.SweepAsync();
        var dead = await ReportAsync(Id(ready), 1_300_000_000L);

        Assert.False(dead.GetProperty("playbackAlive").GetBoolean());
        Assert.Equal(1_300_000_000L, dead.GetProperty("positionTicks").GetInt64());
        var other = await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress", new { @event = "progress", workId = "tmdb-movie-504", positionTicks = 5L, playbackId = Id(ready) });
        Assert.False((await other.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("playbackAlive").GetBoolean());
    }

    [Fact]
    public async Task WatchProgress_NamesTheDeliveryIssuesOfThePlayback_OnceEach()
    {
        var (viewer, _) = await ViewerAsync("issues");
        var (other, _) = await ViewerAsync("issues-other");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;
        var theirs = await ReadyAsync(other, Play(Release(Mkv()), AppleTv));
        var theirHls = factory.Media.Starts.Last().Id;
        var issues = factory.Services.GetRequiredService<HlsDeliveryIssues>();
        async Task<JsonElement> ReportAsync(HttpClient client, string? playbackId)
        {
            var response = await client.PostAsJsonAsync("/api/v1/viewer/watch/progress",
                new { @event = "progress", workId = Movie, positionTicks = 100_000_000L, durationTicks = 6_000_000_000L, playbackId });
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }
        static string[] Named(JsonElement answer) => answer.GetProperty("deliveryIssues").EnumerateArray()
            .Select(i => $"{i.GetProperty("kind").GetString()}:{(i.TryGetProperty("renditionId", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : "")}:"
                + $"{(i.TryGetProperty("subtitleStreamIndex", out var x) && x.ValueKind == JsonValueKind.Number ? x.GetInt32() : -1)}:{i.GetProperty("code").GetString()}:{i.GetProperty("status").GetInt32()}")
            .ToArray();

        Assert.Empty(Named(await ReportAsync(viewer, Id(ready))));
        issues.Report($"/api/v1/transcode/{hls}/audio/2/3.m4s", 500, "rendition_split_failed");
        issues.Report($"/api/v1/transcode/{hls}/audio/2/4.m4s", 500, "rendition_split_failed");
        factory.Clock.Advance(TimeSpan.FromSeconds(1));
        issues.Report($"/api/v1/transcode/{hls}/subtitles/4/main.m3u8", 404, "unknown_subtitle_stream");
        issues.Report($"/api/v1/transcode/{hls}/7.m4s", 504, "segment_timeout");
        issues.Report($"/api/v1/transcode/{hls}/7.m4s", 200, "ok");
        issues.Report($"/api/v1/transcode/{theirHls}/9.m4s", 503, "segment_unavailable");

        var first = await ReportAsync(viewer, Id(ready));
        Assert.Equal(["audioRendition:2:-1:rendition_split_failed:500", "subtitleRendition::4:unknown_subtitle_stream:404", "segment::-1:segment_timeout:504"], Named(first));
        Assert.Empty(Named(await ReportAsync(viewer, Id(ready))));
        Assert.Equal(3, (await GetAsync(viewer, Id(ready))).GetProperty("deliveryIssues").GetArrayLength());

        // Another viewer's playback only sees its own; without a playbackId there is no list.
        Assert.Equal(["segment::-1:segment_unavailable:503"], Named(await ReportAsync(other, Id(theirs))));
        Assert.Equal(JsonValueKind.Null, (await ReportAsync(viewer, null)).GetProperty("deliveryIssues").ValueKind);
        Assert.Equal(JsonValueKind.Null, (await ReportAsync(other, Id(ready))).GetProperty("deliveryIssues").ValueKind);

        // Older than 30 s: not told again; older than 60 s: gone from the status too.
        factory.Clock.Advance(TimeSpan.FromSeconds(31));
        issues.Report($"/api/v1/transcode/{hls}/8.m4s", 504, "segment_timeout");
        Assert.Equal(["segment::-1:segment_timeout:504"], Named(await GetAsync(viewer, Id(ready))));
        factory.Clock.Advance(TimeSpan.FromSeconds(61));
        Assert.Empty(Named(await GetAsync(viewer, Id(ready))));
    }

    [Fact]
    public async Task DeliveryIssues_StayBounded_AndASwitchStartsAFreshList()
    {
        var (viewer, _) = await ViewerAsync("issuesbound");
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;
        var issues = factory.Services.GetRequiredService<HlsDeliveryIssues>();
        for (var i = 0; i < 100; i++)
            issues.Report($"/api/v1/transcode/{hls}/audio/{i}/0.m4s", 500, "rendition_split_failed");
        for (var i = 0; i < 1_000; i++)
            issues.Report($"/api/v1/transcode/{hls}/0.m4s", 503, "segment_unavailable");

        var listed = (await GetAsync(viewer, Id(ready))).GetProperty("deliveryIssues").EnumerateArray().ToList();
        Assert.Equal(ViewerPlaybackService.MaxDeliveryIssues, listed.Count);
        Assert.Equal("segment_unavailable", listed[^1].GetProperty("code").GetString());
        Assert.Single(listed, i => i.GetProperty("code").GetString() == "segment_unavailable");

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { preferences = new { maxHeight = 720 } });
        var switched = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal(0, switched.GetProperty("deliveryIssues").GetArrayLength());
        issues.Report($"/api/v1/transcode/{hls}/1.m4s", 503, "segment_unavailable");
        Assert.Equal(0, (await GetAsync(viewer, Id(ready))).GetProperty("deliveryIssues").GetArrayLength());
    }

    [Fact]
    public async Task DeliveryIssues_FindThePlaybackBySession_UnknownSessionsTouchNone_AndTheIndexFollowsSwitchAndStop()
    {
        var (viewer, _) = await ViewerAsync("issuesindex");
        var before = factory.Playbacks.IndexedHlsSessions;
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;
        var issues = factory.Services.GetRequiredService<HlsDeliveryIssues>();
        Assert.Equal(before + 1, factory.Playbacks.IndexedHlsSessions);

        for (var i = 0; i < 1_000; i++)
            issues.Report($"/api/v1/transcode/unknown-{i}/0.m4s", 404, "unknown_transcode");
        Assert.Equal(before + 1, factory.Playbacks.IndexedHlsSessions);
        Assert.Equal(0, (await GetAsync(viewer, Id(ready))).GetProperty("deliveryIssues").GetArrayLength());
        issues.Report($"/api/v1/transcode/{hls}/0.m4s", 503, "segment_unavailable");
        Assert.Equal(1, (await GetAsync(viewer, Id(ready))).GetProperty("deliveryIssues").GetArrayLength());

        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { preferences = new { maxHeight = 720 } });
        await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready");
        Assert.Equal(before + 1, factory.Playbacks.IndexedHlsSessions);
        Assert.Equal(HttpStatusCode.NoContent, (await viewer.PostAsync($"{Base}/{Id(ready)}/stop", null)).StatusCode);
        Assert.Equal(before, factory.Playbacks.IndexedHlsSessions);
    }

    [Fact]
    public async Task Switch_AudioFallback_ConvertsTheSelectedTrackToAacStereo_UntilTurnedOff()
    {
        var (viewer, _) = await ViewerAsync("audiofallback");
        var direct = await ReadyAsync(viewer, Play(Release(Mp4()), AppleTv));
        Assert.Equal("direct", direct.GetProperty("method").GetString());
        Assert.False(direct.GetProperty("audioFallback").GetBoolean());

        var response = await viewer.PostAsJsonAsync($"{Base}/{Id(direct)}/switch", new { positionTicks = 300_000_000L, audioFallback = true });
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var remux = await WaitAsync(viewer, Id(direct), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal("remux", remux.GetProperty("method").GetString());
        Assert.True(remux.GetProperty("audioFallback").GetBoolean());
        var track = remux.GetProperty("mediaInfo").GetProperty("audioTracks")[0];
        Assert.Equal(("converted", "aac", 2), (track.GetProperty("deliveredAs").GetString(), track.GetProperty("deliveredCodec").GetString(), track.GetProperty("deliveredChannels").GetInt32()));
        Assert.Contains("audio_fallback", Codes(remux.GetProperty("decision").GetProperty("reasons")));
        Assert.Contains("audio_fallback", remux.GetProperty("decision").GetProperty("skipped").EnumerateArray().SelectMany(s => Codes(s.GetProperty("reasons"))));
        Assert.True(factory.Media.Starts.Last().Client.AudioFallback);

        var dual = await ReadyAsync(viewer, Play(Release(DualAudio()), AppleTv, audio: 2));
        Assert.True(dual.GetProperty("inSessionAudioSwitch").GetBoolean());
        await viewer.PostAsJsonAsync($"{Base}/{Id(dual)}/switch", new { audioFallback = true });
        var converted = await WaitAsync(viewer, Id(dual), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal("remux", converted.GetProperty("method").GetString());
        Assert.False(converted.GetProperty("inSessionAudioSwitch").GetBoolean());
        Assert.Null(factory.Media.Starts.Last().Limits.AudioRenditions);
        var audio = converted.GetProperty("mediaInfo").GetProperty("audioTracks");
        Assert.Equal(("none", "converted"), (audio[0].GetProperty("deliveredAs").GetString(), audio[1].GetProperty("deliveredAs").GetString()));

        await viewer.PostAsJsonAsync($"{Base}/{Id(dual)}/switch", new { audioStreamIndex = 1 });
        var sticky = await WaitAsync(viewer, Id(dual), b => b.GetProperty("revision").GetInt32() == 2 && State(b) is "ready" or "failed");
        Assert.True(sticky.GetProperty("audioFallback").GetBoolean());
        Assert.Equal("converted", sticky.GetProperty("mediaInfo").GetProperty("audioTracks")[0].GetProperty("deliveredAs").GetString());

        await viewer.PostAsJsonAsync($"{Base}/{Id(dual)}/switch", new { audioFallback = false });
        var off = await WaitAsync(viewer, Id(dual), b => b.GetProperty("revision").GetInt32() == 3 && State(b) is "ready" or "failed");
        Assert.False(off.GetProperty("audioFallback").GetBoolean());
        Assert.Equal("copy", off.GetProperty("mediaInfo").GetProperty("audioTracks")[0].GetProperty("deliveredAs").GetString());
    }

    [Fact]
    public async Task ResumePosition_ComesFromTheWatchState()
    {
        var (viewer, _) = await ViewerAsync("resume");
        await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "progress", workId = Movie, positionTicks = 36_000_000_000L, durationTicks = 72_000_000_000L });

        var created = await StartAsync(viewer, Play(Release(Mp4()), AppleTv));

        Assert.Equal(36_000_000_000L, created.GetProperty("resumePositionTicks").GetInt64());
        Assert.Equal(0, created.GetProperty("startPositionTicks").GetInt64());
    }

    [Fact]
    public async Task ResumePosition_OfARewatchedPlayedWork_IsOffered()
    {
        var (viewer, _) = await ViewerAsync("rewatch");
        await viewer.PostAsJsonAsync("/api/v1/viewer/watch/played", new { workIds = new[] { Movie } });
        await viewer.PostAsJsonAsync("/api/v1/viewer/watch/progress",
            new { @event = "progress", workId = Movie, positionTicks = 36_000_000_000L, durationTicks = 72_000_000_000L, playbackId = "second-run" });

        var created = await StartAsync(viewer, Play(Release(Mp4()), AppleTv));

        Assert.Equal(36_000_000_000L, created.GetProperty("resumePositionTicks").GetInt64());
    }

    public static TheoryData<string, string> InvalidRequests => new()
    {
        { """{"device":{"platform":"tvos","engines":[{"engine":"native"}]}}""", "invalid_work_id" },
        { """{"workId":"tmdb-tv-600","device":{"platform":"tvos","engines":[{"engine":"native"}]}}""", "invalid_work_id" },
        { """{"workId":"tmdb-movie-501"}""", "invalid_device_profile" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"toaster","engines":[{"engine":"native"}]}}""", "invalid_device_profile" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[]}}""", "invalid_device_profile" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"quicktime"}]}}""", "invalid_device_profile" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native","videoCodecs":[{"codec":"h 264"}]}]}}""", "invalid_device_profile" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"preferences":{"engine":"mpv"}}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"preferences":{"subtitleMode":"sometimes"}}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"preferences":{"maxHeight":10}}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"preferences":{"audioLanguage":"klingon-empire"}}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"startPositionTicks":-1}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"subtitleStreamIndex":-2}""", "invalid_playback_request" },
        { """{"workId":"tmdb-movie-501","device":{"platform":"tvos","engines":[{"engine":"native"}]},"startPositionTicks":"soon"}""", "invalid_request" },
    };

    [Theory]
    [MemberData(nameof(InvalidRequests))]
    public async Task InvalidRequests_Answer400_WithTheErrorEnvelope(string json, string code)
    {
        var (viewer, _) = await ViewerAsync("invalid");

        var response = await viewer.PostAsync(Base, new StringContent(json, System.Text.Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(code, await ViewerApi.ErrorCodeAsync(response));
    }

    [Fact]
    public async Task UnknownTrackIndexes_Fail_WithStableCodes()
    {
        var (viewer, _) = await ViewerAsync("tracks");

        var audio = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(Release(Mp4()), AppleTv, audio: 9))));
        var subtitle = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(Release(Mp4()), AppleTv, subtitle: 9))));

        Assert.Equal("unknown_audio_stream", Error(audio).GetProperty("code").GetString());
        Assert.Equal("unknown_subtitle_stream", Error(subtitle).GetProperty("code").GetString());
    }

    [Fact]
    public async Task Get_WithWaitMs_LongPollsUntilThePlaybackChanges()
    {
        var (viewer, _) = await ViewerAsync("longpoll");
        factory.Media.ProbeGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var created = await StartAsync(viewer, Play(Release(Mp4()), AppleTv));
        await WaitAsync(viewer, Id(created), b => State(b) == "planning");

        var poll = viewer.GetAsync($"{Base}/{Id(created)}?waitMs=10000");
        await Task.Delay(300);
        Assert.False(poll.IsCompleted, "the long-poll answered before anything changed");
        var released = DateTime.UtcNow;
        factory.Media.ProbeGate.SetResult();
        var response = await poll;
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(DateTime.UtcNow - released < TimeSpan.FromSeconds(5));

        var ready = await WaitAsync(viewer, Id(created));
        var started = DateTime.UtcNow;
        var final = await viewer.GetFromJsonAsync<JsonElement>($"{Base}/{Id(created)}?waitMs=10000");
        Assert.Equal("ready", State(final));
        Assert.True(DateTime.UtcNow - started < TimeSpan.FromSeconds(5));
        Assert.Equal("ready", State(ready));

        var invalid = await viewer.GetAsync($"{Base}/{Id(created)}?waitMs=60000");
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }

    [Fact]
    public async Task Switch_ToATrackTheVersionLacks_Answers400_AndKeepsPlaying()
    {
        var (viewer, _) = await ViewerAsync("badtrack");
        var ready = await ReadyAsync(viewer, Play(Release(DualAudio()), AppleTv));

        var subtitle = await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { subtitleStreamIndex = 99 });
        var audio = await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 42 });

        Assert.Equal(HttpStatusCode.BadRequest, subtitle.StatusCode);
        Assert.Equal("unknown_subtitle_stream", await ViewerApi.ErrorCodeAsync(subtitle));
        Assert.Equal(HttpStatusCode.BadRequest, audio.StatusCode);
        Assert.Equal("unknown_audio_stream", await ViewerApi.ErrorCodeAsync(audio));
        var still = await GetAsync(viewer, Id(ready));
        Assert.Equal(("ready", 0), (State(still), still.GetProperty("revision").GetInt32()));

        var valid = await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 2 });
        Assert.Equal(HttpStatusCode.Accepted, valid.StatusCode);
        var again = await WaitAsync(viewer, Id(ready));
        Assert.Equal("ready", State(again));
        Assert.Equal((2, (int?)null), (factory.Media.Starts.Last().Limits.AudioStreamIndex, factory.Media.Starts.Last().Limits.SubtitleStreamIndex));
    }

    [Fact]
    public async Task AfterAFailedSwitch_TheStillPlayingRendition_CountsAsActive_AndStepDownLeavesItsMethod()
    {
        var (tv, username) = await ViewerAsync("failedswitch", new { maxConcurrentStreams = 1 });
        using var phone = await DeviceAsync(username, "Phone");
        var ready = await ReadyAsync(tv, Play(Release(DualAudio()), AppleTv));
        Assert.Equal("remux", ready.GetProperty("method").GetString());
        var playing = factory.Media.Starts.Last().Id;
        factory.Media.FailModes[ModePreference.Remux] = "remux_capacity";
        factory.Media.FailModes[ModePreference.Transcode] = "transcode_capacity";
        try
        {
            await tv.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { audioStreamIndex = 2 });
            Assert.Equal("failed", State(await WaitAsync(tv, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed")));
        }
        finally
        {
            factory.Media.FailModes.Clear();
        }

        factory.Clock.Advance(TimeSpan.FromSeconds(100));
        factory.Media.Accessed[playing] = factory.Clock.GetUtcNow();
        await StartAsync(phone, Play(Release(Mp4()), Chrome), HttpStatusCode.Conflict);
        factory.Media.Touched.Clear();
        await tv.PostAsJsonAsync("/api/v1/viewer/watch/progress", new { @event = "progress", workId = Movie, positionTicks = 10L, playbackId = Id(ready) });
        Assert.Contains(playing, factory.Media.Touched);

        await tv.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var stepped = await WaitAsync(tv, Id(ready), b => b.GetProperty("revision").GetInt32() == 2 && State(b) is "ready" or "failed");
        Assert.Equal("transcode", stepped.GetProperty("method").GetString());
        Assert.Contains("step_down", stepped.GetProperty("decision").GetProperty("skipped").EnumerateArray().SelectMany(s => Codes(s.GetProperty("reasons"))));
    }

    [Fact]
    public async Task StartFailure_OffersUseVlc_OnlyWhileVlcHasNotFailed()
    {
        var (viewer, _) = await ViewerAsync("usevlc");
        factory.Media.FailModes[ModePreference.Remux] = "remux_capacity";
        factory.Media.FailModes[ModePreference.Transcode] = "transcode_capacity";
        string[] Suggestions(JsonElement b) => b.GetProperty("suggestedActions").EnumerateArray().Select(a => a.GetString()!).ToArray();

        var nativeOnly = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(Release(Mkv()), AppleTvWithVlc, new { engine = "native", forceEngine = true }))));
        Assert.Equal("failed", State(nativeOnly));
        Assert.DoesNotContain(nativeOnly.GetProperty("decision").GetProperty("skipped").EnumerateArray(), s => s.GetProperty("engine").GetString() == "vlc");
        Assert.Contains("useVlc", Suggestions(nativeOnly));

        factory.Media.FailModes.Clear();
        var ready = await ReadyAsync(viewer, Play(Release(Mkv()), AppleTvWithVlc));
        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var vlc = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 1 && State(b) is "ready" or "failed");
        Assert.Equal("vlc", vlc.GetProperty("engine").GetString());
        factory.Media.FailModes[ModePreference.Transcode] = "transcode_capacity";
        await viewer.PostAsJsonAsync($"{Base}/{Id(ready)}/switch", new { stepDown = true });
        var afterVlc = await WaitAsync(viewer, Id(ready), b => b.GetProperty("revision").GetInt32() == 2 && State(b) is "ready" or "failed");

        Assert.Equal("failed", State(afterVlc));
        Assert.DoesNotContain("useVlc", Suggestions(afterVlc));
        Assert.Contains("retry", Suggestions(afterVlc));
    }

    [Theory]
    [InlineData("too_many_sessions", true, "transcode_capacity", "too_many_sessions")]
    [InlineData("insufficient_disk", true, "transcode_capacity", "insufficient_disk")]
    [InlineData("init_unavailable", true, "transcode_failed", "init_unavailable")]
    [InlineData("ffmpeg_unavailable", true, "transcoding_unavailable", "ffmpeg_unavailable")]
    [InlineData("remux_not_possible", true, "playback_failed", "remux_not_possible")]
    [InlineData("segment_timeout", true, "segment_timeout", null)]
    [InlineData("too_many_sessions", false, "remux_capacity", "too_many_sessions")]
    public async Task HlsStartErrors_UseTheDocumentedFailureCodes(string startError, bool transcode, string code, string? reason)
    {
        var (viewer, _) = await ViewerAsync("starterr", new { allowTranscoding = transcode });
        factory.Media.FailModes[transcode ? ModePreference.Transcode : ModePreference.Remux] = startError;
        var release = transcode ? Release(Mpeg2()) : Release(Mkv());

        var failed = await WaitAsync(viewer, Id(await StartAsync(viewer, Play(release, transcode ? Chrome : AppleTv))));

        Assert.Equal("failed", State(failed));
        Assert.Equal(code, Error(failed).GetProperty("code").GetString());
        if (reason is null)
            Assert.False(Error(failed).TryGetProperty("params", out var parameters) && parameters.ValueKind != JsonValueKind.Null);
        else
            Assert.Equal(reason, Error(failed).GetProperty("params").GetProperty("reason").GetString());
        Assert.Contains(failed.GetProperty("decision").GetProperty("skipped").EnumerateArray(),
            s => Codes(s.GetProperty("reasons")).Contains(startError));
    }

    [Fact]
    public async Task HlsFetches_KeepThePlaybackActive_ForTheStreamLimitAndIdleExpiry()
    {
        var (tv, username) = await ViewerAsync("hlsactive", new { maxConcurrentStreams = 1 });
        using var phone = await DeviceAsync(username, "Phone");
        var playing = await ReadyAsync(tv, Play(Release(Mkv()), AppleTv));
        var hls = factory.Media.Starts.Last().Id;

        factory.Clock.Advance(TimeSpan.FromSeconds(100));
        factory.Media.Accessed[hls] = factory.Clock.GetUtcNow();
        await StartAsync(phone, Play(Release(Mp4()), Chrome), HttpStatusCode.Conflict);

        factory.Clock.Advance(TimeSpan.FromSeconds(590));
        factory.Media.Accessed[hls] = factory.Clock.GetUtcNow();
        factory.Clock.Advance(TimeSpan.FromSeconds(20));
        await factory.Playbacks.SweepAsync();
        Assert.DoesNotContain(hls, factory.Media.Closed);

        factory.Clock.Advance(TimeSpan.FromSeconds(61));
        var second = await ReadyAsync(phone, Play(Release(Mp4()), Chrome));
        Assert.Equal("ready", State(second));
        Assert.Equal("ready", State(await GetAsync(tv, Id(playing))));
    }

    [Fact]
    public async Task OnlyViewerSessions_WhileTheModuleIsOn_MayUseIt()
    {
        var body = Play(null, AppleTv);
        using var anonymous = factory.CreateClient();
        using var machine = factory.Bearer(ViewerPlaybackFactory.ApiKey);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsJsonAsync(Base, body)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _admin.PostAsJsonAsync(Base, body)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await machine.GetAsync($"{Base}/abc")).StatusCode);

        var (mustChange, _) = await ViewerAsync("mustchange");
        var username = $"pending-{Guid.NewGuid():N}"[..24];
        await ViewerApi.CreateAsync(_admin, new { username, password = Password, mustChangePassword = true });
        using var pending = await DeviceAsync(username, "Pending TV");
        var blocked = await pending.PostAsJsonAsync(Base, body);
        Assert.Equal(HttpStatusCode.Forbidden, blocked.StatusCode);
        Assert.Equal("password_change_required", await ViewerApi.ErrorCodeAsync(blocked));

        await ViewerApi.ConfigureAsync(_admin, new { enabled = false });
        try
        {
            var off = await mustChange.GetAsync($"{Base}/abc");
            Assert.Equal(HttpStatusCode.NotFound, off.StatusCode);
            Assert.Equal("module_disabled", await ViewerApi.ErrorCodeAsync(off));
        }
        finally
        {
            await ViewerApi.ConfigureAsync(_admin, new { enabled = true });
        }
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "condition not met in time");
            await Task.Delay(10);
        }
    }
}
