# SETTINGS — settings information architecture

Status: done

Branch `feat/settings-ia`, worktree `/Volumes/DevSSD/Development/streamarr-worktrees/settings-ia`.
Ports: Dev World 39370, Expo web 39371 (its Metro also served the Android TV dev client), Metro 8086 unused.

## Intent

User report: "Das Settings-Menü ist zu unübersichtlich." Replace the one long Settings scroll page
(~12 sections) with an overview of a few categories, each opening its own stack page under `(settings)/`;
no duplicated info; inline mega-forms move to their own pages. Reuse the existing sections.

## Summary

`/settings` is now a profile card (avatar, name, "user on server", **Switch profile** with TV preferred focus) plus one
card of category rows, each with a one-line summary (`descriptionLines={1}`, so a summary that arrives late never changes
the row height) and a status dot where it matters:

| Row | Summary | Dot | Page |
| --- | --- | --- | --- |
| Konto / Account | "Bestätigung in zwei Schritten aus · 2 Geräte" (fallback "Profil, Anmeldung und Geräte") | – | `/settings/account` |
| Wiedergabe / Playback | server verdict · ranking profile ("Alles in Ordnung · Serverstandard (Standard)") | service status colour | `/settings/playback` |
| Downloads (only where `useDownloadsUi()`) | "3 Titel auf diesem Gerät · 1,2 GB · Nur WLAN" | – | `/settings/downloads` |
| App | "Deutsch · Leistung: Automatisch" (+ "Update bereit") | warning while an update / reinstall waits | `/settings/app` |
| Info / About | "App 0.1.0 · Server 0.21.0" | – | `/settings/about` |

Sub-pages (all on the new `SettingsPage` frame: native header on phones, back control + heading elsewhere, TV snap):

- **Account**: Profile → *Edit profile* row → `/settings/profile` (ProfileEditor on its own page; not on TV);
  Sign-in and security → *Password* / *E-mail* / *Two-step verification* rows → `/settings/password`, `/settings/email`,
  `/settings/two-factor` (the former inline forms, each on a page with a short intro; done → `router.back()`; TV keeps the
  hint only); Devices → *Signed-in devices* ("2 Geräte") → `/settings/devices` (DevicesSection unchanged); Sign out button.
- **Playback**: Version choice (RankingProfileEntry) + Device and server (Device capabilities → `/capabilities`,
  **Connection & diagnostics** = the former "Server status" entry and the former Connection row merged: status dot +
  verdict + "checked at" → `/connection`).
- **Downloads**: the existing section without its duplicate title; Open Downloads row has TV initial focus.
- **App**: language + performance chips ("Auf diesem Gerät"), App updates (status + check/restart + required reinstall),
  Local server (Android builds with the embedded server only).
- **About**: App and device (version + build, installed update, native runtime — moved here from App updates; web shows
  the version only; device) and Server (name, address, server version); Developer rows only in `__DEV__`. On TV each facts
  block is a focus stop (first one preferred) so the page is reachable and scrolls.

Removed duplication: app version (About + App updates), server name/address (account card + About), server status
(own section + Connection row), language/performance chips and forms on the overview.

## Decisions

- Routes nest as `(settings)/settings/<page>.tsx` next to `(settings)/settings.tsx` (URLs `/settings/account` …).
  `/connection` and `/capabilities` keep their URLs because banners on Home/Search/My List and the version sheet push them.
- Server status lives under Playback only (the brief merged it into Connection there); About ("Info") holds versions,
  device and server facts. No second entry to the same page.
- The overview shows the playback dot in every state (green/amber/red/grey), like the old status entry; the Settings tab
  dot (`SettingsTabDot`, `useSettingsTabDot`) is unchanged (problems only).
- **Light mode**: the app is dark-only by design (`colorScheme.set('dark')` in `src/app/_layout.tsx`, README "Dark only").
  Adding a light theme is out of scope for an IA task; all screenshots are dark. Everything uses tokens, so nothing new
  blocks a future light theme.
- Sub-pages use the overview's large-shell width (`SETTINGS_MAX_WIDTH` 1600 mockup points, moved to `settings-page.tsx`).
- New icons `AppWindow`, `UserRound` (per-icon imports).
- i18n: new keys `settings.overview.*`, `settings.profile.{title,summary}`, `settings.devices.{manage,count,hint}`,
  `settings.app.preferences`, `settings.playback.{quality,deviceAndServer}`, `settings.about.{app,name}`,
  `settings.security.{emailIntro,twoFactorIntro}`, `downloads.settings.wifiOnlyShort`; removed unused
  `serviceStatus.{sectionTitle,openDiagnostics}`, `settings.connection.summary`, `settings.about.appVersion`,
  `settings.security.{manage,setUp,addEmail,changeEmail}`.

## Files

- New: `client/src/screens/settings/{settings-page,account-screen,playback-screen,app-screen,about-screen}.tsx`,
  10 route files in `client/src/app/(app)/(tabs)/(settings)/settings/`.
- Changed: `settings-screen.tsx` (overview), `account-security.tsx` (`useMe`, `useSessions`, nav rows, form pages,
  `DevicesScreen`), `downloads-section.tsx` (`DownloadsSettingsScreen`, `useDownloadsSummary`, `titled`),
  `app-update-ui.tsx` (`AppVersionRows` split out), `service-status-ui.tsx` (`useServiceSummary`, entry as a row),
  `components/settings/{settings-row,settings-section}.tsx` (`descriptionLines`, `leading`, optional title),
  `components/icons.ts`, locales, `jest/app-routes.tsx`, tests, `client/README.md`, docs path mentions
  (`api.md`, `configuration.md`, `viewers.md`, `embedded-server.md`).
- `LanguageRow` / `PerformanceRow` moved from `settings-screen.tsx` to `app-screen.tsx` (offline shell + tests updated).

## Verification

- `npm run typecheck` 0 errors, `npm run lint` 0 problems.
- Jest targeted: settings (q1, connection, capabilities, ranking-profile, performance, security-tv), diagnostics
  service-status-settings, local-server settings-entry, focus-gap-rows, i18n, app-update, offline, navigation — green.
  `offline-shell-change-password` timed out once at 5 s while the machine was at ~0 % idle CPU (6 agents); passes alone
  twice, unrelated.
- Full suite (`npx jest --maxWorkers=4`, machine at ~0 % idle CPU): first run 304/314 suites; the settings-structure
  failures in other files (`screens.test` "Settings account", `downloads-screen` "Settings → Downloads",
  `profile-downloads*` sign-out, `download-links`) were updated to open the category pages; rerun of every failed suite:
  all green except `connectivity/progress-sync.test.tsx` and `player/progress-sync.test.ts` (1 test each), which fail
  identically at the branch point `f2f14804` (fixtures dated 2026-11-01 are now older than the queue keeps —
  pre-existing, not settings), plus timing-only flakes under load (`age-verdict`, `offline-shell-change-password`,
  `onboarding` sign-in at 5 s) that pass when run alone.
- Final: typecheck 0, lint 0, settings + navigation + i18n + service-status suites 84/84.
- Web (Chromium via Argent `chromium-cdp-9371` + a CDP viewport script): desktop 1440 and phone 390 widths, de + en;
  in-app back returns to the overview; language switch updates summaries live.
- Android TV: AVD `Streamarr_GoogleTV_1080p` booted **read-only** on port 5590 (`emulator -read-only -no-snapshot-save`,
  so the shared AVD was not modified; Argent's simulator-server cannot attach without a gRPC token, so D-pad and
  screenshots went through `adb`). Installed dev client + my Metro (adb reverse 39371/39370). Checked: Right from the rail
  lands on Switch profile; Down walks Account → Playback → Downloads → App → About; Select opens the page with initial
  focus on its first control (Ranking profile, Signed-in devices, language chip, version block); Back returns focus to
  the row you came from (Playback, Downloads, App verified); a second Back goes to the rail (existing chain);
  Left/Right stays inside chip rows; language switch to Deutsch on TV updates the overview without a height change.

Screenshots (`docs/client/screenshots/SETTINGS/`):
- before: `web-before-overview.png`, `phone-web-before-overview.png`
- web desktop: `web-after-overview-{de,en}.png`, `web-after-{account,playback,app,about,two-factor}-de.png`,
  `web-after-{account,devices,profile}-en.png`
- web phone width: `phone-web-after-{overview,account,playback,email}-de.png`, `phone-web-after-{overview,two-factor,about}-en.png`
- Android TV: `tv-after-overview-en.png` (focus on Playback), `tv-after-overview-de.png` (focus restored to App),
  `tv-after-playback-en.png`, `tv-after-playback-connection-en.png`, `tv-after-account-en.png`,
  `tv-after-app-{en,de}.png`, `tv-after-about-de.png`

## Open issues / follow-ups

- No iOS/tvOS run (Apple TV focus restore relies on UIKit, unchanged mechanism); `pending-ios`.
- No screenshot of a problem state (red/amber dot) on a device: Dev World is always healthy; covered by
  `service-status-settings.test.tsx` (outage → summary "Usenet provider outage" + dot on the Playback row and entry).
- Light theme does not exist in the app (see Decisions).
- `/settings/profile` and the security form pages are reachable by URL on TV too; they render but are not linked there.
- Pre-existing failing tests on main: `progress-sync` (connectivity + player), date-dependent fixtures.
- Opened by URL, a form page sits on top of the overview (`initialRouteName: 'settings'`), so Done returns to
  `/settings`; without any history it replaces to `/settings/account`.
