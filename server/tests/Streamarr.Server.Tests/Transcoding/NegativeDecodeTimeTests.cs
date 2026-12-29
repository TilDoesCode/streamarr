using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Streamarr.Server.Transcoding;

namespace Streamarr.Server.Tests.Transcoding;

/// <summary>Matroska keeps the codec delay of AAC as a packet before zero; no served segment may pass that on as a negative <c>tfdt</c>.</summary>
public sealed class Fmp4ClampTests
{
    private const uint Video = 1, Audio = 2;

    private static readonly Fmp4Init Init = new([new Fmp4Track(Video, "vide", 24_000, 1000, 0), new Fmp4Track(Audio, "soun", 48_000, 1024, 0)]);

    private static byte[] Box(string type, params byte[][] children)
        => [.. BigEndian(8 + children.Sum(c => c.Length)), .. System.Text.Encoding.ASCII.GetBytes(type), .. children.SelectMany(c => c)];

    private static byte[] BigEndian(long value)
    {
        var bytes = new byte[4];
        BinaryPrimitives.WriteInt32BigEndian(bytes, (int)value);
        return bytes;
    }

    /// <summary>A traf with default durations and one trun carrying sizes (and composition offsets for video).</summary>
    private static byte[] Traf(uint track, long decodeTime, int dataOffset, int[] sizes, int[]? offsets = null)
    {
        var time = new byte[8];
        BinaryPrimitives.WriteInt64BigEndian(time, decodeTime);
        var entries = sizes.SelectMany((s, i) => offsets is null ? BigEndian(s) : [.. BigEndian(s), .. BigEndian(offsets[i])]);
        return Box("traf",
            Box("tfhd", BigEndian(0x0200_0008), BigEndian(track), BigEndian(track == Video ? 1000 : 1024)),
            Box("tfdt", BigEndian(0x0100_0000), time),
            Box("trun", BigEndian(offsets is null ? 0x201 : 0xA01), BigEndian(sizes.Length), BigEndian(dataOffset), [.. entries]));
    }

    private static (long Time, long Duration, int Samples, long Offset) Track(byte[] moof, uint track)
        => Fmp4.ParseSegment(moof, Init).Fragments.Where(f => f.TrackId == track).Select(f => (f.BaseDecodeTime, f.Duration, f.SampleCount, f.FirstCompositionOffset)).Single();

    private static List<int> DataOffsets(byte[] moof)
        => Enumerable.Range(0, moof.Length - 4).Where(i => moof.AsSpan(i, 4).SequenceEqual("trun"u8))
            .Select(i => BinaryPrimitives.ReadInt32BigEndian(moof.AsSpan(i + 12))).ToList();

    [Fact]
    public void NonNegativeFragments_StayUntouched()
    {
        var moof = Box("moof", Box("mfhd", new byte[8]), Traf(Audio, 0, 100, [10, 11]));
        Assert.Same(moof, Fmp4.ClampDecodeTimes(moof, Init));
    }

    [Fact]
    public void AudioPrimingBeforeZero_IsDropped_AndTheRestKeepsItsTimesAndBytes()
    {
        var moof = Box("moof", Box("mfhd", new byte[8]), Traf(Video, 0, 500, [70, 71]), Traf(Audio, -1008, 641, [10, 11, 12]));

        var clamped = Fmp4.ClampDecodeTimes(moof, Init);

        Assert.Equal((0, 2000, 2, 0), Track(clamped, Video));
        // Three samples from -1008: the first ends at 16 and is codec delay; the others keep 16 and 1040.
        Assert.Equal((16, 2048, 2, 0), Track(clamped, Audio));
        var grown = clamped.Length - moof.Length;
        Assert.Equal([500 + grown, 641 + 10 + grown], DataOffsets(clamped));
        Assert.Equal(clamped.Length, (int)BinaryPrimitives.ReadUInt32BigEndian(clamped));
    }

    [Fact]
    public void AudioThatOnlyReachesALittleBeforeZero_IsShortened_NotShifted()
    {
        var clamped = Fmp4.ClampDecodeTimes(Box("moof", Traf(Audio, -100, 300, [10, 11])), Init);
        Assert.Equal((0, 1948, 2, 0), Track(clamped, Audio));
    }

    [Fact]
    public void VideoBeforeZero_KeepsEveryFrameAtItsPresentationTime()
    {
        // Decode times -2000, -1000, 0, 1000 with presentation times 0, 3000, 1000, 2000.
        var clamped = Fmp4.ClampDecodeTimes(Box("moof", Traf(Video, -2000, 300, [70, 71, 72, 73], [2000, 4000, 1000, 1000])), Init);
        Assert.Equal((0, 2000, 4, 0), Track(clamped, Video));
        var at = clamped.AsSpan().IndexOf("trun"u8) + 16;
        var durations = Enumerable.Range(0, 4).Select(i => BinaryPrimitives.ReadInt32BigEndian(clamped.AsSpan(at + i * 16))).ToList();
        var offsets = Enumerable.Range(0, 4).Select(i => BinaryPrimitives.ReadInt32BigEndian(clamped.AsSpan(at + i * 16 + 12))).ToList();
        Assert.Equal([1, 1, 998, 1000], durations);
        Assert.Equal([0, 3000, 1000, 2000], offsets.Select((o, i) => durations.Take(i).Sum() + o));
    }

    [Fact]
    public void AFragmentThatIsAllCodecDelay_LosesItsTrack()
    {
        var clamped = Fmp4.ClampDecodeTimes(Box("moof", Traf(Video, 0, 300, [70]), Traf(Audio, -1024, 370, [10])), Init);
        Assert.Equal([Video], Fmp4.ParseSegment(clamped, Init).Fragments.Select(f => f.TrackId));
    }
}

/// <summary>AAC in Matroska with codec delay through the real server, ffmpeg and segment routes.</summary>
[Collection("remux-server")]
public sealed class NegativeDecodeTimeTests(RemuxServerFixture fixture)
{
    [Theory]
    [InlineData("remux", 0, false)]
    [InlineData("remux", 8, false)]
    [InlineData("remux", 0, true)]
    [InlineData("remux", 8, true)]
    [InlineData("transcode", 0, false)]
    [InlineData("transcode", 8, false)]
    [InlineData("transcode", 0, true)]
    [InlineData("transcode", 8, true)]
    public async Task NoSegment_HasANegativeDecodeTime_AlsoWhenARunFromTheMiddleRestartsAtZero(string mode, int start, bool renditions)
    {
        using var machine = fixture.CreateClient();
        using var raw = fixture.CreateClient(authenticated: false);
        var response = await machine.PostAsJsonAsync("/api/v1/transcoding/sessions", new
        {
            streamToken = await fixture.ResolveStreamTokenAsync(machine, RemuxServerFixture.DualAudioMkv, RemuxServerFixture.RemuxWorkId),
            mode,
            startPositionSeconds = start,
            audioRenditions = renditions ? new[] { 1, 2 } : null,
            client = new { videoCodecs = new[] { "h264" }, audioCodecs = new[] { "aac" }, containers = new[] { "mp4" }, maxAudioChannels = 2 },
        });
        Assert.True(response.StatusCode == HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        var created = await response.Content.ReadFromJsonAsync<JsonElement>();
        var playlist = created.GetProperty("playlistUrl").GetString()!;
        var basePath = playlist[..playlist.LastIndexOf('/')];
        Assert.Equal(mode, created.GetProperty("mode").GetString());
        try
        {
            var count = created.GetProperty("segmentCount").GetInt32();
            var tracks = new List<string> { string.Empty };
            if (renditions)
                tracks.AddRange(created.GetProperty("plan").GetProperty("audioRenditions").EnumerateArray().Select(r => $"audio/{r.GetProperty("id").GetString()}/"));
            foreach (var track in tracks)
            {
                var init = Fmp4.ParseInit(await raw.GetByteArrayAsync($"{basePath}/{track}init.mp4"));
                await raw.GetByteArrayAsync($"{basePath}/{track}{count - 1}.m4s");
                var ends = new Dictionary<uint, long>();
                for (var i = 0; i < count; i++)
                {
                    // The first answer can be the growing segment, the second is the finished file.
                    foreach (var data in new[] { await raw.GetByteArrayAsync($"{basePath}/{track}{i}.m4s"), await raw.GetByteArrayAsync($"{basePath}/{track}{i}.m4s") })
                    {
                        foreach (var fragments in Fmp4.ParseSegment(data, init).Fragments.GroupBy(f => f.TrackId))
                        {
                            var info = init.Tracks.Single(t => t.TrackId == fragments.Key);
                            Assert.All(fragments, f => Assert.True(f.BaseDecodeTime >= 0, $"{track}{i}: {info.Handler} tfdt {f.BaseDecodeTime}"));
                            if (i == 0)
                                Assert.InRange(fragments.First().BaseDecodeTime / (double)info.Timescale, 0, 0.07);
                            ends[fragments.Key] = fragments.Last().BaseDecodeTime + fragments.Last().Duration;
                        }
                    }
                }
                Assert.All(init.Tracks, t => Assert.InRange(ends[t.TrackId] / (double)t.Timescale, 11.8, 12.2));
            }
        }
        finally
        {
            await raw.DeleteAsync(basePath);
        }
    }
}
