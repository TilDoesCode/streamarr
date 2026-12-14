# PROFILES — per-Streamybox-profile client state

Status: done

User report (de): "Die Profile greifen nicht. Die App hat den selben State in beiden aktiven Streamybox-Profilen."

## Root cause

Streamybox made `dev.streamarr.app` a shared service package (streamybox a6223485, 2026-11-02) because the embedded
server lives in the app's data; app data is never swapped per profile, so every client store is shared. Streamarr
cannot read the current profile (the profiles provider is signature-only).

## Plan

1. Streamybox (`feat/streamarr-profile-contract`, worktree `streamybox-worktrees/streamarr-profile-contract`): read-only
   current-profile contract v1 (`dev.streamybox.permission.PROFILE_READ`, knownSigner = Streamarr release cert) +
   explicit `dev.streamybox.profiles.CHANGED` broadcast to `dev.streamarr.app`.
2. Streamarr (`feat/streamybox-profiles`): `modules/host-system` reads it synchronously and forwards the broadcast;
   JS namespaces every per-person store; a profile change reloads the JS app.

## Log
- Decisions:
  - Streamybox contract: new provider `dev.streamybox.profiles.current` (read PROFILE_READ, write PROFILES) instead of
    opening the existing `dev.streamybox.profiles` provider; `profileId` = per-caller SHA-256 of the internal id (32 hex),
    `generation` = the engine's state commit id (added to the daemon status). CHANGED is sent by the profiles provider
    after committed switch/add/rename/delete, explicit package, receiver permission PROFILE_READ; Streamarr's runtime
    receiver requires the sender to hold `dev.streamybox.permission.PROFILES`.
  - knownCerts come from `profiles/profile-read-signers.txt` (only Streamarr release `8FAF77C4…0FA0`); emulator builds add
    a disposable signer with `ORG_GRADLE_PROJECT_streamyboxProfileReadDevCerts` (never the public RN debug key).
  - Native side lives in `modules/host-system` (present in every Android build, unlike embedded-server).
  - Migration without copying: the first profile seen with the contract is recorded once (`streamybox.legacyProfile` in
    the global `streamarr.device`) and keeps the un-namespaced ids; others get `.p-<id>` suffixes.
  - Device-wide: bandwidth samples, server clock, capability overrides, crash breadcrumb, engine Wi-Fi/concurrency.
    Per profile: accounts, tokens, query cache, recents, progress queue, downloads index + files, language, performance
    mode, library tab, audio preference, stats overlay.
  - Downloads: engine wrapper `scopeDownloadEngine` puts other profiles' files under `profiles/<id>/` and hides foreign
    tasks/events, so reconcile never sweeps another profile's transfer. No dedupe across profiles.
  - Contract present but unreadable → `unavailable` namespace (empty), reload when readable; never fall back to legacy.
- Pre-existing failure (also on main): `src/downloads/__tests__/age-verdict.test.ts` "one run per profile at a time…"
  times out (5 s) with and without this change.
- Device notes: Argent cannot attach to a `-no-window` emulator I start (no gRPC token) → adb screencap/input under the
  Streamybox device lock. `~/.gradle` breaks the RN gradle-plugin (`libs`): build with
  `GRADLE_USER_HOME=/Volumes/DevSSD/Caches/Gradle-profiles` (APFS clone of Gradle-rel-0.22, delete at the end). Dev World
  media generation took ~8 min per file in a fresh worktree: cloned the media cache (`cp -c`) from the main checkout.
- emulator-5572: one system_server SIGSEGV (binder thread, no tombstone) 36 s after the provider's rename call, while the
  host was loaded (Gradle + ffmpeg); afterwards sb_profiled kept a dead system context (`DeadSystemException`) until a
  plain reboot. Watching for a repeat.
- Mishap (fixed): a baseline check with `git stash -u -- src` (nothing to stash) followed by `git stash pop` in this
  worktree tried to pop the shared stash list's top entry (another agent's `feat/rock4d-lite-mode` stash); the pop
  conflicted, so git kept that entry untouched (still `stash@{0}`). Worktree reset to the branch HEAD, the lost README
  edit redone. Lesson: never use `git stash` in a worktree (the stash list is repository-wide).

## Summary

Streamybox now tells Streamarr which profile is active (read-only contract v1, separate repo/branch), and Streamarr
keeps every per-person store in that profile's namespace and reloads its JS when the profile changes. Streamarr stays a
shared package, so the built-in server keeps running across switches.

### Streamybox (`/Volumes/DevSSD/Development/streamybox-worktrees/streamarr-profile-contract`, branch
`feat/streamarr-profile-contract`, 3 commits: 0768c03e, 008e31b2, 70b7b95e)

- `profiles-core/.../CurrentProfileContract.kt` (+ `CurrentProfileContractTest`, 7 tests): constants, per-caller opaque
  id, signer list parser. `profiles/profile-read-signers.txt`: Streamarr release cert only.
- `profiles`: permission `PROFILE_READ` (`signature|knownSigner`, knownCerts generated from the signer list + optional
  `streamyboxProfileReadDevCerts`), `CurrentProfileProvider` (`dev.streamybox.profiles.current`, query + call),
  `ProfileProvider` announces committed switch/add/rename/delete (`CurrentProfiles.announce`), daemon status carries
  `commit`.
- Docs: 36 (contract v1 + emulator check + box re-test), 62 (client state now per profile), 11 (Streamarr note).
- `scripts/test-profile-contract.sh` (owned emulator only, device lock).

### Streamarr (`feat/streamybox-profiles`)

- `modules/host-system`: `StreamyboxProfile.kt` (sync read with 3 attempts, runtime CHANGED receiver requiring the
  sender to hold `dev.streamybox.permission.PROFILES`), manifest `<uses-permission PROFILE_READ>` + `<queries>`; JS
  `hostProfile`, `readHostProfile`, `addHostProfileListener`, `parseHostProfile`.
- `src/lib/profile-scope.ts` (resolution, adoption marker, naming), `src/lib/storage.ts` (`profileScope`,
  `scopedStorageId`, `profileSettings`), `src/lib/profile-switch.ts` (watch CHANGED + foreground, stop hooks, reload),
  `src/downloads/engine/profile-scope.ts` (scoped engine). Call sites: accounts provider, vault, query persist, recent
  searches, progress queue, downloads provider; per-person prefs moved to `profileSettings` (languages, performance mode,
  library tab, audio preference, stats overlay). Root layout watches; play screen registers `controller.stop()`.
- README section "Streamybox profiles".

## Verification

- Streamybox host: `./gradlew :profiles-core:test` → 43/43 (7 new); `:profiles:lintDebug` 0 errors (10 old warnings).
- Streamybox device (emulator-5572 `sbx_tv_switch`, wiped, provisioned per docs/17 with the disposable signer):
  `scripts/test-profile-contract.sh` all ok (protection, provider, shell denied with SecurityException, generation,
  Streamarr grant, CHANGED in broadcast history, switch back).
- Streamarr: `npm run typecheck` 0 errors, `npm run lint` 0 problems; new suites `profile-scope` (5), `profile-storage`
  (3), `profile-switch` (3), `downloads/profile-isolation` (2) green; full `npx jest --maxWorkers=4`: 316/318 suites,
  3274/3276 tests. The 2 failures (`src/player/__tests__/progress-sync.test.ts`,
  `src/connectivity/__tests__/progress-sync.test.tsx`) also fail on current `main`: their fixed 2026-11-01 report dates
  are older than the queue's 30-day MAX_AGE now (today 2026-12-14). `age-verdict` timed out once in a partial run and
  passed in the full run (flaky, also on main).
- E2E (release APK of this branch, embedded server bundle 0.21.0, signed with the disposable test signer; Dev World on
  39330 via `adb reverse`): PROFILE_READ `granted=true`; Til → anna + German; switch to Lucy (provider) → JS reload
  0.37 s later, fresh onboarding in English → kind; back to Til → anna + German restored; switch during playback →
  player stopped, reload 2.4 s later into Lucy; switch through the picker with Streamarr in the background → reloaded
  by the broadcast before reopening. Built-in server: same PID 9294 and `startedAt` 1797282736762 throughout. On disk:
  `streamarr.accounts` + `streamarr.accounts.p-8fa3…`, tokens `streamarr.tokens.<id>` + `….p-8fa3…`, etc.
- Screenshots (TV, 1920x1080, dark-only app): `docs/client/screenshots/PROFILES/01…09-tv-*.png`. No UI was added, so no
  phone/tablet/light variants.

## Open issues / follow-ups

- Box: needs a Streamybox OS/profiles update with this contract (priv-app `StreamyboxProfiles.apk` + reboot) and a
  Streamarr release with this branch (native change → new APK, not an OTA). Order does not matter; separation starts on
  the first Streamarr launch where both are present. The profile active at that moment adopts today's Streamarr data.
- Historical per-profile Streamarr vaults from before 2026-11-02 stay invisible to Streamarr (Streamybox follow-up).
- Data of deleted Streamybox profiles is not garbage-collected (the contract only exposes the current profile).
- Download engine Wi-Fi-only / concurrency are engine-global (last profile's settings win); duplicates across profiles
  are not deduped.
- No Kotlin unit test for `StreamyboxProfile.kt` (host-system has no JVM test setup); covered by the device run.
- Emulator stability: one system_server SIGSEGV on emulator-5572 under host load (see log); sb_profiled then needs a
  reboot to recover (`DeadSystemException` on every request) — a Streamybox robustness follow-up, unrelated to the
  contract code paths (no provider activity in the 36 s before the crash).

## Merge of main (2026-12-14, after feat/provider-retention + feat/settings-ia)

- `git merge main` → bf6a0e73; only conflict `docs/client/JOURNAL.md` (kept both lines). The settings IA moved the
  category pages under `(settings)/settings/`, but they read language/performance mode through `src/i18n/languages.ts`
  and `src/performance/performance-mode.ts`, which already use `profileSettings`, so they follow the Streamybox profile
  unchanged. Main added no new persisted stores (checked every `deviceSettings` / `createMMKV` / SecureStore user in the
  merged tree). No profile UI was added by this task, so nothing to place in the new settings structure.
- After the merge: `npm run typecheck` 0 errors, `npm run lint` 0 problems; profile + settings + i18n + performance +
  accounts suites 31/31 (170 tests); full `npx jest --maxWorkers=4` 317/319 suites, 3292/3294 tests, the same two
  date-expired `progress-sync` failures as on `main`.
