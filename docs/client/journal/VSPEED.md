# VSPEED · Faster version lists

Status: in-progress

Measure slow and failing indexers, then reduce the wait to display movie and episode versions.

## Baseline and decisions

- Branched from `f2f14804` into `perf/versions-speed`. Traced one canonical Newznab query for a movie and one season-wide query for an episode, including season-pack and individual-episode matches. TMDB season and series lookups already run concurrently. No extra text-fallback or other-season query runs for one picker request.
- Ran the integration fixtures in `ViewerVersionsLatencyTests` against the original server assemblies. The 20-page scenario used 250 ms page latency, a second indexer at 1.5 s, and a third throwing immediately. The sole-indexer scenario used 800 hits at 100 ms per page with a 1 s refill interval. The tests time the authenticated endpoint through receipt of its response body.
- The viewer page and result budgets are 8 and 800 per indexer. The 20-page benchmark sets a five-page cap and a one-second soft deadline to exercise both mechanisms. Viewer searches share the version cache and bypass the general search result cache so a stale refresh consults the indexer again. Spec warm-up, the My List monitor, download selection and season availability use settled snapshots.
- Caps limits are reused for one hour after a connection test. There is no caps request on the picker path. A 429 observes Retry-After before entering a configurable single-request cooldown. Existing global concurrency still bounds all indexer HTTP in flight.
