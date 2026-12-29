using Microsoft.Extensions.DependencyInjection;
using Streamarr.Core.Media;
using Streamarr.Server.Services;
using Streamarr.Server.Tests.Viewers;

namespace Streamarr.Server.Tests.Services;

/// <summary>Releases a playback needs come back from the cached NZB or a new search of the work (the path of /resolve and the Jellyfin plugin).</summary>
public sealed class ReleaseRecoveryTests(ViewerCatalogFactory factory) : IClassFixture<ViewerCatalogFactory>
{
    private const string Movie = "tmdb-movie-501";
    private const string Episode = "tmdb-tv-600-s01e03";

    private IReleaseStore Store => factory.Services.GetRequiredService<IReleaseStore>();
    private ReleaseRecovery Recovery => factory.Services.GetRequiredService<ReleaseRecovery>();

    private async Task<Release> SearchedAsync(string workId)
    {
        await Recovery.FindAsync("rel-nowhere", workId, default);
        return Store.FindBest(workId)!.Release;
    }

    private async Task CacheNzbAsync(string workId, Release release)
        => await factory.Services.GetRequiredService<NzbCacheService>().GetOrCreateAsync(
            new NzbCacheDescriptor(release.ReleaseId, workId, release.Title, release.Indexer, release.SizeBytes,
                ReleaseRegistrationSerializer.Serialize(new RegisteredRelease { WorkId = workId, Release = release })),
            _ => Task.FromResult("""
                <?xml version="1.0" encoding="utf-8"?>
                <nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file subject="&quot;movie.mkv&quot; yEnc (1/1)"><segments><segment bytes="100" number="1">one@test</segment></segments></file></nzb>
                """u8.ToArray()),
            default);

    private static Release CachedOnly(string id) => new()
    {
        ReleaseId = id, Title = "Catalog.Movie.2021.1080p.BluRay.x264-OLD", Indexer = "indexer", SizeBytes = 1_000, Score = 1, NzbUrl = $"cache://{id}",
    };

    [Theory]
    [InlineData(Movie)]
    [InlineData(Episode)]
    public async Task AForgottenRelease_IsFoundAgain_BySearchingItsWork(string workId)
    {
        var release = await SearchedAsync(workId);
        Store.ForgetEverything();
        Assert.Null(Store.Get(release.ReleaseId, workId));

        var found = await Recovery.FindAsync(release.ReleaseId, workId, default);

        Assert.Equal(release.NzbUrl, found?.Release.NzbUrl);
        Assert.NotEmpty(Store.FindUsable(workId));
    }

    [Fact]
    public async Task AForgottenRelease_WithACachedNzb_NeedsNoSearch()
    {
        await CacheNzbAsync(Movie, CachedOnly("rel-cached"));
        Store.ForgetEverything();
        var searches = factory.Newznab.Searches;

        var found = await Recovery.FindAsync("rel-cached", Movie, default);

        Assert.Equal("rel-cached", found?.Release.ReleaseId);
        Assert.Equal(searches, factory.Newznab.Searches);
    }

    [Fact]
    public async Task ACachedOnlyRelease_WhoseNzbWasRemoved_IsSearchedAgain()
    {
        var release = await SearchedAsync(Movie);
        Store.Register(Movie, release with { NzbUrl = $"cache://{release.ReleaseId}" });

        var found = await Recovery.FindAsync(release.ReleaseId, Movie, default);

        Assert.Equal(release.NzbUrl, found?.Release.NzbUrl);
    }

    [Fact]
    public async Task ADeadRelease_KnownOnlyFromTheNzbCache_GetsTheOtherReleasesOfItsWork()
    {
        Store.ForgetEverything();
        Store.Register(Movie, CachedOnly("rel-after-restart"));

        var fallback = await Recovery.FindFallbackAsync(Movie, "rel-after-restart", default);

        Assert.StartsWith("https://", fallback?.Release.NzbUrl);
    }

    [Fact]
    public async Task ASearchedWork_WithoutAnotherRelease_IsNotSearchedAgain()
    {
        const string single = "tmdb-movie-888";
        Store.Register(single, CachedOnly("rel-single") with { NzbUrl = "https://nzb.catalog.example/single.nzb" });
        var searches = factory.Newznab.Searches;

        Assert.Null(await Recovery.FindFallbackAsync(single, "rel-single", default));
        Assert.Equal(searches, factory.Newznab.Searches);
    }

    [Fact]
    public async Task AnUnknownRelease_StaysUnknown()
    {
        Assert.Null(await Recovery.FindAsync("rel-nowhere", Movie, default));
        Assert.Null(await Recovery.FindAsync("rel-nowhere", null, default));
        Assert.Null(await Recovery.FindAsync("rel-nowhere", "unmatched-movie-something", default));
    }
}
