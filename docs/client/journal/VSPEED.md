# VSPEED · Faster version lists

Status: partial

Measure slow and failing indexers, then reduce the wait to display movie and episode versions.

## Baseline and decisions

- Branched from `f2f14804` into `perf/versions-speed`. Traced one canonical Newznab query for a movie and one season-wide query for an episode, including season-pack and individual-episode matches. TMDB season and series lookups already run concurrently. No extra text-fallback or other-season query runs for one picker request.
- Ran the integration fixtures in `ViewerVersionsLatencyTests` against the original server assemblies. The 20-page scenario used 250 ms page latency, a second indexer at 1.5 s, and a third throwing immediately. The sole-indexer scenario used 800 hits at 100 ms per page with a 1 s refill interval. The tests time the authenticated endpoint through receipt of its response body.
- The viewer page and result budgets are 8 and 800 per indexer. The 20-page benchmark sets a five-page cap and a one-second soft deadline to exercise both mechanisms. Viewer searches share the version cache and bypass the general search result cache so a stale refresh consults the indexer again. Spec warm-up, the My List monitor, download selection and season availability use settled snapshots.
- Caps limits are reused for one hour after a connection test. There is no caps request on the picker path. A 429 observes Retry-After before entering a configurable single-request cooldown. Existing global concurrency still bounds all indexer HTTP in flight.

## Latency measurements

Run from `server/` with `dotnet test tests/Streamarr.Server.Tests --filter FullyQualifiedName~ViewerVersionsLatencyTests --logger 'console;verbosity=detailed'`. For the baseline, the same test workload ran against the pre-change server assemblies with the original strict interval. Milliseconds are wall-clock times for one run per path on the shared runner.

| Scenario | Main | VSPEED |
|---|---:|---:|
| Single indexer, first open | 9066.3 ms, 800 releases | 3865.9 ms, 600 ranked releases at the soft deadline |
| Single indexer, reopen after background search | 18.3 ms, 800 releases | 18.9 ms, 800 releases, still 8 page requests total |
| Slow + failing + 20-page indexer, first open | 5260.2 ms, 141 releases | 1065.1 ms, 35 releases |
| Slow + failing + 20-page indexer, immediate repeat | 5055.9 ms | 14.7 ms, no new search |
| Same, after the slow indexer finished | 5032.5 ms | 9.0 ms, 36 releases |
| Same, after advancing the cache clock 100 s | 5038.7 ms | 59.3 ms, 36 stale releases while the refresh begins |

The multi-indexer scenario reduces the settled candidate set by design. It requests up to five pages from the 20-page indexer and includes the slow indexer’s release once it arrives. The single-indexer case retains all 800 releases after the update. The client shares one delayed check across observers of an incomplete or stale query.

## Visual evidence

- `docs/client/screenshots/VSPEED/desktop-loading.png` and `desktop-loaded.png` show the same Sintel drawer before and after releasing a held versions request in Chromium with the local Dev World. Both drawer rectangles are x=907, y=0, width=533, height=900 at 1440×900. Argent’s screenshot-diff command does not support Chromium, so the comparison uses captured images and measured bounds.
- `docs/client/screenshots/VSPEED/phone-light-preference.png` shows the 390×844 mobile picker with the browser set to prefer light. The client forces the same dark theme in both OS preferences. Large evidence is desktop web. No native TV simulator or emulator was used.

## Changed areas and focused verification

- Core indexer search, Newznab capabilities and the per-indexer limiter. The complete Core suite passed all 544 tests, including ordered parallel merges, GUID dedupe, page-local retries, changing and bogus totals, cached capabilities, burst refill and 429 cooldown.
- Viewer version cache, search and season services, and optional catalog response fields. Passed the seven focused server tests for timings, cache expiry, cache-only lookups and settled playback recommendations. Those tests also passed during the full server run. The server solution builds.
- Viewer client queries, title navigation, and version lists. Cache-only prefetch uses the device profile when already known. Known unavailable episodes skip automatic version searches. The final screen and home card-action suites passed all 109 tests together. The focused title-open tests passed. Client typecheck and lint passed.
- `server/openapi/v1.json`, both generated `schema.d.ts` files, `docs/api.md` and `docs/configuration.md` were updated. The web typecheck and all 331 Vitest tests passed.

## Full runs and cleanup

Implementation and scoped verification are complete. Full-suite verification remains partial.

- `dotnet build Streamarr.sln --disable-build-servers -m:1` passed. The final `dotnet test Streamarr.sln --disable-build-servers -m:1 --logger 'console;verbosity=detailed' --blame-hang-timeout 3m --blame-hang-dump-type none` rebuilt the latest code and ran all four projects. Results were Core 544/544, Dev World 94/94, Usenet 255/256, and Server 2008/2030. The NNTP pool idle-revalidation failure passed on a focused rerun. Server failures occurred in tunnel shutdown, connection budgets, Usenet diagnostics, playback admission, transcoding, and remux integration. The transcode runs logged thread-pool starvation on the shared runner.
- On Node 24, `npm run typecheck` and `npm run lint` passed. Final `npx jest --maxWorkers=4 --testTimeout=25000 --forceExit` ran all 314 suites and reported 3201/3265 tests passing. One navigation test timed out, followed by failures across the rest of that screen suite. The final screen and home card-action suites passed all 109 tests when run serially. Both player render-loop tests also passed when rerun serially. The two remaining progress-sync fixtures use November 1 timestamps, which fall outside the 30-day queue retention window on this December 14 runner.
- Dev World on 39340, Expo on 39341, and Chromium CDP on 8083 were stopped. Temporary Dev World media cloned into this worktree and the Chromium profile were removed. The worktree remains on `perf/versions-speed` for integration.
