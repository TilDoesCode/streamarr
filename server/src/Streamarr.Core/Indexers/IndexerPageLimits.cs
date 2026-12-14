using Streamarr.Core.Providers;

namespace Streamarr.Core.Indexers;

/// <summary>Reuses page limits learned during indexer connection tests.</summary>
public sealed class IndexerPageLimits(TimeProvider time)
{
    private readonly Dictionary<string, Entry> _limits = new(StringComparer.Ordinal);

    public int? GetMax(IndexerConfig indexer)
    {
        lock (_limits)
            return _limits.TryGetValue(indexer.Id, out var entry)
                   && entry.BaseUrl == indexer.BaseUrl && entry.ExpiresAt > time.GetUtcNow()
                ? entry.Limit : null;
    }

    public void Record(IndexerConfig indexer, int? limit)
    {
        lock (_limits)
        {
            _limits.Remove(indexer.Id);
            if (limit is not > 0)
                return;
            if (_limits.Count >= 256)
                _limits.Remove(_limits.MinBy(pair => pair.Value.ExpiresAt).Key);
            _limits[indexer.Id] = new(indexer.BaseUrl, Math.Min(limit.Value, NewznabXmlParser.MaxItems), time.GetUtcNow().AddHours(1));
        }
    }

    private sealed record Entry(string BaseUrl, int Limit, DateTimeOffset ExpiresAt);
}
