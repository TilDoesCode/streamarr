# EPSTABLE — stable series detail layout when switching episodes

Status: done

Intent: switching episodes (TV D-pad, phone/tablet episode list, seasons, aired vs not-aired,
with/without overview, long/short titles, resume/download/version states) must not move
anything except content inside fixed slots. Worktree `streamarr-worktrees/episode-stable`,
branch `fix/episode-layout-stable`. Ports: Dev World 39360, Expo web 39361, Metro 8085.

## Log
- Fixture: The Lighthouse Logs gets a varied Season 2 (long/short titles, long/no/short overview, no versions,
  two not-aired episodes, one without air date). Watch state for anna set via `POST /viewer/watch/progress`
  (S2E1 40 %, S2E3 70 %) — not seeded, the harness starts fresh each boot.
- Dev World from the tree: `scripts/devworld.sh start 39360 --tree` failed here (`nohup: can't detach from console`
  in the agent shell); ran the built dll directly with `DEVWORLD_PORT=39360 DEVWORLD_CACHE_DIR=<main cache>`.
- Chromium: port 9222 belongs to another session; started my own headless Chrome for Testing via Argent
  `boot-device` (electronAppPath) on CDP port 8085 (my Metro port, unused since web needs no Metro),
  `--window-size=1920,1280` gives a 1920×1080 viewport in headless=new.
- BEFORE (web 1920×1080, positions top/height px, clicking S2 E1..E6): stage pill top 349 → 480 → 443 → 419 → 448
  → 555; action row 619 for aired, 694 for not-aired (chip block removed); heading 92 vs 46 px; overview
  72/–/24/48 px. Everything above the buttons moves on every switch.

## Decisions
- **Bühne (TV, web, tablet), series only** (`heading` set; the movie Bühne is unchanged): fixed slots from
  `screens/detail/stage-slots.ts` — heading 2 × 64 pt (bottom-aligned, ellipsis), facts/status row one 33.6 pt line
  (`nowrap`, `overflow: hidden`, facts text shrinks), overview slot 3 lines (`minHeight`). The `onTextLayout`
  feedback loop (2-line title → 2-line overview, one frame late) is gone; the stage now always has the old
  2-line-title height plus one overview line (≈ 34 pt more than before for long titles, checked to fit at 1080p).
- **Download card** moved out of the facts row into the overview slot (`card` prop): the overview keeps the
  lines left under it (`overviewLinesBeside`, measured card height, change stays inside the slot). A card taller
  than three lines (failed download with a long reason) grows the slot (`minHeight`) instead of overlapping the
  buttons — rare, and better than clipping its controls.
- **Chip block always present** on the series stage: not-aired episodes show `ChipsNote` ("Versions appear here once
  the episode has aired." / "Versionen erscheinen hier, sobald die Folge ausgestrahlt wurde.") at the chip row;
  a season without episodes keeps an empty block of the same height. Copy fade (`useCopyFade`) unchanged.
- **Phone hero**: status block `minHeight` = episode line + resume row (`phoneStatusMinHeight`); while a deep-linked
  season loads, a busy stand-in for Play and the version skeleton keep the places (was: nothing). Version card:
  skeleton, empty and loaded states share the card's rows (`phoneVersionRows`, `phoneVersionCardHeight`, incl. the
  glass hairline). Spec-note line kept when a version card exists; facts row as tall as a spec label.
- **Phone Start over** is now a round icon button beside Play (one row, `minHeight` = glass button) instead of a
  second full-width button, so resume vs. fresh no longer changes the hero height (also on the movie phone detail,
  same component). Accessible name unchanged ("Start over"), testIDs unchanged.
- The client has no light theme (dark-only Aurora/Streamybox), so screenshots are dark only.
- "About the series" fit (`stage-info-fit.ts`) untouched: the info column is bottom-anchored to the same row, and the
  web sweep shows `detail-info` at 380/288 px for every episode.

## Verification
- Web 1920×1080 (Chromium headless via Argent, CDP 8085), clicking S2 E1→E6→E1, positions top/height px:
  before: pill 349/480/443/419/448/555, actions 619 or 694; after: pill 348, heading slot 383/92, facts 488/24,
  overview slot 525/73, actions 619/48, chip block 667/75 for **every** episode (incl. not-aired E5/E6).
- Tablet portrait 820×1180 (narrow Bühne, info button): identical positions for E1–E6 (pill 448, actions 719).
- Phone 500×844 (headless minimum width), deep link S2E4 (no versions) ↔ season switch to "Up next S2E3"
  (resume) ↔ back; S2E2 (fresh) ↔ S2E3: before, status 21↔41 px, versions 25↔92, overview jumped 633↔781;
  after, status 522/41, Play row 580, version section 645/100, overview 757 for all states.
- Overlay diffs (red = only first, cyan = only second, grey = identical; yellow box = changed region):
  `web-1080p-overlay-{before,after}-e1-e2.png`, `phone-overlay-{before,after}.png`. Argent `screenshot-diff` is not
  supported on Chromium targets, so the overlays come from a small PIL script.
- Not run natively (TV/Android/iOS): no own emulator booted (machine load avg 60–90 from the parallel agents);
  layout is plain flexbox with fixed heights, the same code paths as web. `pending-native`.

- Client: `npm run typecheck` ✓, `npm run lint` ✓, new `stage-slots.test.ts` (12) ✓; detail/browse/downloads/screens
  suites 376/376 ✓ (`--testTimeout=30000`). Full `npx jest --maxWorkers=4`: 3183 passed, 92 failed in 12 suites at
  load avg 60–90; re-run of those suites with a longer timeout: all pass except `connectivity/__tests__/progress-sync.test.tsx`
  and `player/__tests__/progress-sync.test.ts`, which hard-code `2026-11-01` reports that are now older than the
  30-day retention (pre-existing date time bomb, files untouched here).
- Server: `dotnet build Streamarr.sln` ✓ (0 errors); `Streamarr.DevWorld.Tests` 94/94 ✓ (artwork count updated for the
  6 new stills); Core 535/535 ✓, Usenet 256/256 ✓; Server.Tests 2013/2026 — the 13 failures are ffmpeg integration
  tests (`Error opening output file -` with the host's ffmpeg 9.0.2), unrelated to the fixture change.

## Screenshots (docs/client/screenshots/EPSTABLE/)
web-1080p-before-tv-e1/e2/e6, web-1080p-after-tv-e1/e2/e5, web-1080p-overlay-before-e1-e2, web-1080p-overlay-after-e1-e2,
tablet-portrait-after-e1, phone-before-s2e4, phone-before-next-s2e3, phone-after-s2e4, phone-after-s2e2,
phone-after-next-s2e3, phone-overlay-before, phone-overlay-after.

## Files
- client: `screens/detail/stage-slots.ts` (+ test), `large-detail.tsx`, `series-stage.tsx`, `series-screen.tsx`,
  `phone-detail.tsx`, `browse/version-chips.tsx` (`ChipsNote`), `browse/version-summary.tsx`,
  `browse/title-actions.tsx`, locales de/en (`versions.chips.notAired`), `__tests__/screens.test.tsx`.
- server (test data only): `tests/Streamarr.DevWorld/fixtures/catalog.json` — The Lighthouse Logs Season 2.

## Open issues / follow-ups
- Dev World snapshot not republished (client agents must not publish); the new Season 2 appears after the next
  `scripts/devworld.sh publish` by a backend task. Watch state (resume points) is not seeded; set it via
  `POST /api/v1/viewer/watch/progress`.
- `devworld.sh start` fails in agent shells without a console (`nohup: can't detach from console`); running the dll
  directly works. Worth a `setsid`/fallback in the script.
- A long failed-download reason on the stage still grows the overview slot (documented trade-off).
- Under heavy load, `screens.test.tsx` series tests can hit the 5 s jest timeout (they pass with `--testTimeout=30000`).

## Merge of main (provider retention + settings IA)
- Merged `main` (38e5b783) into the branch. Conflicts: `docs/client/JOURNAL.md` (kept all lines),
  `series-screen.tsx` (main's `episodeWorkId` import + `unavailable` prop with my `GlassButton` import and
  `playTarget?.workId`), `version-summary.tsx` (main's `unavailable` gating and `VersionRetentionPill` in the
  headline row, inside my fixed `rows.headline` height; the section keeps my computed `cardHeight` instead of
  main's `minHeight: px(104)`, which served the same purpose).
- Typed routes: `.expo/types/router.d.ts` (gitignored, generated) was stale after the new settings routes;
  regenerated by briefly running Expo web on 39361.
- After the merge: `npm run typecheck` ✓, `npm run lint` ✓, detail/screens/browse/downloads/i18n suites
  408/408 ✓ (`--testTimeout=60000`).
