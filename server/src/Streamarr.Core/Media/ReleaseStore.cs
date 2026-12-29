namespace Streamarr.Core.Media;

/// <summary>A release known to the server, keyed to the work it belongs to.</summary>
public sealed record RegisteredRelease
{
    public required string WorkId { get; init; }
    public required Release Release { get; init; }
}

/// <summary>
/// Server-side registry mapping releaseId → owning work(s) + release (incl. its NZB location, which
/// never leaves the server). Populated by /search in M2; in M1 it is fed directly
/// by tests and tooling. /resolve looks releases up here (BRIEF §6.2).
/// </summary>
public interface IReleaseStore
{
    void Register(string workId, Release release);

    /// <summary>Atomically registers all work owners returned by one aggregation.</summary>
    void RegisterRange(IEnumerable<RegisteredRelease> releases);

    /// <summary>Registers the releases of a listed work the store does not hold (any more); known ones keep their registration.</summary>
    void EnsureRegistered(string workId, IEnumerable<Release> releases);

    /// <summary>Every release registered for a work, in no particular order.</summary>
    IReadOnlyList<RegisteredRelease> List(string workId);

    RegisteredRelease? Get(string releaseId, string? workId = null);

    /// <summary>Usable releases for one work in deterministic ranking order.</summary>
    IReadOnlyList<RegisteredRelease> FindUsable(string workId);

    /// <summary>Highest-ranked usable release currently registered for a work.</summary>
    RegisteredRelease? FindBest(string workId);

    /// <summary>
    /// The next-best ranked, non-rejected release of the same work — surfaced as
    /// <c>suggestedFallbackReleaseId</c> when a release resolves dead.
    /// </summary>
    RegisteredRelease? FindFallback(string workId, string excludeReleaseId);
}

/// <summary>Bounded by distinct releases; drops whole works, the longest unused first, and never one of the latest registration.</summary>
public sealed class InMemoryReleaseStore(
    IReleaseHealthCache? healthCache = null,
    int maxEntries = InMemoryReleaseStore.DefaultMaxEntries) : IReleaseStore
{
    public const int DefaultMaxEntries = 100_000;

    private readonly object _gate = new();
    private readonly Dictionary<string, LinkedListNode<WorkEntry>> _works = new(StringComparer.Ordinal);
    private readonly LinkedList<WorkEntry> _byLastUse = new();
    private readonly Dictionary<string, string[]> _ownersByRelease = new(StringComparer.Ordinal);

    public void Register(string workId, Release release)
        => RegisterRange([new RegisteredRelease { WorkId = workId, Release = release }]);

    public void RegisterRange(IEnumerable<RegisteredRelease> releases)
    {
        ArgumentNullException.ThrowIfNull(releases);
        var registrations = releases.ToArray();
        lock (_gate)
        {
            foreach (var registered in registrations)
                Add(registered);
            Trim(registrations.Select(registered => registered.WorkId).ToHashSet(StringComparer.Ordinal));
        }
    }

    public void EnsureRegistered(string workId, IEnumerable<Release> releases)
    {
        ArgumentNullException.ThrowIfNull(releases);
        var listed = releases.ToArray();
        lock (_gate)
        {
            var known = Use(workId)?.Releases;
            foreach (var release in listed)
            {
                if (known?.ContainsKey(release.ReleaseId) != true)
                    Add(new RegisteredRelease { WorkId = workId, Release = release });
            }
            Trim([workId]);
        }
    }

    public IReadOnlyList<RegisteredRelease> List(string workId)
    {
        lock (_gate)
            return Use(workId)?.Releases.Values.ToArray() ?? [];
    }

    public RegisteredRelease? Get(string releaseId, string? workId = null)
    {
        lock (_gate)
        {
            // Backward-compatible callers that do not know the work get a stable owner. New
            // hierarchy clients pass workId, which is required to disambiguate multi-episode
            // releases registered under more than one episode.
            var owner = string.IsNullOrWhiteSpace(workId)
                ? _ownersByRelease.GetValueOrDefault(releaseId)?.Min(StringComparer.Ordinal)
                : workId;
            return owner is null ? null : Use(owner)?.Releases.GetValueOrDefault(releaseId);
        }
    }

    public IReadOnlyList<RegisteredRelease> FindUsable(string workId)
        => List(workId)
            .Where(r => !r.Release.Rejected
                        && r.Release.Health != ReleaseHealth.Dead
                        && !(healthCache?.IsDead(r.Release.ReleaseId) ?? false))
            .OrderByDescending(r => r.Release.Score)
            .ThenBy(r => r.Release.Title, StringComparer.OrdinalIgnoreCase)
            .ThenBy(r => r.Release.Title, StringComparer.Ordinal)
            .ThenBy(r => r.Release.ReleaseId, StringComparer.Ordinal)
            .ToArray();

    public RegisteredRelease? FindFallback(string workId, string excludeReleaseId)
        => FindUsable(workId)
            .FirstOrDefault(r => !string.Equals(
                r.Release.ReleaseId,
                excludeReleaseId,
                StringComparison.Ordinal));

    public RegisteredRelease? FindBest(string workId)
        => FindUsable(workId).FirstOrDefault();

    private WorkEntry? Use(string workId)
    {
        if (!_works.TryGetValue(workId, out var node))
            return null;
        _byLastUse.Remove(node);
        _byLastUse.AddFirst(node);
        return node.Value;
    }

    private void Add(RegisteredRelease registered)
    {
        var workId = registered.WorkId;
        var releaseId = registered.Release.ReleaseId;
        var work = Use(workId) ?? (_works[workId] = _byLastUse.AddFirst(new WorkEntry(workId))).Value;
        if (work.Releases.TryAdd(releaseId, registered))
            _ownersByRelease[releaseId] = [.. _ownersByRelease.GetValueOrDefault(releaseId, []), workId];
        else
            work.Releases[releaseId] = registered;
    }

    private void Trim(HashSet<string> keep)
    {
        while (_ownersByRelease.Count > Math.Max(1, maxEntries)
               && _byLastUse.Last is { } oldest
               && !keep.Contains(oldest.Value.WorkId))
        {
            _byLastUse.Remove(oldest);
            _works.Remove(oldest.Value.WorkId);
            foreach (var releaseId in oldest.Value.Releases.Keys)
            {
                var owners = _ownersByRelease[releaseId].Where(owner => owner != oldest.Value.WorkId).ToArray();
                if (owners.Length == 0)
                    _ownersByRelease.Remove(releaseId);
                else
                    _ownersByRelease[releaseId] = owners;
            }
        }
    }

    private sealed record WorkEntry(string WorkId)
    {
        public Dictionary<string, RegisteredRelease> Releases { get; } = new(StringComparer.Ordinal);
    }
}
