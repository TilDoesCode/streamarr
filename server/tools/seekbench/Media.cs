using System.Diagnostics;

namespace Streamarr.Tools.SeekBench;

/// <summary>The bench's source files: one long high-bitrate MKV and its stored RAR sets.</summary>
public static class Media
{
    public const string RarPassword = "seekbench";

    public static async Task<string> EnsureMkvAsync(string directory, int megabits, int seconds)
    {
        var path = Path.Combine(directory, $"Seek.Bench.2024.1080p.BluRay.H.264-{megabits}M-{seconds}s.mkv");
        if (File.Exists(path))
            return path;
        var clip = Path.Combine(directory, "clip.mkv");
        await RunAsync("ffmpeg", [
            "-y", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24:duration=20,noise=alls=40:allf=t",
            "-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:sample_rate=48000:duration=20",
            "-c:v", "libx264", "-preset", "ultrafast", "-b:v", $"{megabits}M", "-minrate", $"{megabits}M", "-maxrate", $"{megabits}M", "-bufsize", $"{megabits}M",
            "-x264-params", "keyint=48:min-keyint=48:scenecut=0:nal-hrd=cbr", "-pix_fmt", "yuv420p", "-c:a", "ac3", "-b:a", "448k", clip,
        ]);
        await RunAsync("ffmpeg", ["-y", "-loglevel", "error", "-stream_loop", "-1", "-i", clip, "-t", seconds.ToString(), "-c", "copy", path + ".part.mkv"]);
        File.Move(path + ".part.mkv", path);
        File.Delete(clip);
        return path;
    }

    public static async Task<IReadOnlyList<string>> EnsureRarAsync(string directory, string mkv, bool encrypted)
    {
        var target = Path.Combine(directory, encrypted ? "rar-encrypted" : "rar");
        if (!Directory.Exists(target))
        {
            Directory.CreateDirectory(target + ".part");
            var arguments = new List<string> { "a", "-m0", "-ma5", "-v100m", "-ep", "-idq" };
            if (encrypted)
                arguments.Add($"-hp{RarPassword}");
            await RunAsync("rar", [.. arguments, Path.Combine(target + ".part", "seek.bench.rar"), mkv]);
            Directory.Move(target + ".part", target);
        }
        return Directory.GetFiles(target, "*.rar").Order(StringComparer.Ordinal).ToList();
    }

    private static async Task RunAsync(string file, IEnumerable<string> arguments)
    {
        using var process = Process.Start(new ProcessStartInfo(file, arguments) { UseShellExecute = false })
                            ?? throw new InvalidOperationException($"Could not start {file}.");
        await process.WaitForExitAsync();
        if (process.ExitCode != 0)
            throw new InvalidOperationException($"{file} failed with {process.ExitCode}.");
    }
}
