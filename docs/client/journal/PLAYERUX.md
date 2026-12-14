# PLAYERUX — failure card fits the screen; player hides the system chrome

Status: in-progress

Branch `fix/player-error-chrome` (worktree `streamarr-worktrees/player-chrome`). Ports: Dev World 39380, Expo web 39381,
Metro 8087. Own simulator `sa-playerux-sim`.

## Intent

- A) "Der Error beim Starten einer Folge ist teilweise zu lang für die Screen-Höhe": the failure card
  (`src/screens/player/play-screen.tsx`) must always fit the window, keep its primary actions visible, clamp the raw
  technical reason with a Details toggle (scrollable/selectable, reachable by D-pad on TV), collapse the stepper on failure
  and cap the recovery log at 3 lines with "+N more" in Details.
- B) "Bei der iOS-App wird das System-Chrome nicht ausgeblendet": hide the status bar (iOS + Android), auto-hide the iOS
  home indicator and use Android immersive sticky while the player is mounted; restore on unmount/background/PiP.

## Log
- Worktree + `npm install` done. Load average ~57 (6 agents): full jest runs show timer flakes in matrix C /
  render-loop suites that pass alone. `progress-sync.test.ts` fails on today's date (fixture 2026-11-01 is older
  than the 30-day queue limit) — pre-existing, not touched.
- A) New `FailureCard` (`src/screens/player/failure-card.tsx`) replaces the ScrollView + `FailureCause` in
  `play-screen.tsx`. Layout: centred in the safe area (insets + pad), `PlayerCard` gets `frame = { width,
  maxHeight }` (fixed width so Details never changes the width), the body is a `ScrollView` (flexShrink) and the
  actions are an `ErrorActions` row pinned under it (`ErrorState` got `ErrorActions`, `EmptyState` exports `ActionRow`).
  `tight` (`failureCardFrame`): phone safe height < 560, large shells < s(900) → dense ErrorState, reason 2 lines,
  2 tried lines; otherwise 3/3. Stepper moved under Details (decision: "what was tried" covers it on the card).
  Reason: `technicalSummary` drops the AVPlayer `{errorLog}`, collapses whitespace, ≤160 chars; Details shows the
  full reason + the engine's `detail` (new `FailedState.detail`, filled from `Classified.detail` in `giveUp`),
  monospace + selectable; on TV one `Focusable` per line (`detailLines`, 72 chars) so the D-pad scrolls through it.
  Toggle label stays "Details" (chevron flips) so its width never changes; a11y label show/hide + `expanded`.
  `tried.more` now reads "+N more under Details" (plain text, no button). Hint catalogue: `stepper.details.*` are
  controls (NOT_STATES).
- Gallery: "Player failure card" button opens the card full screen with an extreme sample (12-line AVPlayer
  error log, 8 steps, 5 buttons) — `FAILURE_SAMPLE` in `gallery-data.ts`.
- B) `ImmersiveSystemBars` (`src/player/system-chrome.tsx`): expo-status-bar `hidden` + expo-navigation-bar
  `<NavigationBar hidden />` (Android: `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE` = immersive sticky) while mounted; not
  in PiP, not while `AppState === 'background'` (inactive keeps them hidden so Control Centre does not flash the
  bar); no-op on TV and web. Play route + player lab: `autoHideHomeIndicator: true`. No config plugin for
  expo-navigation-bar (defaults fine; nothing hidden globally). Native rebuild needed (new Android module).
- Tooling: `devworld.sh start` fails here with `nohup: can't detach from console`; a PATH shim `nohup` → `exec "$@"`
  works. Argent only discovers known CDP ports, so web screenshots use a small CDP script (headless Chromium).
  CocoaPods needs `LANG=en_US.UTF-8` (Ruby 4 unicode_normalize error otherwise).
