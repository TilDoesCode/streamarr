# REL-0.22.1 — release 0.22.1 (2026-11-28)

Release 0.22.1 = `main` 66c953b3 (server same-origin fix behind TLS-terminating proxies) + `fix/frame-rate-mode-aware`
(3 commits, journal FR2) + `feat/player-pacing-info` (8 commits, journal PACING). Branch `release/0.22.1` in the
`release-0.22.1` worktree; one merge and the prepare commit, no conflicts.

## Why

The owner saw judder in pans of Star Trek SNW S2E3 (4K DV P8.1, 24000/1001) and Spider-Man on the Streamybox. Measured
on the box: Streamarr 0.22.0 voted 23.976 correctly, but Android 14's RefreshRateSelector scores 24 Hz as 0 for a
23.976 vote when no exact 23.976 mode exists, so the display stayed at 4K60 (SF timestats 699 × 33 ms + 723 × 50 ms,
3:2 pulldown) while mpv reported 0 drops. Evidence: `$SB_WORK/round-2026-11-28/snw/FINDINGS.md`.

## Tests (Node 24.14.0)

- `npm run typecheck` 0 errors, `npm run lint` 0 problems.
- `npx jest --maxWorkers=4`: 314/314 suites, 3263/3263 tests.
- JVM (from the branches): `FrameRateVoteTest` 20/20, `DisplayModesTest` 6/6.

## Box (Streamybox RK3576, TV and AVR off, CEC silent)

Local signed release build of 309c9b93 (versionCode 22001, signer `8faf77c4…` = 0.21.0/0.22.0).

| Path | Content | Vote | Display | Panel |
|---|---|---|---|---|
| 0.22.0, HWC 06521326 | SNW S2E3 23.976 | 23.976 | 4K60 (3:2) | — |
| 0.22.1, HWC 06521326 | SNW S2E3 23.976 | 24.0 (no 23.976 mode) | 4K24, 1433/1439 × 42 ms | — |
| 0.22.1, HWC a7ecdecc | SNW S2E3 23.976, Streamybox engine | 23.976 (mode available) | 4K23.976, dclk 296703, 1436/1439 × 42 ms, 0 dropped | Gleichmäßig |
| 0.22.1, HWC a7ecdecc | Peaky S3E1 1080p 25, ExoPlayer | 25.0 | 4K25 | Gleichmäßig |

Screenshots: `docs/client/screenshots/REL-0.22.1/`. Dolby Vision (and the 4K BluRay version) stays in the Streamybox
Player even with "Nativer Player" chosen; that is the existing routing, not a regression.

## Release

Tag `v0.22.1` on the merge of `release/0.22.1` into `main`; CI builds the image, plugin, signed APK, GitHub release,
catalog and Android update manifest. OTA and IPA from this Mac with eas-cli (no `EXPO_TOKEN` secret yet).
