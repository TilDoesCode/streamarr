using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Streamarr.Server.Transcoding;

namespace Streamarr.Server.Tests.Transcoding;

/// <summary>An ffmpeg whose remux output pauses for some seconds in the middle of the first segment.</summary>
public sealed class HesitatingRemuxFixture : TranscodingServerFixture
{
    public const int PauseSeconds = 3;

    protected override int SourceDurationSeconds => 40;
    protected override string SourceSize => "320x180";
    protected override string SourceVideoBitrate => "2000k";

    protected override IReadOnlyDictionary<string, string?> ExtraSettings(string directory)
    {
        var script = Path.Combine(directory, "ffmpeg-hesitating.sh");
        File.WriteAllText(script, $"#!/bin/sh\ncase \" $* \" in *\" pipe:1 \"*) ffmpeg \"$@\" | {{ dd bs=1000 count=700 2>/dev/null; sleep {PauseSeconds}; cat; }}; exit 0;; esac\nexec ffmpeg \"$@\"\n");
        File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return new Dictionary<string, string?> { ["Streamarr:Transcoding:FfmpegPath"] = script };
    }
}

public sealed class GrowingSegmentTests(HesitatingRemuxFixture fixture) : IClassFixture<HesitatingRemuxFixture>
{
    private async Task<string> CreateAsync(HttpClient machine)
    {
        var created = await machine.PostAsJsonAsync("/api/v1/transcoding/sessions", new
        {
            streamToken = await fixture.ResolveStreamTokenAsync(machine),
            mode = "remux",
            client = new { videoCodecs = new[] { "h264" }, audioCodecs = new[] { "aac", "ac3" }, containers = new[] { "mp4" }, maxAudioChannels = 6 },
        });
        Assert.True(created.StatusCode == HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        var playlist = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("playlistUrl").GetString()!;
        return playlist[..playlist.LastIndexOf('/')];
    }

    [Fact]
    public async Task ASegmentUnderProduction_IsServedWhileItGrows_AndEqualsTheFinishedOne()
    {
        using var machine = fixture.CreateClient();
        using var raw = fixture.CreateClient(authenticated: false);
        var basePath = await CreateAsync(machine);
        try
        {
            var init = Fmp4.ParseInit(await raw.GetByteArrayAsync($"{basePath}/init.mp4"));
            var clock = Stopwatch.StartNew();
            using var response = await raw.GetAsync($"{basePath}/0.m4s", HttpCompletionOption.ResponseHeadersRead);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Null(response.Content.Headers.ContentLength);
            await using var body = await response.Content.ReadAsStreamAsync();
            var start = new byte[200_000];
            await body.ReadExactlyAsync(start);
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(HesitatingRemuxFixture.PauseSeconds - 1), $"first bytes after {clock.Elapsed}");
            var early = Fmp4.ParseSegment(start, init);
            Assert.Contains(early.Fragments, f => f.TrackId == init.Video!.TrackId);
            Assert.Contains(early.Fragments, f => f.TrackId == init.Audio!.TrackId);

            using var rest = new MemoryStream();
            await body.CopyToAsync(rest);
            using var finished = await raw.GetAsync($"{basePath}/0.m4s");
            Assert.NotNull(finished.Content.Headers.ContentLength);
            Assert.NotNull(response.Headers.ETag);
            Assert.Equal(response.Headers.ETag, finished.Headers.ETag);
            Assert.Equal(await finished.Content.ReadAsByteArrayAsync(), (byte[])[.. start, .. rest.ToArray()]);
        }
        finally
        {
            await raw.DeleteAsync(basePath);
        }
    }

    [Fact]
    public async Task ASegmentWhoseRunEndsEarly_BreaksOffInsteadOfLookingComplete()
    {
        using var machine = fixture.CreateClient();
        using var raw = fixture.CreateClient(authenticated: false);
        var basePath = await CreateAsync(machine);
        await raw.GetByteArrayAsync($"{basePath}/init.mp4");
        using var response = await raw.GetAsync($"{basePath}/0.m4s", HttpCompletionOption.ResponseHeadersRead);
        await using var body = await response.Content.ReadAsStreamAsync();
        await body.ReadExactlyAsync(new byte[1000]);

        await raw.DeleteAsync(basePath);

        await Assert.ThrowsAnyAsync<IOException>(() => body.CopyToAsync(Stream.Null).WaitAsync(TimeSpan.FromSeconds(10)));
    }
}
