# Streamarr client

Viewer app for phones, tablets, Android TV / Google TV, Apple TV and the web. Expo SDK 57
(React 19.2, React Native 0.86 via `react-native-tvos`), Expo Router, NativeWind 4.2 +
Tailwind 3.4, React Native Reusables. Binding spec: [`docs/client/PLAN.md`](../docs/client/PLAN.md);
progress and decisions: [`docs/client/journal/`](../docs/client/journal/).

## Setup

```sh
source ../docs/client/env.sh   # JDK 17, Android SDK
npm install                    # .npmrc sets legacy-peer-deps (react-native-tvos prerelease tag)
```

Add Expo-managed packages with `npx expo install <pkg>` so versions match the SDK.

## Scripts

| Script                                   | What it does                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `npm run web`                            | Expo web dev server on port 39301                                                                    |
| `npm start`                              | Metro (port 8081) for development builds                                                             |
| `npm run android` / `npm run tv:android` | Prebuild + build + run on Android. Both produce the same APK (phone and Google TV)                   |
| `npm run ios` / `npm run tv:ios`         | Prebuild `ios/` for iPhone/iPad or tvOS (clean prebuild when the target switches) + run. Needs Xcode |
| `npm run typecheck` / `lint` / `test`    | `tsc`, `expo lint` (ESLint + Prettier), Jest (`jest-expo`)                                           |
| `npm run format`                         | Prettier (with the Tailwind class sorter)                                                            |
| `npm run gen:api`                        | Generate `src/api/schema.d.ts` from `server/openapi/v1.json`                                         |

Codecraft actions: `client-web` (Expo web, 39301) and `client-metro` (Metro, 8081).

## Native projects

`android/` and `ios/` are generated (Continuous Native Generation) and git-ignored. All native
configuration lives in `app.config.ts` and `plugins/`:

- `plugins/with-android-tv.js` makes every Android build TV-capable (leanback launcher, banner,
  touchscreen not required), so one APK runs on phones and Google TV. The UI branches on
  `Platform.isTV`. It also turns off the dev menu's floating button by default (it is focusable on TV
  and covers content); open the dev menu with `adb shell input keyevent 82` or `m` in Metro.
- `package.json` → `reanimated.staticFeatureFlags` sets `FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS: false`
  (read at native build time). With Reanimated 4.5's default, settled animated styles are only kept if a
  JS timer hands them back to React within 1–2 s; a late timer (seen on Google TV) drops them and the
  next React commit restores stale styles (invisible Sheet, stale focus rings). `ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS: true`
  applies animated transform/opacity/colour straight to the views instead of committing the whole shadow tree
  every frame (focus lifts on slow TV boxes); text `color` is not covered, so focus fades use opacity. Entering/exiting
  layout animations flush the shadow tree every frame while they run: keep them off screens that react to D-pad
  moves. Changing a flag needs a native rebuild.
- `patches/` (patch-package): Worklets/Reanimated request frames only while work waits (stock: every vsync, also in the
  background), skip unhandled events, and expo-router caches its route config per segments.
- `plugins/with-a11y-service-cache.js` routes react-native-tvos `ReactViewManager`'s per-update
  `getEnabledAccessibilityServiceList()` binder call to a cache (AGP class transform; the build fails if the call is gone).
- `plugins/with-baseline-profile.js` ships `profiles/baseline-prof.txt` (regenerate with
  `scripts/collect-baseline-profile.sh`); AGP writes it into the APK and `app-release.dm`. Install APK + `.dm` together
  (`adb install-multiple`) to get AOT code at install time.
- `@react-native-tvos/config-tv` retargets `ios/` to tvOS only when `EXPO_TV=1`.
- `plugins/with-gradle-limits.js` caps Gradle at `-Xmx2g` and 4 workers.
- `modules/offline-downloads` is the native download engine for offline playback (JS: `src/downloads/engine`): a
  user-initiated data transfer job (Android 14+) or a dataSync foreground service, background `URLSession` on iOS, Range +
  If-Range resume. It needs no config plugin (manifest entries come from the module, iOS needs no Info.plist keys); details
  and the Range/ETag test server (`scripts/download-test-server.mjs`) in its [README](modules/offline-downloads/README.md).

Dev build on an emulator without `expo run` (lets the emulator boot after the build):

```sh
cd android && ./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a && ./gradlew --stop
adb install -r -g app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8081 && npm start
adb shell am start -a android.intent.action.VIEW \
  -d "exp+streamarr://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081" dev.streamarr.app
```

## Server on this device (Android TV)

The Android build can carry the complete Core Server and run it as a foreground service, so a TV box
hosts Streamarr for the whole home (and tailnet) without Docker. Everything native lives in
`modules/embedded-server` (Kotlin: service, process supervisor, boot receiver, the Streamybox OS
ContentProvider) and `embedded-server/` (the bundle pipeline); the design, Android constraints and the
OS contract are in [`docs/embedded-server.md`](../docs/embedded-server.md).

```sh
source ../docs/client/env.sh            # NDK 27, JDK 17
embedded-server/build.sh                # web UI + viewer web + dotnet publish (linux-bionic-arm64) + ffmpeg + WireGuard helper (Go) → embedded-server/dist/<version>/
STREAMARR_EMBEDDED_SERVER=1 npx expo prebuild --platform android --no-clean
```

`plugins/with-embedded-server.js` copies `dist/current` into the Android project (exec'd binaries into
`jniLibs/arm64-v8a`, the published server as `assets/embedded-server/server.zip`) and turns on legacy
jniLibs packaging. The bundle is git-ignored; a prebuild without it fails with the build command, and
`STREAMARR_EMBEDDED_SERVER=0` (phone builds) leaves the module out entirely so `embeddedServer.supported`
is `false`. Dev builds have `/dev/server` (Settings → About → Developer) to start the server and read its log.

## Streamybox profiles

Streamybox shares Streamarr's app data across its profiles (the built-in server lives there), so the app separates
each person's state itself. `modules/host-system` reads Streamybox's read-only current-profile contract v1 (provider
`dev.streamybox.profiles.current`, permission `dev.streamybox.permission.PROFILE_READ`, granted to Streamarr's release
signer by `knownSigner`; Streamybox docs/36) synchronously at startup and forwards its `dev.streamybox.profiles.CHANGED`
broadcast (receiver registered at runtime, sender must hold Streamybox's signature permission).

- **Per profile** (`scopedStorageId` / `profileSettings` in `src/lib/storage.ts`, suffix `.p-<profile id>`): account
  list and last-used account, session tokens (SecureStore), React Query cache, recent searches, progress queue,
  downloads index, language, performance mode, library tab, audio language and stats overlay preferences.
- **Device-wide** (`deviceSettings`): bandwidth measurements, server clock offsets, player capability overrides, the
  crash breadcrumb, the download engine's Wi-Fi/concurrency settings (last profile wins) and everything of the built-in
  server (native settings and files).
- **Downloads**: the index is per profile and so are the files: the native engine is shared, but each profile sees only
  its own tasks and files under `profiles/<profile id>/` of the volume root (`src/downloads/engine/profile-scope.ts`), so
  no profile sweeps or plays another's downloads. A title downloaded in two profiles is stored twice (no dedupe).
- **Migration**: the first profile seen with the contract adopts the existing un-namespaced data (global key
  `streamybox.legacyProfile`, written once) and keeps today's ids and paths; every other profile starts empty and
  onboarding finds the built-in/local server as usual.
- **Switch**: on CHANGED, and whenever the app comes to the front, the app re-reads the profile; if it differs from the
  one the JS runtime started in, the player stops (stop report included, at most 3 s) and the JS app reloads
  (`expo-updates` `reloadAsync`, `DevSettings.reload` in dev builds), so every store reopens in the new namespace. The
  process and the built-in server keep running.
- **Fallbacks**: other platforms, Android without Streamybox, an OS without the contract or a missing grant keep exactly
  today's shared stores. If the contract exists but cannot be read, the app opens an empty `unavailable` namespace
  (never another profile's data) and reloads once the profile can be read.
- Data of a deleted Streamybox profile stays in its namespace until Streamarr's app data is cleared.
- Testing on an emulator: a Streamybox profiles build with `ORG_GRADLE_PROJECT_streamyboxProfileReadDevCerts=<sha256 of
a disposable signer>` and a Streamarr release build signed with that signer (`STREAMARR_ANDROID_KEYSTORE…`), see
  `docs/client/journal/PROFILES.md`.

## iOS sideloading (AltStore / SideStore) and OTA updates

iOS builds are distributed unsigned; AltStore, SideStore or Sideloadly re-sign them with the user's Apple ID.

- **Source URL:** `https://raw.githubusercontent.com/TilDoesCode/streamarr/altstore/source.json` (orphan
  branch `altstore`, written by `scripts/release-ios.mjs` only; each version records its `runtimeVersion`).
- **Automatic (release tags):** the `mobile-updates` job in `.github/workflows/release.yml` runs after the
  GitHub release. It publishes the release's JS as an OTA update (`scripts/publish-ota.sh`, channel
  `production`, iOS and Android TV) and, only if the iOS runtime is not in the source yet, builds a new IPA
  on EAS, attaches it to the release as `streamarr-ios-<version>.ipa` and adds it to the source. Needs the
  repository secret `EXPO_TOKEN` (expo.dev access token); without it the job is skipped.
- **Runtime:** the native fingerprint (`fingerprint.config.js` ignores version and build numbers). Only
  installs with the same runtime get an OTA update, so native changes always arrive as a new IPA/APK.
  A local fingerprint differs from the shipped one if `node_modules` was modified (e.g. by a Gradle build
  rewriting a package's `AndroidManifest.xml`): reinstall the package before publishing from a dev machine.
- **In the app** (`src/app-update/`): Settings → App → App updates has "Check for updates" (download, then restart);
  Settings → About shows the installed version, update and runtime. A required reinstall is detected from the
  release manifests on the `altstore` branch (`source.json` for iOS, `android.json` for Android TV, written by
  `scripts/release-android-manifest.mjs`): a newer build whose runtime differs from the installed one shows a
  banner on Home and opens AltStore/SideStore (else the IPA) or the APK download. A downloaded OTA update
  shows a restart banner.
- **Manual actions:** `client-ios-release` (EAS build → own `ios-v<version>-<build>` release → source;
  `EAS_BUILD_ID` publishes a finished build), `client-ota` (OTA update) and `client-ipa` (local unsigned IPA
  in `release/`).
- EAS: profile `sideload` in `eas.json`, custom build `.eas/build/sideload-ios.yml` running
  `scripts/build-ipa.sh`, build numbers incremented remotely. `/.easignore` (repo root) limits the upload
  to `client/`.

## Conventions

- Routes only in `src/app`; screens composed in `src/screens`, reusable UI in `src/components`
  (`ui/` primitives, `media/` cards/shelves/hero, `states/` empty + error, `focus/` TV focus).
- Design tokens live in `src/theme`: colours and radii in `colors.json` / `radius.json` (also fed
  to Tailwind, so `bg-surface-raised`, `text-foreground-muted` etc. match), spacing, type ramps,
  layouts, focus and motion tokens in `tokens.ts`. `useDesign()` resolves them for the current form
  factor (`phone | tablet | tv | desktop-web`); TV values are authored for Android TV's 960 dp canvas
  and scaled (`px()`), so tvOS (1920 pt) gets the same proportions. ESLint rejects raw hex/rgb colours,
  CSS colour names on colour props and Tailwind's default palette classes (`bg-white`, `text-red-500`).
- Dark only. Primary actions are white, the accent (violet) marks watch state and selection.
- TV focus: wrap interactive things in `Focusable` with a `FocusLift` inside (UI-thread scale + ring),
  group rows in `FocusGuide` (`TVFocusGuideView`: remembers the last focused child, `END_OF_ROW` stops
  focus at the right end of a row that starts at the gutter, `CENTRED_ROW` at both ends of a centred
  group such as `EmptyState` actions, where Android would otherwise take any focusable further left on
  the page), use `Shelf` for horizontal rows (memory across remounts via `memoryKey`), `useBackHandler`
  for back/menu. `hasTVPreferredFocus` is only forwarded on TV. Vertical lists that should always be
  entered at the item nearest the entry point use `remember={false}`.
- TV scrolling: pages are a `ScrollView` with `snapToAlignment="item"` whose blocks are `FocusSection`s
  (a `Hero` / `Shelf` snaps itself). A section that fits the screen snaps its top under the overscan
  margin; a taller one (grids, long lists) centres the focused item instead, so focus never leaves the
  screen. Do not put `scrollSnapAlign` on tall containers: the outermost snap target wins. Snapping only
  runs on focus changes, so TV pages also set `maintainVisibleContentPosition={{ minIndexForVisible: 0 }}`:
  a relayout above the viewport (language switch, a row loading) then keeps the visible blocks, and the
  focused one, in place (see the gallery).
- Overlays (`Dialog`, `Sheet`) wrap their content in `FocusLayer` (hides the trigger's focus look under
  the scrim on TV; sibling and nested overlays are counted) and take initial focus on TV and web
  keyboard (`preferred`, via `useInitialFocus` after mount). Enter/exit are mount animations
  (`entering`/`exiting`): never leave an overlay's resting position to a JS-started animation.
  `Sheet` options scroll (TV: the focused option stays centred; phone: drag the header once the list
  scrolls); on web they are one radio group with a single Tab stop and arrow keys.
- TV grids: one `FocusGuide` per visual line (`trap={END_OF_ROW}`, no `remember`), as in the gallery's
  `GalleryGrid`; a single wrapping guide lets right at a line end jump to the line above.
- The gallery's `FocusStop` (a focus stop for non-interactive content) exists only on TV; elsewhere it is a
  plain View, so it adds no web Tab stops.
- i18n: ICU MessageFormat (`i18next-icu`) in `src/i18n/locales/{en,de}.json` — `{name}`,
  `{count, plural, one {…} other {…}}`. Device language unless the per-device override (MMKV) is set;
  formatters in `src/i18n/format.ts`. Tests enforce de/en key + argument parity and no literal UI text
  (JSX text and children incl. ternaries/fragments, text props, and text-prop keys in object literals,
  `.ts` and `.tsx`).
- Data layer (`src/api`, `src/accounts`, `src/query`): `npm run gen:api` types `openapi-fetch` from
  `server/openapi/v1.json`. Every account gets its own client (`useActiveAccount().client`, or
  `useAccountsApi().clientFor(id)`); its middleware sends the bearer token, refreshes shortly before expiry
  and after a 401 with one shared refresh per account, replays the request once, and signs the account out
  when the server rejects the refresh (`refresh_token_reused`, `refresh_session_expired`). Call it through
  `unwrap()`, which throws `AppError { code, status, params }`; `describeError()` / `ErrorState` localize any
  code (every documented viewer code is in `error-codes.ts` and both locales; a test scans `docs/api.md`).
- Accounts: the list lives in MMKV (`streamarr.accounts`, web localStorage), tokens in expo-secure-store on
  native and localStorage on web (cookie mode would allow one session per server and browser). Browser tabs
  share that list: `AccountStore` re-reads it before every change and follows other tabs' `storage` events
  (`src/accounts/browser-tabs.ts`); the active profile stays per tab (sessionStorage). Query keys of
  account data start with `['account', id]` (`src/query/keys.ts`); switching profiles clears the cache. Home rows
  persist per account in MMKV (`accountPersister(id)`). The `(app)` layout sends everyone else to `/server`,
  `/profiles` or `/sign-in/change-password`. Dev builds expose `globalThis.__streamarr` (store, query client,
  `clientFor`) for Argent's `debugger-evaluate`.
- Forms: `TextField` / `PasswordField`. On TV the field is a `Focusable` and only becomes an editable input
  while the keyboard is up (OK opens it), so Up/Down never get stuck moving the text cursor; `initialFocus`
  gives remote focus on TV and keyboard focus on desktop web.
- Settings: `/settings` is an overview (profile card + one row per category with a one-line summary and, where it
  matters, a status dot); each category is its own stack page in `src/app/(app)/(tabs)/(settings)/settings/` built on
  `SettingsPage` (Account → profile, password, e-mail, two-step and devices pages; Playback; Downloads; App; About).
  New settings go into their category page, never onto the overview.
- `/dev/gallery` renders every component and state (linked from the placeholder home in dev builds).
- `scripts/render-placeholder-assets.mjs` regenerates the placeholder icons, splash and TV art.
