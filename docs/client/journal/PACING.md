# PACING — frame pacing in the player's Info panel + live stats overlay

Status: done on the client; emulator-verified (Google TV, ExoPlayer and VLC engines, 60 Hz and 48 Hz displays, DE/EN,
both palettes). The Streamybox engine path is unit-tested only (no player on the emulator I used); box check below.
Branch: `feat/player-pacing-info` (worktree `streamarr-worktrees/pacing-info`), off `fix/frame-rate-mode-aware` e1be5ae5.
Not pushed.

## Why

The owner's RK3576 box showed 23.976 fps 4K DV at 3840×2160@60 (3:2 pulldown, 33/50 ms present-to-present) while the
decoder dropped 0 frames, so the Info panel's only pacing number ("0 dropped frames") said all was fine. The panel now
shows the display mode, what the app asked the display for, a cadence verdict and the drop counters with what they
can and cannot see, plus an optional overlay that keeps the numbers on screen while watching.

## What

1. **Display mode (native, `media-caps`)**: `getDisplayMode()` → `{width, height, refreshRate, refreshRates}` of the
   activity's display (fallback: default display), `refreshRates` = modes at the current physical resolution (sorted,
   vsync-rounding twins within 0.005 Hz collapsed, 3 decimals). `onDisplayModeChange` from a `DisplayManager.DisplayListener`,
   sent only when that snapshot changes (state/brightness changes are dropped). iOS (`Function` returns nil) and web return
   null; the display, request and cadence rows are hidden there. No permissions.
   *Why media-caps*: it already reads the display (HDR types, the mode list in the capabilities report) and already
   owns a change event (`onAudioOutputChange`); a new module would duplicate the Display plumbing. The pure part
   (`DisplayModes`) is JVM-tested. The audio watcher now starts/stops with its own event: with two events the
   all-events `OnStopObserving` would have unregistered it when the last display listener went away.
2. **Frame-rate request: the value the native side actually sent**, not a JS recomputation.
   - Streamybox: `FrameRateVote.Choice` gained a reason `code` (`multiple` | `twin` | `noMode` | `unknown` | `none`);
     after every successful `setFrameRate` `StreamyboxPlayerView` emits `{type:"frameRateVote", rate, content, reason,
     source}` through the existing `onPlayerEvent` JSON channel. The view reports changes only, so the engine keeps the
     last request across loads (a reload of the same file votes nothing new).
   - ExoPlayer (`patches/expo-video+57.0.5.patch`): `modeFrameRate` returns the same codes (`Triple`), the last
     successful vote is kept (`lastVote`, reset in `prepare()`, re-set by the forced first-frame vote) and reported by
     the existing once-a-second `readHealth()` as `frameRateVote/frameRateContent/frameRateReason`.
   - The jest parity guard now also requires the same reason-code set in both players and the 0.0009 threshold in
     `cadence.ts`. UI: "24 Hz für 23,976-fps-Inhalt · kein 23,976-Hz-Modus"; VLC: "Keine: dieser Player kann keine
     Bildrate anfragen" (TextureView, see FR).
3. **Cadence verdict** (`src/player/pacing/cadence.ts`, pure): ratio = r/f, n = round(ratio); `exact` when n ≥ 1 and
   |ratio − n| ≤ 0.0009; `near` when |r/n − f| ≤ 0.2 % of f (interval 1/|f − r/n|, `repeat` if the display is faster,
   `skip` if slower); else `uneven`, `pulldown` when |ratio − 2.5| ≤ 0.01. Unknown fps or display → null → "Bildrate wird
   ermittelt", never a guess. fps = playing track's rate, else the server's `mediaInfo.video.fps`.
   Tones from the existing `SPEC_TONES`: exact ok (CircleCheck), near info (Info), uneven warn (TriangleAlert).
4. **Frame statistics**: totals plus the growth over the last ~10 s (`DropWindow`, restarts when a counter goes down);
   Streamybox stats v2 (`outputDroppedFrames`, `decoderDroppedFrames`, `delayedFrames`, `avSyncMs`, `estimatedFps`; all
   optional, older players omit them) as "Decoder · Ausgabe · verspätet" and an A/V-Versatz row (Streamybox only, "—"
   until reported). ExoPlayer: `DecoderCounters.maxConsecutiveDroppedBufferCount` ("Höchstens n am Stück") and the mean
   video frame processing offset ("Bilder 40 ms im Voraus" / "… zu spät"); read-only counters of the existing probe,
   playback untouched. A note under the rows says the counters cannot see display-side judder.
5. **Stats overlay (HUD)**: switch in the Info panel ("Statistik-Overlay", An/Aus pill of fixed width), persisted per
   device in MMKV (`playerStatsOverlay`, off by default). Four mono lines in a scrim box at the top right, just below
   the header line (same place with or without controls; away from bottom subtitles; never under an 80 % title):
   `23,976 fps → 60 Hz · 3:2-Pulldown` (status dot), drops (total · last 10 s), A/V · verspätet / max run, decoder.
   `pointerEvents="none"`, `focusable={false}`, hidden from accessibility; every line always present ("—"), so the box
   never changes size. Hidden while a panel or the version picker is open (it showed through the glass) and in PiP,
   failure and end cards. It re-renders itself (≈ 1 Hz), not the play screen.
6. **Info panel**: "Bildwiedergabe / Frame pacing" section after the existing rows (all kept); on TV it is its own focus
   stop, so ▼ scrolls to it, then the switch, then "Version wechseln". Rows reserve their lines (display 2, request 2,
   cadence 3, frames 3), so values that arrive later never resize the panel. Live: `usePacing` re-renders on stats,
   tracks and state events at most every 900 ms and on display-mode events.

## Decisions / findings

- **React Compiler**: the first emulator run showed frozen pacing numbers (Buffer row "6 dropped", pacing row "0"):
  compiled, `usePacing`'s result was memoised on the stable engine object. It now carries `'use no memo'` like the
  other snapshot readers; jest does not run the compiler, so a source guard test pins the directive.
- One drop window per engine, shared by panel and overlay, kept 15 s after the last reader so the hand-over from the
  overlay to the panel keeps the last 10 s.
- The "last N s" label shows the real window (10–12 s with the box's 2 s stats), no rounding.
- Player strings live in the `player` namespace (`src/i18n/locales/player.{de,en}.json`), not `de.json`/`en.json`.
- Themes: the app is dark-only; its two palettes (Streamarr, Streamybox via `debug.streamarr.theme`) were both checked.

## Tests

- JVM (Node 24.14.0 prebuild `EXPO_TV=1 STREAMARR_EMBEDDED_SERVER=0`, JDK Android Studio JBR 21,
  `GRADLE_USER_HOME=/Volumes/DevSSD/Caches/Gradle-pacing-info` = APFS clone of `Gradle-rel-0.22` + JDK 17 toolchain):
  `./gradlew :media-caps:testDebugUnitTest :streamybox-player:testDebugUnitTest :expo-video:compileDebugKotlin` →
  BUILD SUCCESSFUL; `DisplayModesTest` 6/6 (new), `FrameRateVoteTest` 20/20 (18 kept + reason codes, vote report);
  patched `VideoPlayer.kt` compiles. `assembleDebug` (arm64) OK.
- jest new/updated: cadence 10 (the 8 required cases + skip + content faster than display), drop window 5, display mode
  parsing + hook 5, overlay setting 2, pacing text 5, `usePacing` 4 (live re-read, unsubscribe/linger, hand-over,
  compiler guard), Info panel + HUD 7, Streamybox engine +3 (stats v2, vote across reload, bad report), native probe +2,
  frame-rate parity +2.
- `npm run typecheck` 0 errors, `npm run lint` 0 problems.
- Full jest (Node 24.14.0): first run 312/314 suites, 3261/3263 tests; fails: `no-literal-text` (mine: literal "ms",
  fixed in c321a293) and `offline-shell-change-password` (5 s timeout under load; passes alone here and on `main`, the
  flake FR2 recorded as C1-24). Final run after the fix: 311/314 suites, 3259/3263 tests; the 4 failures are 5 s
  timeouts under load in suites this branch does not touch (`gallery` language switch, `capabilities` 8K,
  `navigation` deep link); the three suites pass alone (38/38), as does `offline-shell-change-password` on `main`.
- Patch regenerated with `npx patch-package expo-video` (only the `VideoPlayer.kt` hunks changed).

## Emulator evidence (`docs/client/screenshots/PACING/`)

Google TV emulator (API 34), debug build + Metro, own Dev World on 39388. 60 Hz: `Streamarr_GoogleTV_1080p`;
48 Hz: a throwaway copy with `hw.lcd.vsync=48` (deleted afterwards), the only way to get a second refresh rate on the
emulator (one mode per display; `set-user-preferred-display-mode` needs an existing mode).

| State | Content | Display | Engine | Files |
|---|---|---|---|---|
| uneven, 3:2 pulldown | BBB 24 fps | 60 Hz | ExoPlayer | `en-panel-top/pacing-pulldown-24fps-60hz`, `en-hud-pulldown-24fps-60hz`, `de-streamybox-theme-*` |
| uneven (no pulldown) | Sherlock 25 fps | 60 Hz | ExoPlayer | `de-panel-*-uneven-25fps-60hz`, `de-hud-uneven-25fps-60hz-subtitles` |
| near, repeat every 33 s | NotLD DVD 29.97 fps | 60 Hz | VLC ("cannot request") | `de-panel-*-near-2997fps-60hz-vlc`, `de-hud-near-2997fps-60hz-vlc` |
| exact (48 = 2 × 24) | BBB 24 fps | 48 Hz | ExoPlayer | `en-panel-*-exact-24fps-48hz`, `en-hud-exact-24fps-48hz`, `en-panel-overlay-toggle-on` |
| near, repeat every 42 s (box case after FR2) | NotLD 23.976 fps | 48 Hz | ExoPlayer | `de-panel-pacing-near-23976fps-48hz`, `de-hud-near-23976fps-48hz` |

Logcat matched the panel each time, e.g. `StreamarrVideo: frame rate vote 24.0 for 23.976 content (no 23.976 mode;
48 Hz available)` ↔ "24 Hz für 23,976-fps-Inhalt · kein 23,976-Hz-Modus", and `24.0 for 24.0 content (no 24 mode)` on
60 Hz ↔ "kein passender Modus".

## Not verified

- Streamybox engine on a device (frameRateVote event, stats v2 fields from the player, A/V row): unit tests only.
- Phone/tablet HUD placement and iOS/web (display rows hidden, frames row + overlay): jest only, not run on a device.
- A live `onDisplayModeChange` during playback (the emulator has one mode): unit-tested parsing/hook; the box switch
  to 24 Hz is the real test.

## Box check (needs the owner's OK)

1. SNW 23.976 on the Streamybox engine with this branch merged onto the box build: Info → Bildwiedergabe should read
   `3840 × 2160 · 24 Hz`, "24 Hz für 23,976-fps-Inhalt · kein 23,976-Hz-Modus", "Fast gleichmäßig — alle 42 s …".
   If the display stays at 60 Hz, the panel must say "Ruckelt (3:2-Pulldown)"; compare with `dumpsys display` / DRI.
2. Display row updates by itself when the HWC switches (open the panel during the first seconds of playback).
3. Stats v2 from the new player: Decoder/Ausgabe/verspätet and A/V-Versatz filled; drops in the last 10 s turn yellow.
4. HUD on: playback stays smooth (it redraws ≈ 1×/s; `dumpsys gfxinfo dev.streamarr.app` should show ~1 frame/s, and
   SF must still land on 24 Hz, i.e. the UI layer's updates must not pull the box back to 60 Hz).
5. 25 fps title: "Gleichmäßig · 50 Hz = 2 × 25 fps" or "25 Hz = 1 × 25 fps".

## Open points

- D-pad on the emulator: quick injected key bursts on the player overlay sometimes seek instead of moving to the
  button row (existing overlay capture, unchanged here); slow keys work.
- VLC still cannot vote (TextureView, FR follow-up); the panel says so.
