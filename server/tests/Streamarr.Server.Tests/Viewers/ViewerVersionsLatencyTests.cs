using System.Diagnostics;
using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Streamarr.Core.Indexers;
using Streamarr.Core.Providers;
using System.Text.Json;
using Xunit.Abstractions;

namespace Streamarr.Server.Tests.Viewers;

/// <summary>A title with 150 versions: one indexer search, then the cached list answers quickly with every device prediction.</summary>
public sealed class ViewerVersionsLatencyTests(ViewerCatalogFactory factory, ITestOutputHelper output) : IClassFixture<ViewerCatalogFactory>, IAsyncLifetime
{
    private const string Password = "correct horse battery";
    private const string Versions = "/api/v1/viewer/catalog/works/tmdb-movie-507/versions";
    // The query a TV client sends (device profile, VLC fallback, audio languages).
    private const string TvProfile =
        "videoCodecs=h264,hevc,av1,vp9&audioCodecs=aac,ac3,eac3,opus&audioPassthrough=ac3,eac3&containers=mkv,mp4"
        + "&hdrFormats=hdr10&supports10Bit=true&maxAudioChannels=6&maxHeight=2160&vlcAvailable=true&vlcVideoCodecs=h264,hevc,av1"
        + "&audioLanguages=de,en";
    private HttpClient _admin = null!;

    public async Task InitializeAsync()
    {
        _admin = await factory.AdminAsync();
        await ViewerApi.ConfigureAsync(_admin, new { enabled = true });
    }

    public Task DisposeAsync()
    {
        _admin.Dispose();
        return Task.CompletedTask;
    }

    [Fact]
    public async Task ACachedListOf150Versions_AnswersWithoutASearch_AndQuickly()
    {
        var username = $"many-{Guid.NewGuid():N}"[..24];
        await ViewerApi.CreateAsync(_admin, new { username, password = Password });
        using var anon = factory.CreateClient();
        using var viewer = factory.Bearer(await ViewerApi.AccessTokenAsync(anon, username, Password));

        // Warms the pipeline (JIT, first search) so the first 150-version request measures the search itself.
        await TimedAsync(viewer, $"/api/v1/viewer/catalog/works/tmdb-movie-506/versions?{TvProfile}");
        var first = await TimedAsync(viewer, $"{Versions}?{TvProfile}");
        var searches = factory.Newznab.Searches;
        var warm = new List<double>();
        JsonElement body = default;
        for (var i = 0; i < 10; i++)
        {
            var (ms, json, _) = await TimedAsync(viewer, $"{Versions}?{TvProfile}");
            warm.Add(ms);
            body = json;
        }
        warm.Sort();
        var median = warm[warm.Count / 2];
        output.WriteLine($"versions={body.GetProperty("versions").GetArrayLength()} cold search={first.Ms:F1}ms warm median={median:F1}ms max={warm[^1]:F1}ms payload={first.Bytes / 1024.0:F1}KiB");

        Assert.Equal(searches, factory.Newznab.Searches);
        Assert.True(body.GetProperty("versions").GetArrayLength() >= 100);
        Assert.All(body.GetProperty("versions").EnumerateArray(), v => Assert.True(v.TryGetProperty("predictedMethod", out _)));
        // Generous for CI: a cached list is ranked and predicted in memory (single-digit ms locally).
        Assert.True(median < 250, $"warm median {median:F1}ms");
    }

    [Fact]
    public async Task SlowAndFailingIndexers_WithTwentyPages()
    {
        using var scenario = new VersionsSpeedFactory();
        using var admin = await scenario.AdminAsync();
        await ViewerApi.ConfigureAsync(admin, new { enabled = true });
        await ViewerApi.CreateAsync(admin, new { username = "speed-viewer", password = Password });
        using var anon = scenario.CreateClient();
        using var viewer = scenario.Bearer(await ViewerApi.AccessTokenAsync(anon, "speed-viewer", Password));
        await TimedAsync(viewer, "/api/v1/viewer/catalog/works/tmdb-movie-506/versions");

        async Task<JsonElement> Measure(string label)
        {
            var result = await TimedAsync(viewer, Versions);
            output.WriteLine($"{label}={result.Ms:F1}ms versions={result.Body.GetProperty("versions").GetArrayLength()} requests={scenario.Indexers.Requests}");
            return result.Body;
        }

        await Measure("cold");
        await Measure("repeat");
        await Task.Delay(TimeSpan.FromSeconds(2));
        await Measure("settled");
        scenario.Clock.Advance(TimeSpan.FromSeconds(100));
        await Measure("expired");
        await Task.Delay(TimeSpan.FromSeconds(2));
    }

    [Fact]
    public async Task SingleIndexer_WithEightHundredHitsAndOneRequestPerSecond()
    {
        using var scenario = new VersionsSpeedFactory(singleIndexer: true);
        using var admin = await scenario.AdminAsync();
        await ViewerApi.ConfigureAsync(admin, new { enabled = true });
        await ViewerApi.CreateAsync(admin, new { username = "speed-single", password = Password });
        using var anon = scenario.CreateClient();
        using var viewer = scenario.Bearer(await ViewerApi.AccessTokenAsync(anon, "speed-single", Password));

        var first = await TimedAsync(viewer, Versions);
        output.WriteLine($"single cold={first.Ms:F1}ms versions={first.Body.GetProperty("versions").GetArrayLength()} requests={scenario.Indexers.Requests}");
        await Task.Delay(TimeSpan.FromSeconds(2));
        var repeat = await TimedAsync(viewer, Versions);
        output.WriteLine($"single repeat={repeat.Ms:F1}ms versions={repeat.Body.GetProperty("versions").GetArrayLength()} requests={scenario.Indexers.Requests}");
    }

    private sealed class VersionsSpeedFactory(bool singleIndexer = false) : ViewerCatalogFactory
    {
        public SlowIndexers Indexers { get; } = new(singleIndexer);

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(singleIndexer
                ? new Dictionary<string, string?>
                {
                    ["Streamarr:ViewerVersionsMaxIndexerPages"] = "8",
                }
                : new Dictionary<string, string?>
            {
                ["Streamarr:ViewerVersionsSoftDeadlineSeconds"] = "1",
                ["Streamarr:ViewerVersionsMaxIndexerPages"] = "5",
                ["Streamarr:Indexers:1:Name"] = "slow",
                ["Streamarr:Indexers:1:BaseUrl"] = "https://slow.example",
                ["Streamarr:Indexers:1:ApiKey"] = IndexerKey,
                ["Streamarr:Indexers:2:Name"] = "failing",
                ["Streamarr:Indexers:2:BaseUrl"] = "https://failing.example",
                ["Streamarr:Indexers:2:ApiKey"] = IndexerKey,
            }));
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<INewznabClient>();
                services.AddSingleton<INewznabClient>(Indexers);
                if (singleIndexer)
                {
                    services.RemoveAll<IIndexerRateLimiter>();
                    services.AddSingleton<IIndexerRateLimiter>(_ => new IndexerRateLimiter(TimeSpan.FromSeconds(1), burst: 4));
                }
            });
        }
    }

    private sealed class SlowIndexers(bool singleIndexer) : INewznabClient
    {
        private int _requests;
        public int Requests => Volatile.Read(ref _requests);

        public Task<NewznabCapabilities> GetCapabilitiesAsync(IndexerConfig indexer, CancellationToken ct)
            => Task.FromResult(new NewznabCapabilities());

        public async Task<NewznabSearchResponse> SearchAsync(IndexerConfig indexer, NewznabQuery query, CancellationToken ct)
        {
            if (query.TmdbId != CatalogTmdbFake.ManyVersionsMovie)
                return new NewznabSearchResponse { Items = [], Total = 0 };
            Interlocked.Increment(ref _requests);
            if (indexer.Name == "failing")
                throw new HttpRequestException("Simulated indexer failure");

            var slow = indexer.Name == "slow";
            await Task.Delay(singleIndexer ? 100 : slow ? 1500 : 250, ct);
            var count = singleIndexer ? 100 : slow ? 1 : 7;
            var items = Enumerable.Range(query.Offset, count).Select(i => new NewznabItem
            {
                Guid = $"release-{i}",
                Title = $"Many.Versions.2023.{(slow ? "2160p" : "1080p")}.WEB-DL.DDP5.1.H.264-G{i}",
                SizeBytes = 4_000_000_000L + i,
                NzbUrl = $"https://nzb.catalog.example/release-{i}.nzb",
            }).ToArray();
            return new NewznabSearchResponse { Items = items, Total = singleIndexer ? 800 : slow ? 1 : 140 };
        }
    }

    private static async Task<(double Ms, JsonElement Body, long Bytes)> TimedAsync(HttpClient client, string path)
    {
        var watch = Stopwatch.StartNew();
        using var response = await client.GetAsync(path);
        var bytes = await response.Content.ReadAsByteArrayAsync();
        watch.Stop();
        Assert.True(response.StatusCode == HttpStatusCode.OK, $"{path}: {(int)response.StatusCode}");
        return (watch.Elapsed.TotalMilliseconds, JsonSerializer.Deserialize<JsonElement>(bytes), bytes.LongLength);
    }
}
