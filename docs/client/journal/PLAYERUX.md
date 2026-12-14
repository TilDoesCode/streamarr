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
