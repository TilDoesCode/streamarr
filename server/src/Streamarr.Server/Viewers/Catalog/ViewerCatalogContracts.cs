using Streamarr.Core.Tmdb;
using Streamarr.Server.Viewers.Artwork;

namespace Streamarr.Server.Viewers.Catalog;

/// <summary>A movie or series card for search results and home rows (TMDB data only, no availability).</summary>
public sealed record CatalogItemDto
{
    /// <summary><c>tmdb-movie-{id}</c> or <c>tmdb-tv-{id}</c>.</summary>
    public required string WorkId { get; init; }

    /// <summary>"movie" or "series".</summary>
    public required string MediaType { get; init; }

    public required int TmdbId { get; init; }
    public required string Title { get; init; }
    public string? OriginalTitle { get; init; }
    public int? Year { get; init; }
    public string? Overview { get; init; }
    public string? PosterUrl { get; init; }
    public ArtworkSizesDto? PosterSizes => ArtworkSizes.Poster(PosterUrl);
    public string? BackdropUrl { get; init; }
    public ArtworkSizesDto? BackdropSizes => ArtworkSizes.Backdrop(BackdropUrl);

    /// <summary>TMDB vote average (0–10).</summary>
    public float? VoteAverage { get; init; }

    /// <summary>Vivid accent from the artwork (<c>#RRGGBB</c>, at least 3:1 against <c>#0A0C12</c>); null until computed.</summary>
    public string? Tint { get; init; }

    /// <summary>Deep shade from the artwork (<c>#RRGGBB</c>, white text reaches 4.5:1 on it); null until computed.</summary>
    public string? Tint2 { get; init; }

    /// <summary>Bright colour of the backdrop behind the TV glass (<c>#RRGGBB</c>, 95th luminance percentile); null when unknown.</summary>
    public string? Highlight { get; init; }

    /// <summary>Best known version by quality (from the last version lookup); null when none is known yet.</summary>
    public CatalogSpecDto? Spec { get; init; }
}

public sealed record CatalogSearchResponse
{
    public required IReadOnlyList<CatalogItemDto> Items { get; init; }
}

/// <summary>One home row.</summary>
public sealed record CatalogRowDto
{
    /// <summary>Stable id: <c>trending-movies</c>, <c>trending-series</c>, <c>popular-movies</c>, <c>popular-series</c>.</summary>
    public required string Id { get; init; }

    /// <summary>"trending" or "popular".</summary>
    public required string Kind { get; init; }

    /// <summary>"movie" or "series".</summary>
    public required string MediaType { get; init; }

    public required IReadOnlyList<CatalogItemDto> Items { get; init; }
}

public sealed record CatalogDiscoverResponse
{
    /// <summary>Rows in display order; rows without any title the viewer may watch are omitted.</summary>
    public required IReadOnlyList<CatalogRowDto> Rows { get; init; }
}

/// <summary>One page of a Movies or Series library page.</summary>
public sealed record CatalogBrowseResponse
{
    /// <summary>"movie" or "series".</summary>
    public required string MediaType { get; init; }

    /// <summary>TMDB genre id the page is filtered by, or null for all genres.</summary>
    public int? Genre { get; init; }

    /// <summary>"popular", "top_rated" or "newest".</summary>
    public required string Sort { get; init; }

    /// <summary>1-based page number.</summary>
    public required int Page { get; init; }

    /// <summary>Pages TMDB has for this query (at most 500); the age gate may leave a page with fewer or no items.</summary>
    public required int TotalPages { get; init; }

    /// <summary>True while a later page exists; keep paging on this, not on the item count.</summary>
    public required bool HasMore { get; init; }

    /// <summary>Titles of this page the viewer may watch, in TMDB order.</summary>
    public required IReadOnlyList<CatalogItemDto> Items { get; init; }
}

/// <summary>A TMDB genre for the browse filter.</summary>
public sealed record CatalogGenreDto
{
    /// <summary>TMDB genre id (pass as <c>genre</c> to browse).</summary>
    public required int Id { get; init; }

    /// <summary>Genre name in the server's TMDB language.</summary>
    public required string Name { get; init; }
}

public sealed record CatalogGenresResponse
{
    /// <summary>"movie" or "series".</summary>
    public required string MediaType { get; init; }

    public required IReadOnlyList<CatalogGenreDto> Genres { get; init; }
}

public sealed record CatalogMovieResponse
{
    public required string WorkId { get; init; }
    public required int TmdbId { get; init; }
    public string? ImdbId { get; init; }
    public required string Title { get; init; }
    public string? OriginalTitle { get; init; }
    public int? Year { get; init; }
    public string? Overview { get; init; }
    public string? Tagline { get; init; }
    public IReadOnlyList<string> Genres { get; init; } = [];
    public int? RuntimeMinutes { get; init; }

    /// <summary>The TMDB certification the age gate uses (e.g. <c>PG-13</c>, <c>12</c>).</summary>
    public string? Certification { get; init; }

    public float? VoteAverage { get; init; }
    public string? PosterUrl { get; init; }
    public ArtworkSizesDto? PosterSizes => ArtworkSizes.Poster(PosterUrl);
    public string? BackdropUrl { get; init; }
    public ArtworkSizesDto? BackdropSizes => ArtworkSizes.Backdrop(BackdropUrl);
    public string? LogoUrl { get; init; }
    public string? TrailerUrl { get; init; }
    /// <summary>Vivid accent from the artwork (<c>#RRGGBB</c>, at least 3:1 against <c>#0A0C12</c>); null until computed.</summary>
    public string? Tint { get; init; }

    /// <summary>Deep shade from the artwork (<c>#RRGGBB</c>, white text reaches 4.5:1 on it); null until computed.</summary>
    public string? Tint2 { get; init; }

    /// <summary>Bright colour of the backdrop behind the TV glass (<c>#RRGGBB</c>, 95th luminance percentile); null when unknown.</summary>
    public string? Highlight { get; init; }
    public IReadOnlyList<TmdbPerson> People { get; init; } = [];
    public required WatchStateResponse Watch { get; init; }
    public required ContentAccessResponse Access { get; init; }
}

public sealed record CatalogSeriesResponse
{
    public required string WorkId { get; init; }
    public required int TmdbId { get; init; }
    public string? ImdbId { get; init; }
    public required string Title { get; init; }
    public string? OriginalTitle { get; init; }
    public int? Year { get; init; }
    public string? Overview { get; init; }
    public string? Tagline { get; init; }
    public IReadOnlyList<string> Genres { get; init; } = [];

    /// <summary>Typical episode runtime.</summary>
    public int? RuntimeMinutes { get; init; }

    public string? Certification { get; init; }
    public float? VoteAverage { get; init; }
    public string? PosterUrl { get; init; }
    public ArtworkSizesDto? PosterSizes => ArtworkSizes.Poster(PosterUrl);
    public string? BackdropUrl { get; init; }
    public ArtworkSizesDto? BackdropSizes => ArtworkSizes.Backdrop(BackdropUrl);
    public string? LogoUrl { get; init; }
    public string? TrailerUrl { get; init; }
    /// <summary>Vivid accent from the artwork (<c>#RRGGBB</c>, at least 3:1 against <c>#0A0C12</c>); null until computed.</summary>
    public string? Tint { get; init; }

    /// <summary>Deep shade from the artwork (<c>#RRGGBB</c>, white text reaches 4.5:1 on it); null until computed.</summary>
    public string? Tint2 { get; init; }

    /// <summary>Bright colour of the backdrop behind the TV glass (<c>#RRGGBB</c>, 95th luminance percentile); null when unknown.</summary>
    public string? Highlight { get; init; }
    public IReadOnlyList<TmdbPerson> People { get; init; } = [];

    /// <summary>Regular seasons (specials excluded).</summary>
    public int SeasonCount { get; init; }

    /// <summary>Episodes of the regular seasons as TMDB lists them (may include announced ones).</summary>
    public int EpisodeCount { get; init; }

    public required IReadOnlyList<CatalogSeasonSummaryDto> Seasons { get; init; }
    public required SeriesWatchSummaryDto Watch { get; init; }
    public required ContentAccessResponse Access { get; init; }
}

public sealed record CatalogSeasonSummaryDto
{
    /// <summary><c>tmdb-tv-{id}-s{nn}</c>.</summary>
    public required string WorkId { get; init; }

    /// <summary>0 = specials.</summary>
    public required int SeasonNumber { get; init; }

    public required string Title { get; init; }
    public string? Overview { get; init; }
    public string? AirDate { get; init; }
    public string? PosterUrl { get; init; }
    public ArtworkSizesDto? PosterSizes => ArtworkSizes.Poster(PosterUrl);
    public int EpisodeCount { get; init; }
    public int PlayedCount { get; init; }
    public int InProgressCount { get; init; }
}

/// <summary>The viewer's progress through a series.</summary>
public sealed record SeriesWatchSummaryDto
{
    public int PlayedEpisodes { get; init; }
    public int InProgressEpisodes { get; init; }

    /// <summary>Episodes of the regular seasons (same basis as <see cref="CatalogSeriesResponse.EpisodeCount"/>).</summary>
    public int TotalEpisodes { get; init; }

    /// <summary>What "play" should start; null when everything aired has been watched.</summary>
    public CatalogNextEpisodeDto? NextEpisode { get; init; }

    /// <summary>True when TMDB could not be asked for the next episode.</summary>
    public bool Incomplete { get; init; }
}

public sealed record CatalogNextEpisodeDto
{
    public required string WorkId { get; init; }
    public required int SeasonNumber { get; init; }
    public required int EpisodeNumber { get; init; }
    public string? Title { get; init; }
    public string? AirDate { get; init; }
    public string? StillUrl { get; init; }
    public ArtworkSizesDto? StillSizes => ArtworkSizes.Still(StillUrl);
    public int? RuntimeMinutes { get; init; }
    public long PositionTicks { get; init; }
    public long? DurationTicks { get; init; }

    /// <summary><c>resume</c> (in progress), <c>next</c> (after the furthest played) or <c>start</c> (nothing watched yet).</summary>
    public required string Reason { get; init; }

    /// <summary>False when the last version lookup found no playable version (show "not available yet"); true when one exists or no lookup ran yet (one is queued in the background).</summary>
    public bool Available { get; init; } = true;
}

public sealed record CatalogSeasonResponse
{
    public required string SeriesWorkId { get; init; }
    public required string SeriesTitle { get; init; }

    /// <summary><c>tmdb-tv-{id}-s{nn}</c>.</summary>
    public required string WorkId { get; init; }

    public required int TmdbId { get; init; }
    public required int SeasonNumber { get; init; }
    public required string Title { get; init; }
    public string? Overview { get; init; }
    public string? AirDate { get; init; }
    public string? PosterUrl { get; init; }
    public ArtworkSizesDto? PosterSizes => ArtworkSizes.Poster(PosterUrl);
    /// <summary>Vivid accent of the series (<c>#RRGGBB</c>, at least 3:1 against <c>#0A0C12</c>); null until computed.</summary>
    public string? Tint { get; init; }

    /// <summary>Deep shade of the series (<c>#RRGGBB</c>, white text reaches 4.5:1 on it); null until computed.</summary>
    public string? Tint2 { get; init; }

    /// <summary>Bright colour of the backdrop behind the TV glass (<c>#RRGGBB</c>, 95th luminance percentile); null when unknown.</summary>
    public string? Highlight { get; init; }
    public required IReadOnlyList<CatalogEpisodeDto> Episodes { get; init; }

    /// <summary>Present only with <c>?availability=true</c>.</summary>
    public CatalogAvailabilityDto? Availability { get; init; }
}

public sealed record CatalogEpisodeDto
{
    /// <summary><c>tmdb-tv-{id}-s{nn}e{nn}</c>.</summary>
    public required string WorkId { get; init; }

    public required int EpisodeNumber { get; init; }
    public required string Title { get; init; }
    public string? Overview { get; init; }
    public string? AirDate { get; init; }

    /// <summary>False for announced episodes whose air date is unknown or in the future.</summary>
    public bool Aired { get; init; }

    public int? RuntimeMinutes { get; init; }
    public string? StillUrl { get; init; }
    public ArtworkSizesDto? StillSizes => ArtworkSizes.Still(StillUrl);
    public float? VoteAverage { get; init; }
    public required WatchStateResponse Watch { get; init; }

    /// <summary>Playable versions (season packs included); null unless availability was requested and checked.</summary>
    public int? VersionCount { get; init; }

    /// <summary>Best known version by quality (from the last version lookup); null when none is known yet.</summary>
    public CatalogSpecDto? Spec { get; init; }
}

/// <summary>How fresh the version overlay is.</summary>
public sealed record CatalogAvailabilityDto
{
    public DateTimeOffset? CheckedAt { get; init; }
    public bool FromCache { get; init; }

    /// <summary>True when at least one indexer failed, so counts may be too low.</summary>
    public bool Incomplete { get; init; }

    /// <summary>Why the overlay is missing (<c>capacity_reached</c>, <c>search_temporarily_unavailable</c>); null on success.</summary>
    public string? Error { get; init; }
}

public sealed record CatalogVersionsResponse
{
    public required string WorkId { get; init; }

    /// <summary>"movie" or "episode".</summary>
    public required string MediaType { get; init; }

    /// <summary>Ranked best first; only versions the server would play (rejected and known-dead ones are left out).</summary>
    public required IReadOnlyList<VersionDto> Versions { get; init; }

    /// <summary>Longest advertised retention across enabled providers; null when unknown.</summary>
    public int? RetentionDays { get; init; }

    public required DateTimeOffset CheckedAt { get; init; }

    /// <summary>True when this list was not searched for this request (see <c>?refresh=true</c>).</summary>
    public bool FromCache { get; init; }

    /// <summary>True while the indexer search is running or when one or more requests failed.</summary>
    public bool Incomplete { get; init; }

    /// <summary>True when the list is past its freshness TTL but within its maximum cache age.</summary>
    public bool Stale { get; init; }

    /// <summary>Suggested delay before fetching versions again for a stale or incomplete list.</summary>
    public int? RetryAfterSeconds { get; init; }

    /// <summary>True when <c>cachedOnly=true</c> found no cached list: <c>versions</c> is empty and a background lookup is queued.</summary>
    public bool CacheMiss { get; init; }
}

/// <summary>One playable version, derived from the parsed release name plus server state; codes are lower-case, null = not stated.</summary>
public sealed record VersionDto
{
    public required string ReleaseId { get; init; }

    /// <summary>The raw release name.</summary>
    public required string Name { get; init; }

    /// <summary>Position in the default order, 1 = first: downloaded (<c>local=ready</c>) first, then by ranker score (viewer's audio languages) plus the series affinity, with a device profile re-scored by the picture the device shows without a transcode (higher resolution, HDR) and minus a penalty for how it plays (remux, VLC, transcode); unplayable last. Copies of one release (same name, another indexer or repost) are listed once.</summary>
    public required int Rank { get; init; }

    /// <summary>Position by ranker score (with the viewer's audio languages) alone, independent of the device (1 = best).</summary>
    public int QualityRank { get; init; }

    /// <summary>The version the server picks when the client does not choose one (rank 1); never set for a version the device cannot play.</summary>
    public bool Recommended { get; init; }

    /// <summary>Like the release the viewer last played of this series (same release, or the same group in the same resolution and HDR); ranked up for continuity.</summary>
    public bool Affinity { get; init; }

    /// <summary><c>2160p</c>, <c>1080p</c>, <c>720p</c>, <c>576p</c>, <c>540p</c>, <c>480p</c>, <c>360p</c> or <c>SD</c>.</summary>
    public string? Resolution { get; init; }

    /// <summary>e.g. <c>BluRay</c>, <c>Remux</c>, <c>WEB-DL</c>, <c>WEBRip</c>, <c>HDTV</c>, <c>DVD</c>.</summary>
    public string? Source { get; init; }

    /// <summary><c>h264</c>, <c>hevc</c>, <c>av1</c>, <c>vc1</c>, <c>mpeg2</c>, <c>xvid</c> or <c>divx</c>.</summary>
    public string? VideoCodec { get; init; }

    /// <summary>Stated in the name, or 10 when it names an HDR format (HDR needs at least 10 bits).</summary>
    public int? BitDepth { get; init; }

    /// <summary>Headline HDR format: <c>dolbyvision</c>, <c>hdr10plus</c>, <c>hdr10</c> or <c>hlg</c>; null = SDR or not stated.</summary>
    public string? Hdr { get; init; }

    /// <summary>Every HDR format named, headline first (Dolby Vision releases often carry an <c>hdr10</c> base layer).</summary>
    public IReadOnlyList<string> HdrFormats { get; init; } = [];

    /// <summary><c>truehd</c>, <c>dts-hd-ma</c>, <c>dts-hd</c>, <c>dts-x</c>, <c>dts-es</c>, <c>dts</c>, <c>eac3</c>, <c>ac3</c>, <c>flac</c>, <c>opus</c>, <c>aac</c>, <c>mp3</c> or <c>pcm</c>.</summary>
    public string? AudioCodec { get; init; }

    /// <summary>Layout such as <c>7.1</c>, <c>5.1</c>, <c>2.0</c>.</summary>
    public string? AudioChannels { get; init; }

    public bool Atmos { get; init; }

    /// <summary>Spoken languages (ISO 639-1) the name mentions.</summary>
    public IReadOnlyList<string> Languages { get; init; } = [];

    /// <summary>MULTi / dual-audio marker present.</summary>
    public bool MultiLanguage { get; init; }

    /// <summary><c>subbed</c>, <c>multi</c>, <c>hardcoded</c>; empty = the name says nothing about subtitles.</summary>
    public IReadOnlyList<string> SubtitleHints { get; init; } = [];

    /// <summary>Subtitle languages (ISO 639-1) the name mentions.</summary>
    public IReadOnlyList<string> SubtitleLanguages { get; init; } = [];

    public string? Edition { get; init; }
    public string? ReleaseGroup { get; init; }
    public bool Proper { get; init; }
    public bool Repack { get; init; }

    /// <summary>A whole-season release; <see cref="SizeBytes"/> is the full pack.</summary>
    public bool SeasonPack { get; init; }

    /// <summary>Size the indexer reports.</summary>
    public long SizeBytes { get; init; }

    /// <summary>Size ÷ TMDB runtime (per episode for season packs); null when the runtime is unknown.</summary>
    public int? EstimatedBitrateKbps { get; init; }

    /// <summary>Whole days since the release was posted; zero when the age is unknown.</summary>
    public int AgeDays { get; init; }

    /// <summary>Whether the age is known, including releases posted today.</summary>
    public bool AgeKnown { get; init; }

    /// <summary>Whether the known age exceeds the longest advertised retention of all enabled providers.</summary>
    public bool BeyondRetention { get; init; }

    /// <summary>The retention in days that the version exceeds; null without a warning.</summary>
    public int? RetentionDays { get; init; }

    /// <summary><c>unknown</c> (not checked yet), <c>ready</c> or <c>degraded</c> (last resolve found missing articles).</summary>
    public required string Health { get; init; }

    /// <summary><c>ready</c> or <c>downloading</c> when a pre-download of this version exists for the viewer; else null.</summary>
    public string? Local { get; init; }

    /// <summary>Prediction only (<c>direct</c>, <c>remux</c>, <c>transcode</c>, <c>unknown</c>; <c>vlc</c> when the request sent <c>vlcAvailable=true</c>) from the name and the sent device profile; the server decides at playback.</summary>
    public string? PredictedMethod { get; init; }

    /// <summary>Why, plus every assumption the prediction made (e.g. <c>container_assumed</c>).</summary>
    public IReadOnlyList<PredictionReasonDto>? PredictionReasons { get; init; }

    /// <summary>Video height this device would get (the source's, or a transcode's output); null without a prediction.</summary>
    public int? PredictedHeight { get; init; }

    /// <summary>Range this device would show: <c>sdr</c>, <c>hdr10</c>, <c>hlg</c> or <c>dolbyvision</c>; null without a prediction.</summary>
    public string? PredictedHdr { get; init; }

    /// <summary>
    /// Whether the bitrate fits the measured connection: <c>ok</c> (bitrate × 1.3 for peaks fits the slowest leg), <c>tight</c> (only the
    /// average fits), <c>tooHigh</c> (not even the average fits) or <c>unknown</c> (no bitrate estimate or no measured leg applies);
    /// null when neither the request (<c>measuredBandwidthKbps</c>) nor the server's Usenet test gave a measurement. Legs: this device ↔
    /// server (skipped when the server transcodes) and server ↔ Usenet (skipped for versions downloaded on the server).
    /// </summary>
    public string? BandwidthFit { get; init; }

    /// <summary>The slower leg that decided <see cref="BandwidthFit"/>: <c>device</c> or <c>usenet</c>.</summary>
    public string? BandwidthLeg { get; init; }

    /// <summary>Estimated bitrate × 1.3 (headroom for peaks).</summary>
    public int? BandwidthNeededKbps { get; init; }

    /// <summary>The measured bandwidth of <see cref="BandwidthLeg"/>.</summary>
    public int? BandwidthAvailableKbps { get; init; }

    /// <summary>The server would transcode for this device, so the device leg gets the transcode's bitrate and is not checked.</summary>
    public bool BandwidthViaTranscode { get; init; }
}

public sealed record PredictionReasonDto
{
    public required string Code { get; init; }
    public IReadOnlyDictionary<string, string>? Params { get; init; }
}
