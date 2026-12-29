using Streamarr.Core.Media;
using Streamarr.Core.Tmdb;
using Streamarr.Server.Viewers.Watch;

namespace Streamarr.Server.Services;

/// <summary>Brings back releases a playback needs and the store does not hold (any more): from the cached NZB, else by searching the work.</summary>
public sealed class ReleaseRecovery(
    IReleaseStore releases,
    NzbCacheService nzbCache,
    SearchService search,
    TvCatalogService tv,
    SearchConcurrencyGate searchGate,
    ILogger<ReleaseRecovery> logger)
{
    /// <summary>The registration of a release that can be fetched right now, without asking the indexers.</summary>
    public async Task<RegisteredRelease?> FindLocalAsync(string releaseId, string? workId, CancellationToken ct)
    {
        var known = releases.Get(releaseId, workId);
        if (known is not null && !ReleaseRegistrationSerializer.IsCacheOnly(known))
            return known;

        if (await nzbCache.GetRegistrationsAsync(releaseId, ct) is not { } cached)
            return null;
        if (known is not null)
            return known;
        foreach (var registered in cached)
            releases.EnsureRegistered(registered.WorkId, [registered.Release]);
        return releases.Get(releaseId, workId);
    }

    /// <summary>Like <see cref="FindLocalAsync"/>, then by a new indexer search for the work (a full search gate throws).</summary>
    public async Task<RegisteredRelease?> FindAsync(string releaseId, string? workId, CancellationToken ct)
    {
        if (await FindLocalAsync(releaseId, workId, ct) is { } known)
            return known;
        if (WorkKey.TryParse(workId) is not { } work)
            return null;

        await SearchAsync(work, ct);
        var found = await FindLocalAsync(releaseId, workId, ct);
        logger.LogInformation(
            "Release {ReleaseId} of {WorkId} was not registered; searching the work again {Outcome}",
            releaseId, workId, found is null ? "did not list it" : "brought it back");
        return found;
    }

    /// <summary>The next usable release of a work; one known only from cached NZBs (after a restart) is searched before giving up.</summary>
    public async Task<RegisteredRelease?> FindFallbackAsync(string workId, string excludeReleaseId, CancellationToken ct)
    {
        if (releases.FindFallback(workId, excludeReleaseId) is { } known)
            return known;
        if (WorkKey.TryParse(workId) is not { } work || !releases.List(workId).All(ReleaseRegistrationSerializer.IsCacheOnly))
            return null;

        try
        {
            await SearchAsync(work, ct);
        }
        catch (ResourceCapacityException)
        {
            logger.LogInformation("No search slot is free to look for other releases of {WorkId}", workId);
        }
        return releases.FindFallback(workId, excludeReleaseId);
    }

    private async Task SearchAsync(WorkKey work, CancellationToken ct)
    {
        if (work is not ({ Kind: WorkKind.Movie, TmdbId: not null } or { Kind: WorkKind.Episode, TmdbId: not null, Season: not null }))
            return;

        // Indexer queries use the server's metadata language, never the viewer's.
        using var language = TmdbLanguage.Use(null);
        using var admission = await searchGate.TryEnterAsync(SearchOperation.ReleaseRecovery, ct)
            ?? throw new ResourceCapacityException("Search capacity is currently reached.");
        try
        {
            if (work.Kind == WorkKind.Movie)
                await search.SearchAsync(new SearchQuery { Q = string.Empty, Type = "movie", TmdbId = work.TmdbId }, admission.CancellationToken);
            else
                await tv.GetSeasonReleasesAsync(work.TmdbId!.Value, work.Season!.Value, profileId: null, admission.CancellationToken, includeRejected: true);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(e, "Searching {WorkId} for a missing release failed", work.WorkId);
        }
    }
}
