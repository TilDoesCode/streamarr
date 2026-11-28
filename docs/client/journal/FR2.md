# FR2 — mode-aware frame-rate vote (23.976 content on a display without a 23.976 mode)

Status: client fix done, unit-tested; not device-verified (no device touched in this round, see "Box check").
Branch: `fix/frame-rate-mode-aware` (worktree `streamarr-worktrees/fr-mode-aware`), off main 66c953b3. Not pushed.

## Root cause (measured on the owner's RK3576 box, Android 14)

- 23.976 fps content (Star Trek SNW, HEVC DV P8.1, 24000/1001) on the Streamybox engine: `StreamyboxPlayerView` votes
  `Surface.setFrameRate(23.976, FIXED_SOURCE, CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS)`; SurfaceFlinger shows the layer vote
  `23.98 Hz ExactOrMultiple OnlySeamless`, but the display stays 3840x2160@60 (constant 3:2 pulldown judder).
- The display offers 24.000 / 25 / 30 / 50 / 60 Hz in the same config group, but **no 23.976 mode** (the HWC drops the
  fractional twins; the OS patch that restores them is not installed).
- atrace of SF's `RefreshRateSelector` at playback start: `ExplicitExactOrMultiple 23.98 Hz` → `60.00 Hz (scored)`.
  AOSP 14: 24 / 23.976 = 1.001 is outside the 0.0009 exact-divisor threshold (`getFrameRateDivisor`), so 24 Hz is scored
  by `calculateNonExactMatchingLayerScoreLocked`, which returns 0 for a refresh rate below 60 Hz when the desired rate
  is in `mFrameRatesThatFavorAtLeast60` (23.976, 25, 29.97, 50, 59.94). Without an exact mode a 23.976 vote never lands
  on 24 Hz.
- Forcing 4K24 (SF backdoor) proved the hardware path: HWC `3840x2160p24 success`, HDR PQ overlay kept, 1439/1439 frames
  at 42 ms present-to-present, 0 drops. 25 fps content switches (exact match), so only 23.976 / 29.97 / 59.94 suffer.

## Decision

- Both players choose the voted rate from the display's modes **at the current physical resolution**
  (`Display.getSupportedModes()` filtered by the current mode's `physicalWidth`/`physicalHeight`), re-read on every vote:
  1. the content rate if some mode is an exact multiple of it (SF's rule: |refresh/rate − round| ≤ 0.0009, n ≥ 1);
  2. else, for an NTSC rate (×1000/1001 of an integer: 23.976, 29.97, 59.94, also 47.952, 119.88), its integer twin if
     some mode is an exact multiple of the twin;
  3. else the content rate (the previous behaviour; also when the display or its modes are unknown).
- Box result: 23.976 → 24.0, 29.97 → 30.0, 59.94 → 60.0; 24 / 25 / 50 unchanged. A display with true fractional
  modes keeps the exact rate, so the box picks up 23.976 by itself once the OS patch is installed.
- Cost of the twin: 23.976 shown at 24.000 Hz repeats one frame every 1001 frames (~41.7 s) instead of 3:2 pulldown on
  every frame; the vote stays `FIXED_SOURCE` + `ONLY_IF_SEAMLESS`, so a 24 Hz mode that is not seamless keeps 60 Hz as before.
- 120 Hz-only display: 23.976 votes **24.0** (120/24 = 5 is exact, 120/23.976 = 5.005 is not). SF lands on 120 Hz
  either way; a 24 vote scores it as an exact multiple (1.0) instead of a fractional pair (0.8), so it is never worse
  and on {60, 120} it keeps 120 ahead of 60. Same logic: 29.97 on a 60-only display votes 30 (60 = 2 × 30).
- Streamybox: the pure `FrameRateVote` owns the choice (`choose(content, refreshRates: FloatArray)`, `isMultiple`,
  `ntscTwin`); `pending(refreshRates)` returns the chosen `Choice` when it differs from what the surface was told, so
  load / tracks / first frame / surface / end / forget / sent keep their semantics and a mode-list change re-votes on
  the next event. Log: `StreamyboxPlayer: frame rate vote 24.0 for 23.976 content (no 23.976 mode; 24 Hz available)
  (player, surface) on 3840x2160 surface`; a clear still logs `frame rate vote cleared (none, stop)`.
- ExoPlayer (`patches/expo-video+57.0.5.patch`, `VideoPlayer.voteFrameRate`): the same `isMultiple` / `ntscTwin` lines
  and choice order (`modeFrameRate`), display = the video view's display, else `DisplayManager` default display.
  The container rate is now snapped with the same table as the measured one before choosing (both paths choose from a
  snapped rate). The vote is now logged (`StreamarrVideo: frame rate vote 24.0 for 23.976 content (…)`) and a failure
  too (it was swallowed silently).
- The jest guard `src/player/__tests__/frame-rate-vote.test.ts` now also requires identical `isMultiple` / `ntscTwin`
  bodies in both players and that both votes go through the choice (a threshold mutation makes it fail).

## Tests

- JVM (`client/android` from `npx expo prebuild -p android --no-install`, Node 24.14.0, JDK = Android Studio JBR 21,
  `GRADLE_USER_HOME=/Volumes/DevSSD/Caches/Gradle-fr-mode-aware` seeded as an APFS clone of `Gradle-rel-0.22` plus the
  JDK 17 toolchain, `STREAMARR_EMBEDDED_SERVER=0`):
  `./gradlew --offline :streamybox-player:testDebugUnitTest :expo-video:compileDebugKotlin` → BUILD SUCCESSFUL;
  `FrameRateVoteTest` 18/18 (8 kept + 10 new: box list {24,25,30,50,60}, full list with fractional modes, real vsync-period
  rates, 60-only, 120-only and {60,120}, empty list, `isMultiple`, `ntscTwin`, log text, re-vote on a mode-list change,
  clear). The patched `VideoPlayer.kt` compiles (`:expo-video:compileDebugKotlin`).
- Patch: regenerated with `npx patch-package expo-video` (only the `VideoPlayer.kt` hunks changed); a fresh `npm ci`
  (postinstall `patch-package`) applies all six patches and reproduces the edited file byte for byte.
- jest `src/player/__tests__/frame-rate-vote.test.ts` 3/3 (2 new); `npm run typecheck` 0; `npm run lint` 0.
- Full jest (Node 24.14.0, idle machine): 305/307 suites, 3215/3218 tests. The 3 failures are timing tests unrelated to this
  change (5 s timeouts in `offline-shell-change-password` C1-24, a timer count in `downloads/age-verdict` C3-03/C4-01); both
  suites pass alone (22/22). A first full run next to the Gradle build had 12 such suites time out; all 12 pass alone
  (135/135). This branch changes no JS runtime code.

## Box check (not run, needs the owner's OK)

Play SNW (23.976) on the Streamybox engine and one 23.976 title on ExoPlayer, then: logcat line above with
`24.0 for 23.976 content`; `dumpsys SurfaceFlinger` layer vote `24.00 Hz ExactOrMultiple OnlySeamless`; active mode
3840x2160@24 (DRI summary 24 Hz timing); a 25 fps title still 25 Hz; Back → `cleared` and 60 Hz.
