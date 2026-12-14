# EPSTABLE — stable series detail layout when switching episodes

Status: in-progress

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
