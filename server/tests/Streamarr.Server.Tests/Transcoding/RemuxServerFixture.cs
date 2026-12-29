using System.Text;

namespace Streamarr.Server.Tests.Transcoding;

/// <summary>The transcoding server plus remux media: H.264/E-AC-3/SRT/ASS with irregular keyframes (MKV, MP4, no Cues), open-GOP HEVC HDR10, HLG, Dolby Vision 8.1/5 and a PGS subtitle.</summary>
public sealed class RemuxServerFixture : TranscodingServerFixture
{
    public const string RemuxWorkId = "tmdb-movie-4343";
    public const string H264Mkv = "rel-remux-h264-mkv";
    public const string H264NoSubtitles = "rel-remux-h264-no-subtitles";
    public const string H264Mp4 = "rel-remux-h264-mp4";
    public const string NoCuesMkv = "rel-remux-nocues-mkv";
    public const string HevcHdr = "rel-remux-hevc-hdr10";
    public const string HevcHlg = "rel-remux-hevc-hlg";
    public const string DolbyVision81 = "rel-remux-dv81";
    public const string DolbyVision5 = "rel-remux-dv5";
    public const string PgsMkv = "rel-remux-pgs-mkv";
    public const string DualAudioMkv = "rel-remux-dual-audio-mkv";
    public const int H264Seconds = 90;
    public const int HevcSeconds = 30;

    /// <summary>Forced keyframes of the H.264 source; the remux plan must cut at 0, 8, 13, 20, 27, 33, 40, … 88.</summary>
    public static readonly double[] Keyframes = [0, 2.5, 5, 8, 13, 14, 20, 21.5, 27, 33, 40, 46, 52, 58, 64, 70, 76, 82, 88];

    /// <summary>White PGS boxes on a black 320x180 picture: A shows 0-4 s, B shows 6-10 s (of 12 s).</summary>
    public static readonly PgsFixture.Box PgsBoxA = new(0, 4, 80, 120, 160, 40);
    public static readonly PgsFixture.Box PgsBoxB = new(6, 10, 16, 16, 48, 32);

    protected override async Task<IReadOnlyList<FixtureRelease>> GenerateExtraReleasesAsync(string directory)
    {
        var srt = Path.Combine(directory, "en.srt");
        var ass = Path.Combine(directory, "de.ass");
        await File.WriteAllTextAsync(srt, Srt());
        await File.WriteAllTextAsync(ass, Ass());
        var mkv = Path.Combine(directory, "remux.mkv");
        var mp4 = Path.Combine(directory, "remux.mp4");
        var noCues = Path.Combine(directory, "nocues.mkv");
        var hevc = Path.Combine(directory, "hdr10.mkv");
        const string Surround = "pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0";

        await KeyframeFixture.FfmpegAsync(
            "-f", "lavfi", "-i", $"testsrc2=size=640x360:rate=24:duration={H264Seconds}",
            "-f", "lavfi", "-i", $"sine=frequency=330:beep_factor=4:sample_rate=48000:duration={H264Seconds}",
            "-i", srt, "-i", ass,
            "-filter_complex", $"[1:a]{Surround}[a]", "-map", "0:v", "-map", "[a]", "-map", "2", "-map", "3",
            "-c:v", "libx264", "-preset", "veryfast", "-bf", "3", "-b:v", "300k", "-pix_fmt", "yuv420p",
            "-x264-params", "keyint=5000:min-keyint=5000:scenecut=0",
            "-force_key_frames", string.Join(',', Keyframes.Select(k => k.ToString(System.Globalization.CultureInfo.InvariantCulture))),
            "-c:a", "eac3", "-b:a", "192k", "-c:s:0", "srt", "-c:s:1", "ass",
            "-metadata:s:a:0", "language=eng", "-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=English",
            "-metadata:s:s:1", "language=ger", "-metadata:s:s:1", "title=Deutsch", mkv);
        await KeyframeFixture.FfmpegAsync("-i", mkv, "-map", "0:v", "-map", "0:a", "-c", "copy", mp4);
        var plain = Path.Combine(directory, "plain.mkv");
        await KeyframeFixture.FfmpegAsync("-i", mkv, "-map", "0:v", "-map", "0:a", "-c", "copy", plain);
        await File.WriteAllBytesAsync(noCues, WithoutCuesPointer(await File.ReadAllBytesAsync(mkv)));
        await KeyframeFixture.FfmpegAsync(
            "-f", "lavfi", "-i", $"testsrc2=size=640x360:rate=24:duration={HevcSeconds}",
            "-f", "lavfi", "-i", $"sine=frequency=550:sample_rate=48000:duration={HevcSeconds}",
            "-filter_complex", $"[1:a]{Surround}[a]", "-map", "0:v", "-map", "[a]",
            "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
            "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc",
            "-x265-params", "keyint=48:min-keyint=48:scenecut=0:hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:" +
                            "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50):max-cll=1000,400:log-level=error",
            "-c:a", "ac3", "-b:a", "384k", hevc);
        var hlg = Path.Combine(directory, "hlg.mkv");
        var pq = Path.Combine(directory, "pq.mp4");
        foreach (var (path, transfer) in new[] { (hlg, "arib-std-b67"), (pq, "smpte2084") })
        {
            await KeyframeFixture.FfmpegAsync(
                "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=12",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
                "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1",
                "-color_primaries", "bt2020", "-color_trc", transfer, "-colorspace", "bt2020nc",
                "-x265-params", $"keyint=48:min-keyint=48:scenecut=0:colorprim=bt2020:transfer={transfer}:colormatrix=bt2020nc:log-level=error",
                "-c:a", "aac", "-b:a", "96k", path);
        }
        var pqBytes = await File.ReadAllBytesAsync(pq);
        var sup = Path.Combine(directory, "boxes.sup");
        var pgs = Path.Combine(directory, "pgs.mkv");
        await File.WriteAllBytesAsync(sup, PgsFixture.Write(320, 180, [PgsBoxA, PgsBoxB]));
        await KeyframeFixture.FfmpegAsync(
            "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=24:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
            "-i", sup, "-map", "0:v", "-map", "1:a", "-map", "2:s",
            "-c:v", "libx264", "-preset", "veryfast", "-g", "48", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-c:s", "copy",
            "-metadata:s:s:0", "language=ger", pgs);
        var dual = Path.Combine(directory, "dual-audio.mkv");
        await KeyframeFixture.FfmpegAsync(
            "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=12",
            "-map", "0:v", "-map", "1:a", "-map", "2:a",
            "-c:v", "libx264", "-preset", "veryfast", "-g", "48", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
            "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=ger", dual);

        return
        [
            new(H264Mkv, RemuxWorkId, "Remux.Source.2024.1080p.WEB-DL.DDP5.1.H.264.mkv", await File.ReadAllBytesAsync(mkv)),
            new(H264NoSubtitles, RemuxWorkId, "Remux.Source.2024.1080p.WEB-DL.DDP5.1.H.264-PLAIN.mkv", await File.ReadAllBytesAsync(plain)),
            new(H264Mp4, RemuxWorkId, "Remux.Source.2024.1080p.WEB-DL.DDP5.1.H.264.mp4", await File.ReadAllBytesAsync(mp4)),
            new(NoCuesMkv, RemuxWorkId, "Remux.Source.2024.1080p.WEB-DL.DDP5.1.H.264-NOCUES.mkv", await File.ReadAllBytesAsync(noCues)),
            new(HevcHdr, RemuxWorkId, "Remux.Source.2024.2160p.UHD.BluRay.DD5.1.HDR10.x265.mkv", await File.ReadAllBytesAsync(hevc)),
            new(HevcHlg, RemuxWorkId, "Remux.Source.2024.2160p.UHD.BluRay.AAC.HLG.x265.mkv", await File.ReadAllBytesAsync(hlg)),
            new(DolbyVision81, RemuxWorkId, "Remux.Source.2024.2160p.WEB-DL.AAC.DV.HDR10.H.265.mp4", WithDolbyVision(pqBytes, profile: 8, compatibility: 1)),
            new(DolbyVision5, RemuxWorkId, "Remux.Source.2024.2160p.WEB-DL.AAC.DV.H.265.mp4", WithDolbyVision(pqBytes, profile: 5, compatibility: 0)),
            new(PgsMkv, RemuxWorkId, "Remux.Source.2024.1080p.BluRay.AAC.PGS.H.264.mkv", await File.ReadAllBytesAsync(pgs)),
            new(DualAudioMkv, RemuxWorkId, "Remux.Source.2024.1080p.WEB-DL.AAC.DUAL.H.264.mkv", await File.ReadAllBytesAsync(dual)),
        ];
    }

    /// <summary>Adds a <c>dvcC</c> record to the hvc1 sample entry of an MP4 whose moov follows mdat, as Dolby Vision encoders write it.</summary>
    internal static byte[] WithDolbyVision(byte[] mp4, int profile, int compatibility)
    {
        var flags = (profile << 9) | (6 << 3) | 0b101;
        byte[] record = [1, 0, (byte)(flags >> 8), (byte)flags, (byte)(compatibility << 4), .. new byte[19]];
        return Append(mp4, 0, mp4.Length, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "hvc1"], [.. BigEndian(8 + record.Length), .. "dvcC"u8, .. record]);
    }

    private static byte[] Append(byte[] data, int from, int to, string[] path, byte[] child)
    {
        var output = new List<byte>();
        for (var offset = from; offset + 8 <= to;)
        {
            var size = (data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3];
            var type = Encoding.ASCII.GetString(data, offset + 4, 4);
            var box = data.AsSpan(offset, size).ToArray();
            if (type == path[0])
            {
                var body = type switch { "stsd" => 16, "hvc1" => 8 + 78, _ => 8 };
                box = path.Length == 1 ? [.. box, .. child] : [.. box[..body], .. Append(data, offset + body, offset + size, path[1..], child)];
                BigEndian(box.Length).CopyTo(box, 0);
            }
            output.AddRange(box);
            offset += size;
        }
        return [.. output];
    }

    private static byte[] BigEndian(int value) => [(byte)(value >> 24), (byte)(value >> 16), (byte)(value >> 8), (byte)value];

    /// <summary>Renames the SeekHead's Cues entry to an unknown element id, as muxers that write no seek entry for Cues leave it.</summary>
    private static byte[] WithoutCuesPointer(byte[] mkv)
    {
        byte[] entry = [0x53, 0xAB, 0x84, 0x1C, 0x53, 0xBB, 0x6B];
        var at = mkv.AsSpan(0, 4096).IndexOf(entry);
        Assert.True(at > 0, "the SeekHead lists Cues");
        mkv[at + 6] = 0x6C;
        return mkv;
    }

    /// <summary>"EN n" every 10 s, plus one cue that spans the 13 s segment boundary.</summary>
    private static string Srt()
    {
        var builder = new StringBuilder();
        var n = 1;
        foreach (var (start, end, text) in Enumerable.Range(0, 9).Select(i => (i * 10 + 2d, i * 10 + 5d, $"EN {i + 1}")).Append((12.5, 14.5, "EN spanning")).OrderBy(c => c.Item1))
            builder.Append($"{n++}\n{Time(start, ',')} --> {Time(end, ',')}\n{text}\n\n");
        return builder.ToString();
    }

    private static string Ass()
    {
        var builder = new StringBuilder("[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\n" +
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n" +
            "Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n\n[Events]\n" +
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
        for (var i = 0; i < 9; i++)
            builder.Append($"Dialogue: 0,{Time(i * 10 + 6, '.', ass: true)},{Time(i * 10 + 8, '.', ass: true)},Default,,0,0,0,,{{\\i1}}DE {i + 1}{{\\i0}}\n");
        return builder.ToString();
    }

    private static string Time(double seconds, char separator, bool ass = false)
    {
        var t = TimeSpan.FromSeconds(seconds);
        return ass
            ? $"{t.Hours}:{t.Minutes:00}:{t.Seconds:00}.{t.Milliseconds / 10:00}"
            : $"{t.Hours:00}:{t.Minutes:00}:{t.Seconds:00}{separator}{t.Milliseconds:000}";
    }
}

[CollectionDefinition("remux-server", DisableParallelization = true)]
public class RemuxServerCollection : ICollectionFixture<RemuxServerFixture>;
