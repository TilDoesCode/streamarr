using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Streamarr.Server.Transcoding;
using Streamarr.Server.Viewers.Playback;
using Streamarr.Tools.HlsSim;
using Xunit.Abstractions;

namespace Streamarr.Server.Tests.Transcoding;

/// <summary>Real server + mock Usenet + real ffmpeg: stream copies validated with the hlssim player and ffprobe.</summary>
[Collection("remux-server")]
public sealed class RemuxIntegrationTests(RemuxServerFixture fixture, ITestOutputHelper output) : IAsyncLifetime
{
    private static readonly object Defaults = new
    {
        enabled = true,
        acceleration = "none",
        segmentLengthSeconds = 4,
        throttleEnabled = true,
        throttleBufferSeconds = 120,
        maxConcurrentTranscodes = 2,
        maxConcurrentRemuxes = 8,
        jobIdleTimeoutSeconds = 60,
        encoderPreset = "veryfast",
        threads = 0,
    };

    private static readonly object HdrClient = new
    {
        videoCodecs = new[] { "h264", "hevc" },
        audioCodecs = new[] { "aac", "ac3", "eac3" },
        containers = new[] { "mp4" },
        maxAudioChannels = 6,
        supports10Bit = true,
        hdrFormats = new[] { "hdr10", "hlg" },
    };

    private HttpClient _admin = null!;
    private HttpClient _machine = null!;

    public async Task InitializeAsync()
    {
        _admin = await fixture.CreateAdminClientAsync();
        _machine = fixture.CreateClient();
        await ConfigureAsync(Defaults);
    }

    public async Task DisposeAsync()
    {
        foreach (var session in (await _admin.GetFromJsonAsync<JsonElement>("/api/v1/transcoding/sessions")).EnumerateArray())
            await _admin.DeleteAsync($"/api/v1/transcoding/sessions/{session.GetProperty("handle").GetString()}");
        await ConfigureAsync(Defaults);
        _admin.Dispose();
        _machine.Dispose();
    }

    [Fact]
    public async Task H264Eac3Mkv_ForABrowser_IsCopiedOnItsKeyframes_WithAacAudio_AndWebVttSubtitles()
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "auto" });
        var plan = created.GetProperty("plan");

        Assert.Equal("remux", created.GetProperty("mode").GetString());
        Assert.Equal("remux", plan.GetProperty("mode").GetString());
        Assert.Equal(["container_unsupported", "audio_codec_unsupported", "audio_converted"], Codes(plan.GetProperty("reasons")));
        var target = plan.GetProperty("target");
        Assert.True(target.GetProperty("videoCopy").GetBoolean());
        Assert.Matches("^avc1\\.64[0-9a-f]{4},mp4a\\.40\\.2$", target.GetProperty("codecs").GetString());
        Assert.Equal(("aac", 2), (target.GetProperty("audioCodec").GetString(), target.GetProperty("audioChannels").GetInt32()));
        Assert.Equal("matroska-cues", plan.GetProperty("keyframeIndex").GetProperty("source").GetString());
        Assert.Equal(["webvtt", "webvtt"], plan.GetProperty("subtitles").EnumerateArray().Select(s => s.GetProperty("deliveredAs").GetString()));
        Assert.Equal(15, created.GetProperty("segmentCount").GetInt32());

        using var raw = fixture.CreateClient(authenticated: false);
        var media = await raw.GetStringAsync($"{BasePath(created)}/main.m3u8");
        var durations = media.Split('\n').Where(l => l.StartsWith("#EXTINF:", StringComparison.Ordinal))
            .Select(l => double.Parse(l[8..].TrimEnd(','), CultureInfo.InvariantCulture)).ToList();
        var starts = durations.Select((_, i) => durations.Take(i).Sum()).ToList();
        Assert.Contains("#EXT-X-TARGETDURATION:8", media);
        Assert.Equal([0, 8, 13, 20, 27, 33, 40, 46, 52, 58, 64, 70, 76, 82, 88], starts.Select(s => Math.Round(s)));

        var report = await SimulateAsync(created, new HlsSimOptions { PlaybackRate = 0, Decode = true, MaxStartDriftSeconds = 0.03, MaxLateDriftSeconds = 0.03 });

        Assert.True(report.Passed, string.Join('\n', report.Errors));
        Assert.Equal(15, report.Fetches.Count);
        Assert.All(report.Fetches.Skip(1), f => Assert.InRange(f.VideoStart!.Value - f.ExpectedStart, -0.002, 0.002));
        Assert.Equal(2, report.SubtitleRenditions);
        Assert.Equal(30, report.SubtitleSegments);
        Assert.Contains(report.SubtitleSamples, s => s.Contains("EN 1", StringComparison.Ordinal));

        var master = await raw.GetStringAsync(created.GetProperty("playlistUrl").GetString());
        Assert.Contains("TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"English\",LANGUAGE=\"en\"", master);
        Assert.Contains("NAME=\"Deutsch\",LANGUAGE=\"de\"", master);
        Assert.Contains("VIDEO-RANGE=SDR,SUBTITLES=\"subs\",CLOSED-CAPTIONS=NONE", master);
        var english = plan.GetProperty("subtitles")[0].GetProperty("index").GetInt32();
        var spanning = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/1.vtt");
        var next = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/2.vtt");
        Assert.StartsWith("WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n", spanning);
        Assert.Contains("EN spanning", spanning);
        Assert.Contains("EN spanning", next);
        Assert.Contains("EN 2", spanning);
        var german = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{plan.GetProperty("subtitles")[1].GetProperty("index").GetInt32()}/5.vtt");
        Assert.Contains("<i>DE 4</i>", german);
        var tail = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/14.vtt");
        Assert.Contains("EN 9", await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/13.vtt"));
        Assert.DoesNotContain("-->", tail);
    }

    [Fact]
    public async Task Transcode_CarriesTextSubtitles_AsWebVttRenditions_OnItsSegmentGrid()
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "transcode", maxHeight = 360 });
        var plan = created.GetProperty("plan");

        Assert.Equal("transcode", plan.GetProperty("mode").GetString());
        Assert.Equal(["webvtt", "webvtt"], plan.GetProperty("subtitles").EnumerateArray().Select(s => s.GetProperty("deliveredAs").GetString()));
        Assert.DoesNotContain("subtitle_not_deliverable", Codes(plan.GetProperty("reasons")));
        using var raw = fixture.CreateClient(authenticated: false);
        var master = await raw.GetStringAsync(created.GetProperty("playlistUrl").GetString());
        Assert.Contains("TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"English\",LANGUAGE=\"en\"", master);
        Assert.Contains("VIDEO-RANGE=SDR,SUBTITLES=\"subs\"\nmain.m3u8", master);
        var english = plan.GetProperty("subtitles")[0].GetProperty("index").GetInt32();

        var spanning = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/3.vtt");
        Assert.Contains("EN 2", spanning);
        Assert.Contains("EN spanning", spanning);
        var report = await SimulateAsync(created, new HlsSimOptions { PlaybackRate = 0 });

        Assert.True(report.Passed, string.Join('\n', report.Errors));
        Assert.Equal(2, report.SubtitleRenditions);
        Assert.Contains(report.SubtitleCueList, c => c.Contains("EN 9", StringComparison.Ordinal));
        Assert.Contains(report.SubtitleCueList, c => c.Contains("<i>DE 4</i>", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Transcode_StartedLate_ServesEarlierSubtitleSegments_WithoutRestartingTheEncoder()
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "transcode", maxHeight = 360, startPositionSeconds = 40 });
        var english = created.GetProperty("plan").GetProperty("subtitles")[0].GetProperty("index").GetInt32();
        using var raw = fixture.CreateClient(authenticated: false);

        var current = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/10.vtt");
        var behind = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/9.vtt");

        Assert.Contains("EN 5", current);
        Assert.StartsWith("WEBVTT\n", behind);
        var job = (await AdminSessionAsync(created)).GetProperty("job");
        Assert.Equal(10, job.GetProperty("startSegment").GetInt32());
    }

    [Fact]
    public async Task FarSeekBack_RestartsTheCopy_OnTheSameTimeline()
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux", startPositionSeconds = 70 });

        var report = await SimulateAsync(created, new HlsSimOptions
        {
            PlaybackRate = 0,
            StartPositionSeconds = 70,
            Seeks = [new SeekStep(80, 21)],
            Decode = true,
            MaxStartDriftSeconds = 0.03,
            MaxLateDriftSeconds = 0.03,
        });

        Assert.True(report.Passed, string.Join('\n', report.Errors));
        Assert.Contains(report.Fetches, f => f.Index == 3);
        Assert.All(report.Fetches.Where(f => f.Index > 0), f => Assert.InRange(f.VideoStart!.Value - f.ExpectedStart, -0.002, 0.002));
        var session = await AdminSessionAsync(created);
        Assert.Equal("remux", session.GetProperty("mode").GetString());
        Assert.True(session.GetProperty("restarts").GetInt32() >= 1);
        Assert.Contains("-ss", session.GetProperty("job").GetProperty("command").EnumerateArray().Select(a => a.GetString()));
    }

    [Fact]
    public async Task SubtitleSegment_FetchedBeforeItsVideo_OutsideTheRunningCopy_StartsARun_AndCarriesItsCues()
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux", startPositionSeconds = 70 });
        var english = created.GetProperty("plan").GetProperty("subtitles")[0].GetProperty("index").GetInt32();
        using var raw = fixture.CreateClient(authenticated: false);

        var early = await raw.GetStringAsync($"{BasePath(created)}/subtitles/{english}/1.vtt");

        Assert.Contains("EN 2", early);
        Assert.Contains("EN spanning", early);
        var session = await AdminSessionAsync(created);
        Assert.Equal(-1, session.GetProperty("lastRequestedSegment").GetInt32());
        Assert.Equal(1, session.GetProperty("job").GetProperty("startSegment").GetInt32());
        Assert.True(session.GetProperty("restarts").GetInt32() >= 1);

        var seeking = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux", startPositionSeconds = 70 });
        var report = await SimulateAsync(seeking, new HlsSimOptions
        {
            PlaybackRate = 0,
            StartPositionSeconds = 70,
            Seeks = [new SeekStep(80, 21)],
            SubtitlesFirst = true,
        });

        Assert.True(report.Passed, string.Join('\n', report.Errors));
        Assert.Contains(report.SubtitleCueList, c => c.StartsWith("English #11: ", StringComparison.Ordinal) && c.EndsWith(" EN 8", StringComparison.Ordinal));
        Assert.Contains(report.SubtitleCueList, c => c.StartsWith("English #3: ", StringComparison.Ordinal) && c.EndsWith(" EN 3", StringComparison.Ordinal));
        Assert.Contains(report.SubtitleCueList, c => c.StartsWith("Deutsch #3: ", StringComparison.Ordinal) && c.Contains("DE 3", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RestartedRun_WithConvertedAudio_KeepsTheDecodeTimesOfTheRunFromZero()
    {
        var fromZero = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux" });
        var late = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux", startPositionSeconds = 70 });
        using var raw = fixture.CreateClient(authenticated: false);
        var init = Fmp4.ParseInit(await raw.GetByteArrayAsync($"{BasePath(fromZero)}/init.mp4"));

        async Task<(long Video, long Audio)> DecodeTimesAsync(JsonElement session, int segment)
        {
            var fragments = Fmp4.ParseSegment(await raw.GetByteArrayAsync($"{BasePath(session)}/{segment}.m4s"), init).Fragments;
            return (fragments.First(f => f.TrackId == init.Video!.TrackId).BaseDecodeTime, fragments.First(f => f.TrackId == init.Audio!.TrackId).BaseDecodeTime);
        }

        var reference = new List<(long Video, long Audio)>();
        for (var segment = 0; segment < fromZero.GetProperty("segmentCount").GetInt32(); segment++)
            reference.Add(await DecodeTimesAsync(fromZero, segment));

        Assert.Equal("aac", fromZero.GetProperty("plan").GetProperty("target").GetProperty("audioCodec").GetString());
        Assert.Equal(0, (await AdminSessionAsync(fromZero)).GetProperty("restarts").GetInt32());
        foreach (var segment in new[] { 11, 12, 3, 4, 9 })
            Assert.Equal(reference[segment], await DecodeTimesAsync(late, segment));
        Assert.True((await AdminSessionAsync(late)).GetProperty("restarts").GetInt32() >= 1);
    }

    /// <summary>
    /// Every segment's audio starts where the previous one's ended, also where two runs meet (seek, throttle resume): a gap or overlap at
    /// each seam would add up and make ExoPlayer resync its audio sink (audible dropouts) after some minutes.
    /// </summary>
    [Theory]
    [InlineData(new[] { "aac" }, 2)]
    [InlineData(new[] { "aac", "ac3" }, 6)]
    [InlineData(new[] { "aac", "eac3" }, 6)]
    public async Task AudioTimeline_IsContinuousAcrossSegmentsOfDifferentRuns(string[] audioCodecs, int maxChannels)
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new
        {
            mode = "remux",
            startPositionSeconds = 40,
            client = new { videoCodecs = new[] { "h264" }, audioCodecs, containers = new[] { "mp4" }, maxAudioChannels = maxChannels },
        });
        using var raw = fixture.CreateClient(authenticated: false);
        var init = Fmp4.ParseInit(await raw.GetByteArrayAsync($"{BasePath(created)}/init.mp4"));
        var count = created.GetProperty("segmentCount").GetInt32();
        var audio = init.Audio!;
        var spans = new (long Start, long End)[count];
        var late = (await AdminSessionAsync(created)).GetProperty("job").GetProperty("startSegment").GetInt32();
        Assert.True(late > 2, $"the session starts its first run late (segment {late})");
        foreach (var segment in Enumerable.Range(late, count - late).Concat(Enumerable.Range(0, late)))
        {
            var fragments = Fmp4.ParseSegment(await raw.GetByteArrayAsync($"{BasePath(created)}/{segment}.m4s"), init).Fragments
                .Where(f => f.TrackId == audio.TrackId).ToList();
            Assert.NotEmpty(fragments);
            spans[segment] = (fragments[0].BaseDecodeTime, fragments[^1].BaseDecodeTime + fragments[^1].Duration);
        }

        Assert.True((await AdminSessionAsync(created)).GetProperty("restarts").GetInt32() >= 1);
        for (var segment = 1; segment < count; segment++)
        {
            var gap = spans[segment].Start - spans[segment - 1].End;
            Assert.True(Math.Abs(gap) <= 1, $"audio of segment {segment} starts {gap} samples ({gap * 1000d / audio.Timescale:0.###} ms) after segment {segment - 1} ends");
        }
    }

    /// <summary>A skip back from the start of a run fills the hole before it and then continues behind the segments that already exist.</summary>
    [Theory]
    [InlineData("remux", false)]
    [InlineData("remux", true)]
    [InlineData("transcode", false)]
    [InlineData("transcode", true)]
    public async Task ASkipBackBeforeTheRun_FillsTheHole_AndKeepsTheSegmentsBehindIt(string mode, bool subtitles)
    {
        await ConfigureAsync(new { throttleBufferSeconds = 30, encoderPreset = "medium", threads = 1 });
        var created = await CreateAsync(subtitles ? RemuxServerFixture.H264Mkv : RemuxServerFixture.H264NoSubtitles, new { mode, startPositionSeconds = 40, maxHeight = mode == "transcode" ? 360 : (int?)null });
        using var raw = fixture.CreateClient(authenticated: false);
        var init = Fmp4.ParseInit(await raw.GetByteArrayAsync($"{BasePath(created)}/init.mp4"));
        var count = created.GetProperty("segmentCount").GetInt32();
        var first = (await AdminSessionAsync(created)).GetProperty("job").GetProperty("startSegment").GetInt32();
        var tags = new string?[count];
        var spans = new (double Start, double End)[count];
        async Task ReadAsync(int segment)
        {
            using var response = await raw.GetAsync($"{BasePath(created)}/{segment}.m4s");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            tags[segment] = response.Headers.ETag!.Tag;
            var video = Fmp4.ParseSegment(await response.Content.ReadAsByteArrayAsync(), init).Timings(init).Single(t => t.Handler == "vide");
            spans[segment] = (video.DecodeStartSeconds, video.DecodeStartSeconds + video.DurationSeconds);
        }

        for (var i = first; i < first + 5; i++)
            await ReadAsync(i);
        var before = tags.ToArray();
        for (var i = first - 2; i < count; i++)
        {
            await ReadAsync(i);
            if (subtitles)
                await raw.GetStringAsync($"{BasePath(created)}/subtitles/{created.GetProperty("plan").GetProperty("subtitles")[0].GetProperty("index").GetInt32()}/{i}.vtt");
        }

        Assert.Equal(1, (await AdminSessionAsync(created)).GetProperty("restarts").GetInt32());
        for (var i = first; i < first + 4; i++)
            await ReadAsync(i);
        // Subtitle cues need the run to read two segments on, so it may write those again before it skips.
        for (var i = first + (subtitles ? 3 : 1); i < first + 4; i++)
            Assert.True(before[i] == tags[i], $"segment {i} was produced again: {before[i]} -> {tags[i]}");
        for (var i = first - 1; i < count; i++)
            Assert.True(Math.Abs(spans[i].Start - spans[i - 1].End) < 0.05, $"segment {i} starts at {spans[i].Start:0.000}, the one before ends at {spans[i - 1].End:0.000}");
    }

    [Fact]
    public async Task HevcMain10Hdr10_IsTaggedHvc1_SignalsPq_KeepsColour_AndDecodesAcrossSeeks()
    {
        var created = await CreateAsync(RemuxServerFixture.HevcHdr, new { mode = "remux", client = HdrClient });
        var target = created.GetProperty("plan").GetProperty("target");
        using var raw = fixture.CreateClient(authenticated: false);

        var master = await raw.GetStringAsync(created.GetProperty("playlistUrl").GetString());
        Assert.Matches("CODECS=\"hvc1\\.2\\.4\\.L\\d+\\.[0-9A-F]{2}[^\"]*,ac-3\"", master);
        Assert.Contains("RESOLUTION=640x360", master);
        Assert.Contains("VIDEO-RANGE=PQ", master);
        Assert.Equal("PQ", target.GetProperty("videoRange").GetString());
        Assert.True(target.GetProperty("audioCopy").GetBoolean());

        var report = await SimulateAsync(created, new HlsSimOptions { PlaybackRate = 0, Seeks = [new SeekStep(8, 20)], Decode = true });
        Assert.True(report.Passed, string.Join('\n', report.Errors));

        var joined = Path.Combine(Path.GetTempPath(), $"remux-hdr-{Guid.NewGuid():N}.mp4");
        try
        {
            var init = await raw.GetByteArrayAsync($"{BasePath(created)}/init.mp4");
            Assert.True(FindBox(init, "hvc1") > 0, "sample entry is hvc1");
            var colr = FindBox(init, "colr");
            Assert.True(colr > 0);
            Assert.Equal("nclx", System.Text.Encoding.ASCII.GetString(init, colr + 8, 4));
            Assert.Equal((9, 16, 9), (init[colr + 13], init[colr + 15], init[colr + 17]));
            await using (var file = File.Create(joined))
            {
                await file.WriteAsync(init);
                for (var i = 0; i < 3; i++)
                    await file.WriteAsync(await raw.GetByteArrayAsync($"{BasePath(created)}/{i}.m4s"));
            }
            var probe = await KeyframeFixture.RunAsync("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=codec_name,profile,codec_tag_string,pix_fmt,color_transfer,color_primaries,color_space", "-of", "default=nw=1", joined);
            output.WriteLine(probe);
            Assert.Contains("codec_name=hevc", probe);
            Assert.Contains("profile=Main 10", probe);
            Assert.Contains("codec_tag_string=hvc1", probe);
            Assert.Contains("color_transfer=smpte2084", probe);
            Assert.Contains("color_primaries=bt2020", probe);
            var frames = await KeyframeFixture.RunAsync("ffprobe", "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1",
                "-show_frames", "-show_entries", "frame=side_data_list", "-of", "json", joined);
            Assert.Contains("Mastering display metadata", frames);
            Assert.Contains("Content light level metadata", frames);
        }
        finally
        {
            File.Delete(joined);
        }
    }

    [Fact]
    public async Task HlgAndDolbyVision_FromRealProbes_SignalTheirRange_OrTranscodeProfile5()
    {
        var hlg = await CreateAsync(RemuxServerFixture.HevcHlg, new { mode = "auto", client = HdrClient });
        var dolbyVision = await CreateAsync(RemuxServerFixture.DolbyVision81, new { mode = "auto", client = HdrClient });
        var dvToken = await fixture.ResolveStreamTokenAsync(_machine, RemuxServerFixture.DolbyVision81, RemuxServerFixture.RemuxWorkId);
        var dvClient = await PlanAsync(new { streamToken = dvToken, client = new { videoCodecs = new[] { "hevc" }, audioCodecs = new[] { "aac" }, containers = new[] { "mp4" }, supports10Bit = true, hdrFormats = new[] { "hdr10", "dolbyvision" } } });
        var profile5 = await PlanAsync(new
        {
            streamToken = await fixture.ResolveStreamTokenAsync(_machine, RemuxServerFixture.DolbyVision5, RemuxServerFixture.RemuxWorkId),
            client = HdrClient,
        });
        using var raw = fixture.CreateClient(authenticated: false);

        Assert.Equal(("remux", "HLG"), (hlg.GetProperty("mode").GetString(), hlg.GetProperty("plan").GetProperty("target").GetProperty("videoRange").GetString()));
        Assert.Contains("VIDEO-RANGE=HLG", await raw.GetStringAsync(hlg.GetProperty("playlistUrl").GetString()));
        var init = await raw.GetByteArrayAsync($"{BasePath(hlg)}/init.mp4");
        var colr = FindBox(init, "colr");
        Assert.Equal((9, 18, 9), (init[colr + 13], init[colr + 15], init[colr + 17]));

        var dvPlan = dolbyVision.GetProperty("plan");
        Assert.Equal(("remux", 8), (dvPlan.GetProperty("mode").GetString(), dvPlan.GetProperty("source").GetProperty("dolbyVisionProfile").GetInt32()));
        Assert.Equal("dolbyvision", dvPlan.GetProperty("source").GetProperty("hdr").GetString());
        Assert.Contains("dolby_vision_base_layer", Codes(dvPlan.GetProperty("reasons")));
        Assert.DoesNotContain("hdr_unsupported", Codes(dvPlan.GetProperty("reasons")));
        var dvMaster = await raw.GetStringAsync(dolbyVision.GetProperty("playlistUrl").GetString());
        Assert.Contains("VIDEO-RANGE=PQ", dvMaster);
        Assert.Matches("CODECS=\"hvc1\\.2\\.4\\.L\\d+\\.[0-9A-F]{2}[^\"]*,mp4a\\.40\\.2\"", dvMaster);
        // players without Dolby Vision get plain hvc1: a dvcC/dvvC record would reach their HEVC decoder as csd-1
        var dvInit = await raw.GetByteArrayAsync($"{BasePath(dolbyVision)}/init.mp4");
        Assert.Equal((-1, -1, -1), (FindBox(dvInit, "dvcC"), FindBox(dvInit, "dvvC"), FindBox(dvInit, "dvh1")));
        Assert.True(FindBox(dvInit, "hvc1") > 0);
        Assert.True((await SimulateAsync(dolbyVision, new HlsSimOptions { PlaybackRate = 0, Decode = true })).Passed);

        Assert.Equal(("direct", "PQ"), (dvClient.GetProperty("mode").GetString(), dvClient.GetProperty("target").GetProperty("videoRange").GetString()));
        Assert.Equal("transcode", profile5.GetProperty("mode").GetString());
        var blocker = Assert.Single(profile5.GetProperty("remuxBlockers").EnumerateArray());
        Assert.Equal(("dolby_vision_profile_unsupported", "5"), (blocker.GetProperty("code").GetString(), blocker.GetProperty("params").GetProperty("profile").GetString()));
    }

    [Theory]
    [InlineData(new[] { "aac", "ac3" }, 6, "ac3", 6, false)]
    [InlineData(new[] { "aac", "eac3" }, 6, "eac3", 6, true)]
    [InlineData(new[] { "aac", "eac3" }, 2, "aac", 2, false)]
    public async Task AudioLadder_DeliversWhatThePlayerDecodes(string[] audioCodecs, int maxChannels, string codec, int channels, bool copy)
    {
        var created = await CreateAsync(RemuxServerFixture.H264Mkv, new
        {
            mode = "remux",
            client = new { videoCodecs = new[] { "h264" }, audioCodecs, containers = new[] { "mp4" }, maxAudioChannels = maxChannels },
        });
        using var raw = fixture.CreateClient(authenticated: false);
        var joined = Path.Combine(Path.GetTempPath(), $"remux-audio-{Guid.NewGuid():N}.mp4");
        try
        {
            await using (var file = File.Create(joined))
            {
                await file.WriteAsync(await raw.GetByteArrayAsync($"{BasePath(created)}/init.mp4"));
                await file.WriteAsync(await raw.GetByteArrayAsync($"{BasePath(created)}/0.m4s"));
            }
            var probe = await KeyframeFixture.RunAsync("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,channels", "-of", "csv=p=0", joined);

            Assert.Equal($"{codec},{channels}", string.Join(',', probe.Trim().Split(',').Take(2)));
            Assert.Equal(copy, created.GetProperty("plan").GetProperty("target").GetProperty("audioCopy").GetBoolean());
        }
        finally
        {
            File.Delete(joined);
        }
    }

    [Theory]
    [InlineData(RemuxServerFixture.H264Mp4, "mp4-sample-table")]
    [InlineData(RemuxServerFixture.NoCuesMkv, "ffprobe-scan")]
    public async Task IndexSources_BeyondMatroskaCues_GiveTheSameKeyframePlan(string releaseId, string source)
    {
        var created = await CreateAsync(releaseId, new { mode = "remux" });
        var index = created.GetProperty("plan").GetProperty("keyframeIndex");

        Assert.Equal(source, index.GetProperty("source").GetString());
        Assert.Equal(15, created.GetProperty("segmentCount").GetInt32());
        var report = await SimulateAsync(created, new HlsSimOptions { PlaybackRate = 0, StopAfterMediaSeconds = 40, Seeks = [new SeekStep(20, 60)], Decode = true });
        Assert.True(report.Passed, string.Join('\n', report.Errors));
    }

    [Fact]
    public async Task Plan_ExplainsDirectRemuxAndTranscode_AndAnImpossibleRemuxIs422()
    {
        var mp4Token = await fixture.ResolveStreamTokenAsync(_machine, RemuxServerFixture.H264Mp4, RemuxServerFixture.RemuxWorkId);
        var mkvToken = await fixture.ResolveStreamTokenAsync(_machine, RemuxServerFixture.H264Mkv, RemuxServerFixture.RemuxWorkId);
        var eac3Browser = new { videoCodecs = new[] { "h264" }, audioCodecs = new[] { "aac", "eac3" }, containers = new[] { "mp4" }, maxAudioChannels = 6 };
        var hevcOnly = new { videoCodecs = new[] { "hevc" }, audioCodecs = new[] { "aac" }, containers = new[] { "mp4" } };

        var direct = await PlanAsync(new { streamToken = mp4Token, client = eac3Browser });
        var remux = await PlanAsync(new { streamToken = mkvToken });
        var forced = await PlanAsync(new { streamToken = mkvToken, mode = "transcode" });
        var impossible = await PlanAsync(new { streamToken = mkvToken, mode = "remux", client = hevcOnly });
        var rejected = await _machine.PostAsJsonAsync("/api/v1/transcoding/sessions", new { streamToken = mkvToken, mode = "remux", client = hevcOnly });
        var invalid = await _machine.PostAsJsonAsync("/api/v1/transcoding/plan", new { streamToken = mkvToken, mode = "direct" });

        Assert.Equal(("direct", "direct_play"), (direct.GetProperty("mode").GetString(), Codes(direct.GetProperty("reasons")).Single()));
        Assert.Equal("remux", remux.GetProperty("mode").GetString());
        Assert.Equal("transcode", forced.GetProperty("mode").GetString());
        Assert.Equal("transcode_requested", Codes(forced.GetProperty("reasons")).First());
        Assert.True(forced.GetProperty("remuxPossible").GetBoolean());
        Assert.Equal("transcode", impossible.GetProperty("mode").GetString());
        Assert.Equal(["video_codec_unsupported"], Codes(impossible.GetProperty("remuxBlockers")));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, rejected.StatusCode);
        Assert.Contains("remux_not_possible", await rejected.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.Empty((await _admin.GetFromJsonAsync<JsonElement>("/api/v1/transcoding/sessions")).EnumerateArray());
    }

    [Fact]
    public async Task RemuxRuns_DoNotTakeTranscodeSlots_AndTheSettingIsValidated()
    {
        await ConfigureAsync(new { maxConcurrentTranscodes = 1, encoderPreset = "slow", threads = 1, throttleEnabled = false });
        var transcode = await CreateAsync(TranscodingServerFixture.ReleaseId, new { maxHeight = 360 }, TranscodingServerFixture.WorkId);
        using var raw = fixture.CreateClient(authenticated: false);
        await raw.GetByteArrayAsync($"{BasePath(transcode)}/0.m4s");

        var remux = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "auto" });
        var token = await fixture.ResolveStreamTokenAsync(_machine);
        var secondTranscode = await _machine.PostAsJsonAsync("/api/v1/transcoding/sessions", new { streamToken = token, maxHeight = 360 });

        Assert.Equal("transcode", transcode.GetProperty("mode").GetString());
        Assert.Equal("remux", remux.GetProperty("mode").GetString());
        Assert.Equal(HttpStatusCode.ServiceUnavailable, secondTranscode.StatusCode);
        Assert.Contains("transcode_capacity", await secondTranscode.Content.ReadAsStringAsync());
        var modes = (await _admin.GetFromJsonAsync<JsonElement>("/api/v1/transcoding/sessions")).EnumerateArray().Select(s => s.GetProperty("mode").GetString()).Order();
        Assert.Equal(["remux", "transcode"], modes);

        Assert.Equal(HttpStatusCode.BadRequest, (await _admin.PutAsJsonAsync("/api/v1/transcoding/config", new { maxConcurrentRemuxes = 0 })).StatusCode);
        var config = await (await _admin.PutAsJsonAsync("/api/v1/transcoding/config", new { maxConcurrentRemuxes = 12 })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(12, config.GetProperty("maxConcurrentRemuxes").GetInt32());
    }

    [Fact]
    public async Task AudioRenditionSegment_ThatCannotBeSplit_Answers500RenditionSplitFailed()
    {
        var created = await CreateAsync(RemuxServerFixture.DualAudioMkv, new { mode = "remux", audioRenditions = new[] { 1, 2 } });
        var rendition = created.GetProperty("plan").GetProperty("audioRenditions")[0].GetProperty("id").GetString();
        var basePath = BasePath(created);
        using var raw = fixture.CreateClient(authenticated: false);
        Assert.Equal(HttpStatusCode.OK, (await raw.GetAsync($"{basePath}/audio/{rendition}/0.m4s")).StatusCode);

        var sessions = fixture.GetRequiredService<TranscodeSessionManager>();
        Assert.True(sessions.TryGet(basePath[(basePath.LastIndexOf('/') + 1)..], out var session));
        // The first answer may have been streamed while the segment grew; only the finished file can be damaged.
        await raw.GetAsync($"{basePath}/1.m4s");
        var (path, _) = await sessions.GetSegmentAsync(session, 0, CancellationToken.None);
        var bytes = await File.ReadAllBytesAsync(path);
        await File.WriteAllBytesAsync(path, bytes[..(FindBox(bytes, "moof") + 40)]);

        var broken = await raw.GetAsync($"{basePath}/audio/{rendition}/0.m4s");
        Assert.Equal(HttpStatusCode.InternalServerError, broken.StatusCode);
        var body = await broken.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("rendition_split_failed", body.GetProperty("error").GetProperty("code").GetString());
        Assert.DoesNotContain(path, body.GetRawText());
    }

    [Fact]
    public async Task SubtitleRoutes_OnlyExistForDeliveredRenditions()
    {
        var remux = await CreateAsync(RemuxServerFixture.H264Mkv, new { mode = "remux" });
        var transcode = await CreateAsync(RemuxServerFixture.H264Mkv, new { maxHeight = 240 });
        using var raw = fixture.CreateClient(authenticated: false);
        var english = remux.GetProperty("plan").GetProperty("subtitles")[0].GetProperty("index").GetInt32();

        var playlist = await raw.GetAsync($"{BasePath(remux)}/subtitles/{english}/main.m3u8");
        Assert.Equal(HttpStatusCode.OK, playlist.StatusCode);
        Assert.Equal("application/vnd.apple.mpegurl", playlist.Content.Headers.ContentType!.MediaType);
        Assert.Equal("text/vtt", (await raw.GetAsync($"{BasePath(remux)}/subtitles/{english}/0.vtt")).Content.Headers.ContentType!.MediaType);
        Assert.Equal(HttpStatusCode.NotFound, (await raw.GetAsync($"{BasePath(remux)}/subtitles/0/main.m3u8")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await raw.GetAsync($"{BasePath(remux)}/subtitles/{english}/99.vtt")).StatusCode);
        Assert.Equal("text/vtt", (await raw.GetAsync($"{BasePath(transcode)}/subtitles/{english}/0.vtt")).Content.Headers.ContentType!.MediaType);
        Assert.Equal(HttpStatusCode.NotFound, (await raw.GetAsync($"{BasePath(transcode)}/subtitles/0/main.m3u8")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await raw.GetAsync($"/api/v1/transcode/not-a-session/subtitles/{english}/0.vtt")).StatusCode);
        Assert.Contains("TYPE=SUBTITLES", await raw.GetStringAsync(transcode.GetProperty("playlistUrl").GetString()));
    }

    [Fact]
    public async Task PgsSubtitle_BurnedIntoATranscode_ShowsOnlyWhileItIsOnScreen_AndARestartedRunStillPlays()
    {
        var token = await fixture.ResolveStreamTokenAsync(_machine, RemuxServerFixture.PgsMkv, RemuxServerFixture.RemuxWorkId);
        var media = fixture.GetRequiredService<IPlaybackMedia>();
        var source = await media.ProbeAsync(token, CancellationToken.None);
        var pgs = Assert.Single(source!.Subtitles);
        Assert.Equal(("hdmv_pgs_subtitle", false), (pgs.Codec, pgs.TextBased));
        var client = new ClientProfile { VideoCodecs = ["h264"], AudioCodecs = ["aac"], Containers = ["mp4"], MaxAudioChannels = 2, SubtitleFormats = ["webvtt"] };
        var limits = new TranscodeLimits(SubtitleStreamIndex: pgs.Index, BurnInSubtitle: true);

        var rendition = await media.StartHlsAsync(token, client, limits, "burn-in test", 0, ModePreference.Transcode, CancellationToken.None);
        var restarted = await media.StartHlsAsync(token, client, limits, "burn-in seek test", 8, ModePreference.Transcode, CancellationToken.None);
        var joined = Path.Combine(Path.GetTempPath(), $"burn-in-{Guid.NewGuid():N}.mp4");
        try
        {
            Assert.Equal(DeliveryMode.Transcode, rendition.Mode);
            Assert.Equal(pgs.Index, rendition.Plan.BurnIn?.Index);
            Assert.False(rendition.Plan.HardwareDecode);
            Assert.Contains("subtitle_burned_in", rendition.Plan.Reasons.Select(r => r.Code));
            Assert.Equal(SubtitlePlan.BurnedIn, Assert.Single(rendition.Plan.Subtitles).DeliveredAs);
            var playlist = $"/api/v1/transcode/{rendition.Id}/master.m3u8";
            var report = await SimulateUrlAsync(playlist, new HlsSimOptions { PlaybackRate = 0, Decode = true });
            Assert.True(report.Passed, string.Join('\n', report.Errors));
            var seek = await SimulateUrlAsync($"/api/v1/transcode/{restarted.Id}/master.m3u8", new HlsSimOptions { PlaybackRate = 0, StartPositionSeconds = 8, Decode = true });
            Assert.True(seek.Passed, string.Join('\n', seek.Errors));

            using var raw = fixture.CreateClient(authenticated: false);
            await using (var file = File.Create(joined))
            {
                await file.WriteAsync(await raw.GetByteArrayAsync($"/api/v1/transcode/{rendition.Id}/init.mp4"));
                for (var i = 0; i < report.PlaylistSegments; i++)
                    await file.WriteAsync(await raw.GetByteArrayAsync($"/api/v1/transcode/{rendition.Id}/{i}.m4s"));
            }
            var a = await LumaAsync(joined, RemuxServerFixture.PgsBoxA);
            var b = await LumaAsync(joined, RemuxServerFixture.PgsBoxB);
            Assert.All(Window(a, 0.5, 3.5), y => Assert.True(y > 200, $"box A shown at 0.5-3.5 s: {y}"));
            Assert.All(Window(b, 0.5, 3.5), y => Assert.True(y < 40, $"box B hidden at 0.5-3.5 s: {y}"));
            Assert.All(Window(a, 4.5, 5.5).Concat(Window(b, 4.5, 5.5)), y => Assert.True(y < 40, $"nothing shown at 4.5-5.5 s: {y}"));
            Assert.All(Window(b, 6.5, 9.5), y => Assert.True(y > 200, $"box B shown at 6.5-9.5 s: {y}"));
            Assert.All(Window(a, 6.5, 9.5).Concat(Window(b, 10.5, 11.5)), y => Assert.True(y < 40, $"box A hidden later, box B gone after 10 s: {y}"));

            await using (var file = File.Create(joined))
            {
                await file.WriteAsync(await raw.GetByteArrayAsync($"/api/v1/transcode/{restarted.Id}/init.mp4"));
                await file.WriteAsync(await raw.GetByteArrayAsync($"/api/v1/transcode/{restarted.Id}/2.m4s"));
            }
            Assert.All(Window(await LumaAsync(joined, RemuxServerFixture.PgsBoxB), 8.2, 9.8), y => Assert.True(y > 200, $"box B (on screen since 6 s) shown after the restart at 8 s: {y}"));
        }
        finally
        {
            await media.CloseHlsAsync(rendition.Id, "test done");
            await media.CloseHlsAsync(restarted.Id, "test done");
            File.Delete(joined);
        }
    }

    /// <summary>Mean luma of a subtitle box per decoded frame (presentation seconds, limited range 16-235).</summary>
    private static async Task<IReadOnlyList<(double Seconds, double Luma)>> LumaAsync(string file, PgsFixture.Box box)
    {
        var csv = await KeyframeFixture.RunAsync("ffprobe", "-v", "error", "-f", "lavfi", "-i",
            $"movie={file},crop={box.Width}:{box.Height}:{box.X}:{box.Y},signalstats",
            "-show_entries", "frame=pts_time:frame_tags=lavfi.signalstats.YAVG", "-of", "csv=p=0");
        return csv.Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => line.Split(',', StringSplitOptions.RemoveEmptyEntries))
            .Where(parts => parts.Length >= 2)
            .Select(parts => (double.Parse(parts[0], CultureInfo.InvariantCulture), double.Parse(parts[1], CultureInfo.InvariantCulture)))
            .ToList();
    }

    private static List<double> Window(IReadOnlyList<(double Seconds, double Luma)> frames, double from, double to)
    {
        var inside = frames.Where(f => f.Seconds >= from && f.Seconds <= to).Select(f => f.Luma).ToList();
        Assert.True(inside.Count >= 20, $"frames between {from} and {to} s: {inside.Count}");
        return inside;
    }

    private async Task<JsonElement> CreateAsync(string releaseId, object options, string workId = RemuxServerFixture.RemuxWorkId)
    {
        var token = await fixture.ResolveStreamTokenAsync(_machine, releaseId, workId);
        var request = new Dictionary<string, object?> { ["streamToken"] = token };
        foreach (var property in JsonSerializer.SerializeToElement(options).EnumerateObject())
            request[property.Name] = property.Value;
        var response = await _machine.PostAsJsonAsync("/api/v1/transcoding/sessions", request);
        Assert.True(response.StatusCode == HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        var created = await response.Content.ReadFromJsonAsync<JsonElement>();
        output.WriteLine(created.GetProperty("plan").GetRawText());
        return created;
    }

    private async Task<JsonElement> PlanAsync(object request)
    {
        var response = await _machine.PostAsJsonAsync("/api/v1/transcoding/plan", request);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private Task<HlsSimReport> SimulateAsync(JsonElement created, HlsSimOptions options)
        => SimulateUrlAsync(created.GetProperty("playlistUrl").GetString()!, options);

    private async Task<HlsSimReport> SimulateUrlAsync(string playlistUrl, HlsSimOptions options)
    {
        using var raw = fixture.CreateClient(authenticated: false);
        var simulator = new HlsPlayerSimulator(raw, options, line => output.WriteLine(line));
        var report = await simulator.RunAsync(new Uri(new Uri(fixture.BaseUrl), playlistUrl), CancellationToken.None);
        foreach (var warning in report.Warnings)
            output.WriteLine($"warning: {warning}");
        return report;
    }

    private async Task<JsonElement> AdminSessionAsync(JsonElement created)
    {
        var handle = created.GetProperty("handle").GetString();
        return (await _admin.GetFromJsonAsync<JsonElement>("/api/v1/transcoding/sessions")).EnumerateArray()
            .Single(s => s.GetProperty("handle").GetString() == handle);
    }

    private async Task ConfigureAsync(object settings)
    {
        var response = await _admin.PutAsJsonAsync("/api/v1/transcoding/config", settings);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
    }

    private static List<string?> Codes(JsonElement reasons) => reasons.EnumerateArray().Select(r => r.GetProperty("code").GetString()).ToList();

    private static string BasePath(JsonElement created)
    {
        var playlist = created.GetProperty("playlistUrl").GetString()!;
        return playlist[..playlist.LastIndexOf('/')];
    }

    private static int FindBox(byte[] data, string type)
    {
        var pattern = System.Text.Encoding.ASCII.GetBytes(type);
        for (var i = 4; i + 4 <= data.Length; i++)
        {
            if (data.AsSpan(i, 4).SequenceEqual(pattern))
                return i - 4;
        }
        return -1;
    }
}
