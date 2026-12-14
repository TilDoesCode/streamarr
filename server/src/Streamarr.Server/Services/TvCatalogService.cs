using Streamarr.Core.Media;
using Streamarr.Core.Parser;
using Streamarr.Core.Profiles;
using Streamarr.Core.Search;
using Streamarr.Core.Tmdb;
using Streamarr.Server.Contracts;
using Streamarr.Server.Config;

namespace Streamarr.Server.Services;

/// <summary>
/// Lazy TV hierarchy orchestration. Searching is TMDB-only and capped; opening a series
/// loads season summaries; opening one season performs exactly one cached season-scoped
/// indexer fan-out and distributes its results over the canonical TMDB episode directory.
/// </summary>
public sealed class TvCatalogService(
    ITmdbClient tmdb,
    SearchService searchService,
    GeneralConfigService generalConfig,
    IReleaseStore releaseStore)
{
    public const int MaxSeriesCandidates = 3;

    public async Task<TvSeriesSearchResponse> SearchAsync(
        string query,
        int limit,
        CancellationToken cancellationToken)
    {
        var candidates = await tmdb.SearchCandidatesAsync(query, MediaType.Tv, cancellationToken);
        var addStreamarrBadge = (await generalConfig.GetAsync(cancellationToken)).AddStreamarrBadge;
        return new TvSeriesSearchResponse
        {
            Results = candidates
                .Where(candidate => candidate.MediaType == MediaType.Tv)
                .GroupBy(candidate => candidate.TmdbId)
                .Select(group => group.First())
                .Take(Math.Clamp(limit, 1, MaxSeriesCandidates))
                .Select(candidate => ToSeriesDto(candidate, seasons: null, addStreamarrBadge))
                .ToArray(),
        };
    }

    public async Task<TvSeriesDetailsResponse?> GetSeriesAsync(
        int tmdbId,
        CancellationToken cancellationToken)
    {
        var catalog = await tmdb.GetTvSeriesCatalogAsync(tmdbId, cancellationToken);
        if (catalog is null)
            return null;
        var addStreamarrBadge = (await generalConfig.GetAsync(cancellationToken)).AddStreamarrBadge;
        return ToSeriesDetails(catalog, addStreamarrBadge);
    }

    public async Task<TvSeasonDetailsResponse?> GetSeasonAsync(
        int tmdbId,
        int seasonNumber,
        string? profileId,
        CancellationToken cancellationToken,
        QualityProfile? profile = null)
    {
        var overlay = await GetSeasonReleasesAsync(tmdbId, seasonNumber, profileId, cancellationToken, profile);
        if (overlay is null)
            return null;
        var config = await generalConfig.GetAsync(cancellationToken);
        var addStreamarrBadge = config.AddStreamarrBadge;
        var addReleaseScoreToName = config.AddReleaseScoreToName;
        var seriesCatalog = overlay.Series;
        var seasonCatalog = overlay.Season;

        var seasonSummary = seriesCatalog.Seasons
            .FirstOrDefault(season => season.SeasonNumber == seasonNumber)
            ?? new TmdbSeasonSummary
            {
                SeasonNumber = seasonNumber,
                Title = seasonCatalog.Title,
                Overview = seasonCatalog.Overview,
                AirDate = seasonCatalog.AirDate,
                PosterUrl = seasonCatalog.PosterUrl,
                EpisodeCount = seasonCatalog.Episodes.Count,
            };

        return new TvSeasonDetailsResponse
        {
            Series = ToSeriesDto(seriesCatalog.Series, seriesCatalog.Seasons, addStreamarrBadge),
            Season = ToSeasonDto(tmdbId, seasonSummary),
            Episodes = seasonCatalog.Episodes.Select(episode => new TvEpisodeDto
            {
                WorkId = EpisodeWorkId(tmdbId, seasonNumber, episode.EpisodeNumber),
                MediaType = "episode",
                TmdbId = tmdbId,
                SeriesTitle = seriesCatalog.Series.Title,
                SeasonNumber = seasonNumber,
                EpisodeNumber = episode.EpisodeNumber,
                Title = episode.Title,
                Overview = episode.Overview,
                AirDate = episode.AirDate,
                RuntimeMinutes = episode.RuntimeMinutes ?? seriesCatalog.Series.RuntimeMinutes,
                StillUrl = episode.StillUrl,
                CommunityRating = episode.CommunityRating,
                People = episode.People,
                AddStreamarrBadge = addStreamarrBadge,
                Releases = overlay.EpisodeReleases.GetValueOrDefault(episode.EpisodeNumber, [])
                    .Select(release => ToReleaseDto(release, addReleaseScoreToName))
                    .ToArray(),
            }).ToArray(),
            Indexers = overlay.Outcomes.Select(ToDiagnosticDto).ToArray(),
        };
    }

    /// <summary>Accepted releases per canonical episode from one season fan-out; season packs are merged in and registered per episode.</summary>
    /// <remarks><paramref name="profile"/> ranks instead of <paramref name="profileId"/>; <paramref name="includeRejected"/> keeps rejected releases (flagged) so a caller can re-rank them with another profile.</remarks>
    public async Task<SeasonReleaseOverlay?> GetSeasonReleasesAsync(
        int tmdbId,
        int seasonNumber,
        string? profileId,
        CancellationToken cancellationToken,
        QualityProfile? profile = null,
        bool includeRejected = false,
        ViewerSearchWindow? window = null,
        Action<SeasonReleaseOverlay>? publish = null)
    {
        var seriesTask = tmdb.GetTvSeriesCatalogAsync(tmdbId, cancellationToken);
        var seasonTask = tmdb.GetTvSeasonCatalogAsync(tmdbId, seasonNumber, cancellationToken);
        await Task.WhenAll(seriesTask, seasonTask);

        var seriesCatalog = await seriesTask;
        var seasonCatalog = await seasonTask;
        if (seriesCatalog is null || seasonCatalog is null)
            return null;

        var aggregation = await searchService.SearchAsync(
            new SearchQuery
            {
                Q = seriesCatalog.Series.Title,
                Type = "tv",
                Season = seasonNumber,
                TmdbId = tmdbId,
                ProfileId = profileId,
                DraftProfile = profile,
                ResolvedTarget = seriesCatalog.Series,
            },
            cancellationToken,
            window,
            publish is null ? null : snapshot => publish(BuildOverlay(snapshot)));
        return BuildOverlay(aggregation);

        SeasonReleaseOverlay BuildOverlay(SearchAggregation result)
        {
            var availableByEpisode = result.Works
                .Where(work => work.MediaType == MediaType.Tv
                               && work.TmdbId == tmdbId
                               && work.Season == seasonNumber
                               && work.Episode is not null)
                .GroupBy(work => work.Episode!.Value)
                .ToDictionary(
                    group => group.Key,
                    group => group
                        .SelectMany(work => work.Releases)
                        .Where(release => includeRejected || !release.Rejected)
                        .GroupBy(release => release.ReleaseId, StringComparer.Ordinal)
                        .Select(releases => releases.First())
                        .OrderByDescending(release => release.Score)
                        .ThenBy(release => release.Title, StringComparer.OrdinalIgnoreCase)
                        .ToArray());

            // Season packs surface as season-level works (Episode == null). They are playable
            // for every canonical episode: overlay them onto each episode's release list and
            // register the release under each episode work, so a later /resolve with that
            // workId can select the episode's payload inside the pack.
            var packReleases = SeasonPackReleases(result.Works, tmdbId, seasonNumber, includeRejected);
            if (packReleases.Count > 0)
            {
                releaseStore.RegisterRange(seasonCatalog.Episodes
                    .SelectMany(episode => packReleases.Select(release => new RegisteredRelease
                    {
                        WorkId = EpisodeWorkId(tmdbId, seasonNumber, episode.EpisodeNumber),
                        Release = release,
                    })));
            }

            return new SeasonReleaseOverlay(
                seriesCatalog,
                seasonCatalog,
                seasonCatalog.Episodes
                    .GroupBy(episode => episode.EpisodeNumber)
                    .ToDictionary(
                        group => group.Key,
                        group => (IReadOnlyList<Release>)MergeEpisodeReleases(
                            availableByEpisode.GetValueOrDefault(group.Key, []),
                            packReleases).ToArray()),
                packReleases.Select(release => release.ReleaseId).ToHashSet(StringComparer.Ordinal),
                result.Outcomes);
        }
    }

    private static TvSeriesDetailsResponse ToSeriesDetails(
        TmdbTvSeriesCatalog catalog,
        bool addStreamarrBadge) => new()
    {
        Series = ToSeriesDto(catalog.Series, catalog.Seasons, addStreamarrBadge),
        Seasons = catalog.Seasons.Select(season => ToSeasonDto(catalog.Series.TmdbId, season)).ToArray(),
    };

    private static TvSeriesDto ToSeriesDto(
        TmdbMatch series,
        IReadOnlyList<TmdbSeasonSummary>? seasons,
        bool addStreamarrBadge) => new()
    {
        WorkId = SeriesWorkId(series.TmdbId),
        MediaType = "series",
        Title = series.Title,
        Year = series.Year,
        TmdbId = series.TmdbId,
        ImdbId = series.ImdbId,
        Overview = series.Overview,
        PosterUrl = series.PosterUrl,
        BackdropUrl = series.BackdropUrl,
        RuntimeMinutes = series.RuntimeMinutes,
        SeasonCount = seasons?.Count(season => season.SeasonNumber > 0),
        EpisodeCount = seasons?.Sum(season => season.EpisodeCount),
        OriginalTitle = series.OriginalTitle,
        Tagline = series.Tagline,
        OfficialRating = series.OfficialRating,
        CommunityRating = series.CommunityRating,
        Genres = series.Genres,
        Studios = series.Studios,
        ProductionLocations = series.ProductionLocations,
        People = series.People,
        TrailerUrl = series.TrailerUrl,
        AddStreamarrBadge = addStreamarrBadge,
    };

    private static TvSeasonDto ToSeasonDto(int tmdbId, TmdbSeasonSummary season) => new()
    {
        WorkId = SeasonWorkId(tmdbId, season.SeasonNumber),
        MediaType = "season",
        TmdbId = tmdbId,
        SeasonNumber = season.SeasonNumber,
        Title = season.Title,
        Overview = season.Overview,
        AirDate = season.AirDate,
        PosterUrl = season.PosterUrl,
        EpisodeCount = season.EpisodeCount,
    };

    private static ReleaseDto ToReleaseDto(Release release, bool addScoreToName) => new()
    {
        ReleaseId = release.ReleaseId,
        Title = release.Title,
        Indexer = release.Indexer,
        SizeBytes = release.SizeBytes,
        Quality = new QualityDto
        {
            Resolution = release.Quality.Resolution,
            Source = release.Quality.Source,
            Codec = release.Quality.Codec,
            Hdr = release.Quality.Hdr,
            Audio = release.Quality.Audio,
            Edition = release.Quality.Edition,
            Proper = release.Quality.Proper,
            Repack = release.Quality.Repack,
        },
        Languages = release.Languages,
        ReleaseGroup = release.ReleaseGroup,
        AgeDays = release.AgeDays,
        Grabs = release.Grabs,
        Score = release.Score,
        AddScoreToName = addScoreToName,
        Rejected = release.Rejected,
        RejectionReasons = release.RejectionReasons,
        Health = release.Health.ToString().ToLowerInvariant(),
    };

    private static IndexerDiagnosticDto ToDiagnosticDto(Streamarr.Core.Indexers.IndexerOutcome outcome) => new()
    {
        IndexerId = outcome.IndexerId,
        IndexerName = outcome.IndexerName,
        Status = outcome.Status.ToString().ToLowerInvariant(),
        ItemCount = outcome.ItemCount,
        TotalCount = outcome.TotalCount,
        ElapsedMs = outcome.Elapsed.TotalMilliseconds,
        Error = outcome.Error,
    };

    /// <summary>
    /// The accepted season-pack releases among a season search's works: season-level TV
    /// works (Episode == null) of this season whose release names parse as packs. The
    /// parse check keeps unrelated episode-less buckets (e.g. a movie caught by a TV
    /// query) from being overlaid onto every episode.
    /// </summary>
    internal static IReadOnlyList<Release> SeasonPackReleases(
        IReadOnlyList<Work> works,
        int tmdbId,
        int seasonNumber,
        bool includeRejected = false)
        => works
            .Where(work => work.MediaType == MediaType.Tv
                           && work.TmdbId == tmdbId
                           && work.Season == seasonNumber
                           && work.Episode is null)
            .SelectMany(work => work.Releases)
            .Where(release => includeRejected || !release.Rejected)
            .Where(release => ReleaseParser.Parse(release.Title).SeasonPack)
            .GroupBy(release => release.ReleaseId, StringComparer.Ordinal)
            .Select(group => group.First())
            .ToArray();

    /// <summary>Episode-specific releases first-class, packs merged in, ranked together.</summary>
    internal static IEnumerable<Release> MergeEpisodeReleases(
        IReadOnlyList<Release> episodeReleases,
        IReadOnlyList<Release> packReleases)
    {
        var seen = episodeReleases.Select(release => release.ReleaseId)
            .ToHashSet(StringComparer.Ordinal);
        return episodeReleases
            .Concat(packReleases.Where(release => seen.Add(release.ReleaseId)))
            .OrderByDescending(release => release.Score)
            .ThenBy(release => release.Title, StringComparer.OrdinalIgnoreCase);
    }

    public static string SeriesWorkId(int tmdbId) => $"tmdb-tv-{tmdbId}";

    public static string SeasonWorkId(int tmdbId, int seasonNumber)
        => $"tmdb-tv-{tmdbId}-s{seasonNumber:D2}";

    public static string EpisodeWorkId(int tmdbId, int seasonNumber, int episodeNumber)
        => $"tmdb-tv-{tmdbId}-s{seasonNumber:D2}e{episodeNumber:D2}";
}

/// <summary>One season's canonical TMDB directory with ranked, accepted releases per episode number.</summary>
public sealed record SeasonReleaseOverlay(
    TmdbTvSeriesCatalog Series,
    TmdbTvSeasonCatalog Season,
    IReadOnlyDictionary<int, IReadOnlyList<Release>> EpisodeReleases,
    IReadOnlySet<string> SeasonPackReleaseIds,
    IReadOnlyList<Streamarr.Core.Indexers.IndexerOutcome> Outcomes);
