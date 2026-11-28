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

## Release v0.22.1 (2026-11-28)

- Before tagging, CI on `main` had been red since 11-08: the production-image gate rejected fixable High advisories in
  the .NET 8.0.33 runtime (fixed in 8.0.34, a16d1024) and, once that was fixed, in the Go 1.27.3 stdlib of the
  WireGuard tunnel helper (fixed in 1.27.4, 488c570b). The server test failures there were timing flakes (the two
  classes pass locally, 138/138 in 34 s). A first `v0.22.1` tag on 05401a77 was cancelled before anything published
  and moved to 488c570b; CI on main 46187502440 then went fully green.
- Tag run 46187890262 green: image `ghcr.io/tildoescode/streamarr:0.22.1` (amd64 + arm64), plugin + home bundle,
  signed APK (versionCode 22001, 135,511,836 bytes, SHA-256 `5225a94e…`, signer `8faf77c4…`, tunnel helper go1.27.4),
  GitHub release, Jellyfin catalog, Android update manifest.
- OTA from a clean checkout of the tag with eas-cli 27.2.0 (no `EXPO_TOKEN` secret yet): iOS group 41d9f5ac
  (runtime `8a48a79b…`), Android group 91ba26d4 (runtime `dc28c194…`). IPA via `scripts/release-ios.mjs`: EAS build
  6f32607f → `streamarr-ios-0.22.1.ipa` 0.22.1 (7), iOS 16.4+, attached and added to the AltStore source.
- Release notes EN/DE with APK/IPA details on the GitHub release. Streamybox 1.7.3 pins 0.22.1; the box runs the
  official CI APK.
- Follow-ups: add `EXPO_TOKEN` so CI publishes OTA + IPA; the release workflow has no image vulnerability gate (only
  CI on main has one) — worth adding so a tag cannot ship what main's CI rejects.
