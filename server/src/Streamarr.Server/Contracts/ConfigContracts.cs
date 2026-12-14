using Streamarr.Core.Profiles;
using Streamarr.Server.Persistence.Entities;
using Streamarr.Server.Security;

namespace Streamarr.Server.Contracts;

/// <summary>Transactional priority order; every current row id must appear exactly once.</summary>
public sealed record ReorderRequest
{
    public required IReadOnlyList<string> Ids { get; init; }
}

/// <summary>Optional tuning for a real provider throughput test.</summary>
public sealed record ProviderSpeedTestRequest
{
    /// <summary>
    /// Recent article message-id (with or without angle brackets). When omitted, Streamarr
    /// discovers a suitable article through common binary test groups.
    /// </summary>
    public string? MessageId { get; init; }

    /// <summary>Measurement window in seconds (1-15). Defaults to 8.</summary>
    public int? DurationSeconds { get; init; }
}

// ---- Indexers -----------------------------------------------------------------------

/// <summary>Indexer as returned by the config API — the API key is masked, never plaintext.</summary>
public sealed record IndexerResponse
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string BaseUrl { get; init; }
    public string? ApiKey { get; init; }
    public bool HasApiKey { get; init; }
    public IReadOnlyList<int> Categories { get; init; } = [];

    /// <summary>Extra hostnames NZB downloads may use besides the BaseUrl host.</summary>
    public IReadOnlyList<string> AllowedDownloadHosts { get; init; } = [];

    public bool Enabled { get; init; }
    public int Priority { get; init; }

    /// <summary>Tunnel all requests of this indexer go through; null = direct (or the legacy indexer proxy).</summary>
    public string? TunnelId { get; init; }

    /// <summary>How requests leave the server right now; <c>usable: false</c> means searches and NZB downloads fail with "VPN down".</summary>
    public required RouteInfo Route { get; init; }

    public static IndexerResponse From(IndexerEntity e, RouteInfo route) => new()
    {
        Id = e.Id,
        Name = e.Name,
        BaseUrl = e.BaseUrl,
        ApiKey = SecretMasking.Masked(e.ApiKeyEncrypted),
        HasApiKey = !string.IsNullOrEmpty(e.ApiKeyEncrypted),
        Categories = Config.IndexerConfigService.ParseCategories(e.Categories),
        AllowedDownloadHosts = Config.IndexerConfigService.ParseHosts(e.AllowedDownloadHosts),
        Enabled = e.Enabled,
        Priority = e.Priority,
        TunnelId = e.TunnelId,
        Route = route,
    };
}

// ---- Providers ----------------------------------------------------------------------

/// <summary>Provider as returned by the config API — the password is masked, never plaintext.</summary>
public sealed record ProviderResponse
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string Host { get; init; }
    public int Port { get; init; }
    public bool UseSsl { get; init; }
    public string Username { get; init; } = string.Empty;
    public string? Password { get; init; }
    public bool HasPassword { get; init; }
    public int MaxConnections { get; init; }
    public int? RetentionDays { get; init; }
    public int Priority { get; init; }
    public bool Enabled { get; init; }
    public bool IsBackupOnly { get; init; }

    /// <summary>Tunnel all NNTP connections of this provider go through; null = direct.</summary>
    public string? TunnelId { get; init; }

    /// <summary>How connections leave the server right now; <c>usable: false</c> means every connection fails with "VPN down".</summary>
    public required RouteInfo Route { get; init; }

    public static ProviderResponse From(ProviderEntity e, RouteInfo route) => new()
    {
        Id = e.Id,
        Name = e.Name,
        Host = e.Host,
        Port = e.Port,
        UseSsl = e.UseSsl,
        Username = e.Username,
        Password = SecretMasking.Masked(e.PasswordEncrypted),
        HasPassword = !string.IsNullOrEmpty(e.PasswordEncrypted),
        MaxConnections = e.MaxConnections,
        RetentionDays = e.RetentionDays,
        Priority = e.Priority,
        Enabled = e.Enabled,
        IsBackupOnly = e.IsBackupOnly,
        TunnelId = e.TunnelId,
        Route = route,
    };
}

// ---- General config -----------------------------------------------------------------

/// <summary>General config as returned by the config API — the TMDB key is masked.</summary>
public sealed record GeneralConfigResponse
{
    public string? TmdbApiKey { get; init; }
    public bool HasTmdbApiKey { get; init; }
    /// <summary>The ISO 3166-1 alpha-2 country TMDB content is localised to; null when none is set.</summary>
    public string? TmdbRegion { get; init; }
    public int SessionTtlSeconds { get; init; }
    public int EphemeralCacheSizeMb { get; init; }
    public int SearchCacheTtlSeconds { get; init; }
    public int IndexerResultLimit { get; init; }
    public int SegmentCacheSizeMb { get; init; }
    public int ConnectionBudget { get; init; }
    public bool AddStreamarrBadge { get; init; }
    public bool AddReleaseScoreToName { get; init; }

    public static GeneralConfigResponse From(GeneralConfigEntity e, string? effectiveRegion) => new()
    {
        TmdbRegion = effectiveRegion,
        TmdbApiKey = SecretMasking.Masked(e.TmdbApiKeyEncrypted),
        HasTmdbApiKey = !string.IsNullOrEmpty(e.TmdbApiKeyEncrypted),
        SessionTtlSeconds = e.SessionTtlSeconds,
        EphemeralCacheSizeMb = e.EphemeralCacheSizeMb,
        SearchCacheTtlSeconds = e.SearchCacheTtlSeconds,
        IndexerResultLimit = e.IndexerResultLimit,
        SegmentCacheSizeMb = e.SegmentCacheSizeMb,
        ConnectionBudget = e.ConnectionBudget,
        AddStreamarrBadge = e.AddStreamarrBadge,
        AddReleaseScoreToName = e.AddReleaseScoreToName,
    };
}

// ---- API keys -----------------------------------------------------------------------

public sealed record ApiKeyResponse
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string Prefix { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? RevokedAt { get; init; }
    public bool Revoked { get; init; }

    public static ApiKeyResponse From(ApiKeyEntity e) => new()
    {
        Id = e.Id,
        Name = e.Name,
        Prefix = e.Prefix,
        CreatedAt = e.CreatedAt,
        RevokedAt = e.RevokedAt,
        Revoked = e.RevokedAt is not null,
    };
}

public sealed record CreateApiKeyRequest
{
    public required string Name { get; init; }
}

/// <summary>Returned once when a key is minted; carries the one-time plaintext token.</summary>
public sealed record CreatedApiKeyResponse
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string Token { get; init; }
}

// ---- Events -------------------------------------------------------------------------

/// <summary>POST /api/v1/events body (BRIEF §6.2).</summary>
public sealed record EventRequest
{
    public required string ReleaseId { get; init; }
    public string? WorkId { get; init; }
    public string? Title { get; init; }

    /// <summary>"start" | "progress" | "stop".</summary>
    public required string Event { get; init; }

    public long? PositionTicks { get; init; }

    /// <summary>Total playable duration reported by the front-end, in 100 ns ticks.</summary>
    public long? DurationTicks { get; init; }

    /// <summary>
    /// Opaque Core capability token attributed to this playback. It lets background work bind
    /// progress to the exact ephemeral file without guessing from release or user metadata.
    /// </summary>
    public string? SessionToken { get; init; }

    /// <summary>Originating front-end ("jellyfin" | "web" | …).</summary>
    public string? Source { get; init; }

    public string? PlaybackSessionId { get; init; }
    public string? ExternalUserId { get; init; }
    public string? ExternalUserName { get; init; }
    public string? DeviceName { get; init; }
}
