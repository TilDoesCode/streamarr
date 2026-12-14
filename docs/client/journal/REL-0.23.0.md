# REL-0.23.0 — release 0.23.0 (2026-12-15)

Release 0.23.0 = `main` after the 7-point round: PROFILES, VSPEED, RETENTION, EPSTABLE, SETTINGS, PLAYERUX (journals
of the same names), plus test fixes `4ef3b395` (progress-sync fixtures relative to now) and `d978fb4d` (diagnostics
redaction ignores the build version), prepare `6a2d925e`.

## CI and tag

- First CI on main (49406718210) red only in the web dependency audit (new advisories in cross-spawn, minimatch, ws);
  fixed with `npm audit fix`, lockfile only (`64b71c95`); CI 49409081570 green in every job.
- Tag `v0.23.0` on `64b71c95`, release run 49411235891 green: image `ghcr.io/tildoescode/streamarr:0.23.0`
  (amd64 + arm64), plugin + home bundle, signed APK (versionCode 23000, 135,623,528 bytes, SHA-256 `4fc1386f…`, signer
  `8faf77c4…`, verified by re-download), GitHub release, Jellyfin catalog (`50e646c9`), Android update manifest.
- OTA from a clean checkout of the tag with eas-cli 27.2.0 (still no `EXPO_TOKEN` secret): iOS group 314007fe (runtime
  `e47ee3f3…`), Android group 6febf8bc (runtime `6b76d6df…`). IPA via `scripts/release-ios.mjs` →
  `streamarr-ios-0.23.0.ipa` 0.23.0 (8), attached and added to the AltStore source.
- Release notes EN/DE on the GitHub release. Streamybox 1.7.5 pins 0.23.0 and ships the current-profile contract.

## Local tests before the release

- Client jest 3331/3331 after the fixture fix; typecheck/lint 0. Web 332/332. Server: Core 544, Usenet 256, Dev World
  94 green; Server 2019/2033 — the 13 known local ffmpeg remux/transcode integration tests (fail identically on
  `f2f14804`) and the diagnostics redaction test (fixed in `d978fb4d`). CI runs them all green.

## Open

- Box: Streamybox 1.7.5 + Streamarr 0.23.0, per-profile state across switches (re-test list in Streamybox STATUS).
- Android phone: player navigation bar hidden/swipe reveal, not yet seen on an emulator.
- `EXPO_TOKEN` secret so CI publishes OTA + IPA itself.
