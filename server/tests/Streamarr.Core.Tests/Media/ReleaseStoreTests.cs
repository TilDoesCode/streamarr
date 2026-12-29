using System.Security.Cryptography;
using System.Text;
using Streamarr.Core.Media;

namespace Streamarr.Core.Tests.Media;

public sealed class ReleaseStoreTests
{
    [Fact]
    public void FindUsableFiltersUnavailableReleasesAndUsesStableRankingOrder()
    {
        var health = new ReleaseHealthCache(TimeSpan.FromMinutes(30));
        var store = new InMemoryReleaseStore(health);
        store.Register("work", Release("z", "Zulu", 100));
        store.Register("work", Release("b", "Beta", 200));
        store.Register("work", Release("a", "alpha", 200));
        store.Register("work", Release("dead-field", "Aardvark", 1_000, health: ReleaseHealth.Dead));
        store.Register("work", Release("rejected", "Aardvark", 999, rejected: true));
        store.Register("work", Release("dead-cache", "Aardvark", 998));
        store.Register("other-work", Release("other", "Aardvark", 2_000));
        health.Record("dead-cache", ReleaseHealth.Dead);

        var usable = store.FindUsable("work");

        Assert.Equal(["a", "b", "z"], usable.Select(item => item.Release.ReleaseId));
        Assert.Equal("a", store.FindBest("work")!.Release.ReleaseId);
        Assert.Equal("b", store.FindFallback("work", "a")!.Release.ReleaseId);
    }

    [Fact]
    public void ReleaseIdBreaksOtherwiseIdenticalTies()
    {
        var store = new InMemoryReleaseStore();
        store.Register("work", Release("release-b", "Same.Title", 100));
        store.Register("work", Release("release-a", "Same.Title", 100));

        Assert.Equal(
            ["release-a", "release-b"],
            store.FindUsable("work").Select(item => item.Release.ReleaseId));
    }

    [Fact]
    public void AFreshList_StaysComplete_HoweverManyReleasesCameBefore()
    {
        var store = new InMemoryReleaseStore(maxEntries: 1_000);
        for (var work = 0; work < 200; work++)
        {
            store.RegisterRange(Hashed(work).Select(release => new RegisteredRelease { WorkId = $"work-{work}", Release = release }));

            for (var recent = Math.Max(0, work - 4); recent <= work; recent++)
                Assert.All(Hashed(recent), release => Assert.NotNull(store.Get(release.ReleaseId, $"work-{recent}")));
        }

        Assert.Empty(store.List("work-0"));

        static IEnumerable<Release> Hashed(int work) => Enumerable.Range(0, 200).Select(i => Release(
            Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{work}:{i}"))).ToLowerInvariant(), $"Title.{i}", i));
    }

    [Fact]
    public void AWorkInUse_OutlivesUnusedOnes_AndIsDroppedAsAWhole()
    {
        var store = new InMemoryReleaseStore(maxEntries: 4);
        Register(store, "played", "p1", "p2");
        Register(store, "forgotten", "f1", "f2");
        Assert.NotNull(store.Get("p1", "played"));

        Register(store, "new", "n1");

        Assert.Equal(["p1", "p2"], store.List("played").Select(r => r.Release.ReleaseId).Order());
        Assert.Empty(store.List("forgotten"));
        Assert.Null(store.Get("f1"));
        Assert.Null(store.Get("f2"));
    }

    [Fact]
    public void AListLargerThanTheBound_IsStillKeptWhole()
    {
        var store = new InMemoryReleaseStore(maxEntries: 2);
        Register(store, "old", "o1");

        store.RegisterRange(new[] { "a", "b", "c" }.Select(id => new RegisteredRelease { WorkId = "big", Release = Release(id, id, 1) }));

        Assert.Equal(3, store.List("big").Count);
        Assert.Empty(store.List("old"));
    }

    [Fact]
    public void EnsureRegistered_BringsMissingReleasesBack_AndKeepsKnownRegistrations()
    {
        var store = new InMemoryReleaseStore();
        store.Register("work", Release("known", "Known", 900));

        store.EnsureRegistered("work", [Release("known", "Known", 1), Release("missing", "Missing", 500)]);

        Assert.Equal(900, store.Get("known", "work")!.Release.Score);
        Assert.Equal(500, store.Get("missing", "work")!.Release.Score);
    }

    [Fact]
    public void ASeasonPack_StaysWithTheEpisodeInUse_WhenAnotherOneIsDropped()
    {
        var store = new InMemoryReleaseStore(maxEntries: 2);
        Register(store, "e01", "pack", "single");
        Register(store, "e02", "pack");

        Register(store, "other", "x");

        Assert.Null(store.Get("single"));
        Assert.Null(store.Get("pack", "e01"));
        Assert.Equal("e02", store.Get("pack")!.WorkId);
    }

    private static void Register(InMemoryReleaseStore store, string workId, params string[] releaseIds)
    {
        foreach (var id in releaseIds)
            store.Register(workId, Release(id, id, 1));
    }

    private static Release Release(
        string id,
        string title,
        int score,
        bool rejected = false,
        ReleaseHealth health = ReleaseHealth.Unknown)
        => new()
        {
            ReleaseId = id,
            Title = title,
            Indexer = "test",
            SizeBytes = 1_000,
            Score = score,
            Rejected = rejected,
            Health = health,
        };
}
