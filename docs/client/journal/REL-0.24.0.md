# REL-0.24.0 — release 0.24.0 (2026-12-29)

`main` after SCRUB plus `c7f86cbe` (listed releases stay playable). Prepare `558f161b`, tag `v0.24.0` on `aac5f580`.

- CI needed two gate fixes: the seek benchmark's local test key (gitleaks allowlist, `a05de4b7`) and Go 1.27.5 + x/net
  0.64.0 for the tunnel helper (new advisories, `aac5f580`). CI 52461327547 and release run 52462615625 green in every job.
- APK versionCode 24000, 135,597,112 bytes, SHA-256 `6edf4ef3…`, signer `8faf77c4…`, checked by re-download.
- No `EXPO_TOKEN` secret yet: OTA and IPA from a clean checkout of the tag with eas-cli 27.2.0. iOS group 0fc39204 (runtime
  `883a1758…`), Android group 9f812647 (runtime `8547ce85…`), `streamarr-ios-0.24.0.ipa` 0.24.0 (9) in the AltStore source.
- Published APK on the TV emulator: sign-in, playback, 11 skips by remote, no player error.

## Open

- **Startup crash, not new:** `[runtime not ready] … The current activity is no longer available` (R1, BACKLOG). On this
  emulator 0.23.0 crashed in 12 of 20 cold starts, 0.24.0 in 9 of 20, by `monkey` and `am start` alike. No activity destroy
  before it. Needs a fix in the native startup order and a check on the box.
- Seeks on a real TV box; `EXPO_TOKEN` secret.
