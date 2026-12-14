# Viewer accounts and watch state

Streamarr can manage its own **viewer accounts** — the people who watch on your server —
and track their watch state: resume positions, played flags, play counts, continue
watching, next up, and history. It is the minimal, integrated counterpart to Jellyfin's
users and user data, and the foundation for a Streamarr-native viewer frontend.

The feature is an **optional module** and is **off by default**.

- It lives in its own module (`server/src/Streamarr.Server/Viewers/`) with its own tables
  (`Viewers`, `ViewerSessions`, `ViewerOneTimeCodes`, `ViewerRecoveryCodes`,
  `ViewerWatchStates`, `ViewerDownloads`, `ViewerConfig`).
- While it is disabled, every viewer endpoint (`/api/v1/viewer/*`) answers
  `404 module_disabled` and viewer tokens are rejected. Admins can still prepare
  accounts under `/api/v1/config/viewers`.
- Nothing about Jellyfin, the admin account, machine API keys, or Jellyfin playback changes.

## Viewers are not administrators

| | Administrator | Viewer |
|---|---|---|
| Stored in | `Users` | `Viewers` |
| Signs in at | `POST /api/v1/auth/login` | `POST /api/v1/viewer/auth/login` |
| Credential | Admin JWT / `streamarr_admin` cookie | Opaque `sva_…` access + `svr_…` refresh token, or the `streamarr_viewer` cookie |
| Reaches | Management UI, `/config/*`, everything | Only `/api/v1/viewer/*` |

The two worlds never overlap: a viewer token gets `401` on every admin or machine
endpoint, an admin JWT or machine API key gets `401` on every viewer endpoint, and a
viewer cannot sign in to the management UI even with the same username and password.
Every viewer response carries `"accountType": "viewer"`.

## Quick start

1. Open **Viewers → Settings** in the management UI and switch the module on.
2. Optional: choose an email mode. **Test outbox** captures messages in memory (shown in
   the test harness) so you can try password reset and sign-in codes without an SMTP
   server; **SMTP** delivers real mail.
3. In **Viewers → Accounts**, create a viewer. Leave the password empty to have one
   generated (shown exactly once); by default the viewer must replace it at first sign-in.
4. Open **Viewers → Test harness**. It behaves like a separate viewer app: it keeps its
   own tokens in memory, never uses your admin cookie, and logs every request. Sign in,
   play something in the simulated player, and watch continue watching, next up, and
   history update.

## Accounts and permissions

| Field | Meaning |
|---|---|
| Username | 3–32 characters (letters, digits, `.`, `_`, `-`), unique, case-insensitive. |
| Display name | Free text shown by clients. |
| Email | Optional. Needed only for password reset and sign-in codes. Addresses set by an admin count as verified; a viewer's own change is confirmed with an emailed code. |
| Age limit | `0`, `6`, `12`, `16`, `18`, or unrestricted. |
| Block unrated | With an age limit set, also block works without a known certification. |
| Allow transcoding | Off blocks **full video transcodes** in [playback](#playback) (including burned-in subtitles and reduced quality). A remux, which copies the video and may convert the audio, stays allowed. The catalog's playback prediction flags versions that would need a transcode (`transcoding_not_allowed`). |
| Usenet speed test | On (default) lets the viewer start the server ↔ Usenet speed test in the app (*Connection & diagnostics*); off answers `403 usenet_speedtest_not_allowed` and the app explains that the admin turned it off. Every viewer still sees the last shared result. |
| Max. concurrent streams | How many [playbacks](#playback) may run at once across the viewer's devices (empty = unlimited). |
| Downloads allowed | On (default) lets the viewer keep versions on a device for offline playback ([Downloads](#downloads)); off answers `403 downloads_not_allowed` and stops the viewer's file links at once. |
| Max. downloads at once | Download transfers the viewer may run at once across devices (1–10; empty = the server default, 2). |
| Ranking profile | Chosen by the viewer in the app (Settings → Wiedergabe → Bewertungsprofil); empty follows the server default. Admins set the default and whether viewers may choose under **Profiles** ([configuration](configuration.md#default-ranking-profile-and-viewer-choice)). |

Admins can also disable an account (all its sessions end immediately), unlock it after
too many failed sign-ins, assign or generate a new password, reset a lost authenticator,
sign the viewer out everywhere, read or clear its watch state, and delete it.

### Age limit

`GET /api/v1/viewer/access/{workId}` compares the viewer's limit with the work's TMDB
certification (US preferred, the same value Streamarr shows elsewhere). Certifications
map to a minimum age: US film (`G` 0, `PG` 10, `PG-13` 13, `R` 17, `NC-17` 18), US TV
(`TV-Y7` 7, `TV-PG` 10, `TV-14` 14, `TV-MA` 17), numeric systems such as FSK (`0`–`18`),
and BBFC-style values (`U`, `12A`, `15`, `18`, `R18`). If TMDB does not know the title,
a restricted viewer is denied (`rating_unavailable`); while TMDB cannot be reached (and the rating
is not cached) the request answers `503 catalog_unavailable` so the app can retry.

The same rule runs through the [catalog](#catalog): search results, home rows and the Movies/Series pages simply leave
out titles the viewer may not watch (and unrated ones when **Block unrated** is on), while
details, seasons and versions of such a title answer `403 age_restricted` with the reason.

## Sign-in and security

- **Password** sign-in with username or verified email. Passwords use the same versioned
  PBKDF2-SHA256 hashing as the admin account. The minimum length is configurable
  (default 8).
- **Authenticator apps (TOTP)** via [Otp.NET](https://github.com/kspearrin/Otp.NET):
  setup returns an `otpauth://` URI for a QR code; enabling it issues ten single-use
  recovery codes. Used codes cannot be replayed. Admins can reset a lost authenticator.
- **Email sign-in codes** and **password reset codes**: eight characters from an
  unambiguous alphabet (`ABCD-EFGH`), valid for 10 (sign-in) or 30 minutes, burned after
  five wrong attempts, at most five per hour. Requests for unknown accounts receive the
  same `202` answer, so the endpoint does not reveal who has an account. Username and e-mail address of
  one account are not linkable either: the only "wait" answer (`429`) is a cooldown per typed login, and
  asking by the other login while the account's code was just sent answers `202` without a second mail
  (at most one code per 30 seconds and five per hour per account, whichever login is used). Mail is sent with
  [MailKit](https://github.com/jstedfast/MailKit) off the request path.
- **Sessions** are per device: a short-lived opaque access token (default 60 minutes) and
  a rotating refresh token (default 30 days). Each refresh hands out a new pair. The
  previous refresh token gets that same pair again within 30 seconds (two tabs refreshing at
  once) and also later while the new pair is still unused — no request was authenticated with
  its access token and its refresh token was never presented — as long as the previous token
  is within its own lifetime. That covers an app killed after the server rotated but before it
  stored the new pair; if the replayed access token has expired meanwhile, a fresh one comes with
  the same refresh token. Once the new pair has been used, presenting the previous token — or
  any older one of the session — ends the session (`refresh_token_reused`, theft detection).
  A refused refresh says why: `refresh_session_expired` (refresh window over), `refresh_session_revoked` with
  `params.reason` (`signed_out`, `revoked_by_viewer`, `session_limit`, `admin`, `password_changed`,
  `account_disabled`, `token_reused`), or `refresh_token_unknown` (no session matches — e.g. a device restored
  from an old backup or emulator snapshot). Deleted sessions leave 30-day tombstones (refresh-token hashes,
  session/viewer id, reason) so old tokens keep their reason; lookups are by token hash only, and refusals are
  logged with case and ids, never with token material (see api.md → Refresh failures).
  Viewers see and revoke their devices; admins can revoke all of them.
- **Lockout** after repeated failures (default 10 attempts → 15 minutes). A locked
  account only says so when the correct password is supplied.
- **Rate limit** per client IP on all sign-in, code, and reset endpoints
  (`Streamarr:ViewerAuthAttemptsPerMinute`, default 20). Token refresh has its own limits: failed refreshes per client IP
  (`Streamarr:ViewerRefreshPerIpPerMinute`, default 60; a live session's token always passes) and per presented token
  (`Streamarr:ViewerRefreshPerTokenPerMinute`, default 10): `429 rate_limited` + `Retry-After`.
- **Browser clients** can pass `"useCookies": true` to receive HttpOnly,
  `SameSite=Strict` cookies scoped to `/api/v1/viewer` instead of tokens in JSON.
  Cookie-authenticated state changes require a same-origin `Origin` header.
- An admin-assigned password can require a change: until then every viewer endpoint
  except the profile, password change, device list, and sign-out answers
  `403 password_change_required`.
- **No caching of secrets**: every `/api` response carries `Cache-Control: private, no-store`,
  `Pragma: no-cache` and `Expires: 0` (one central rule, see `docs/api.md` → Caching). Native
  clients keep tokens in the platform keystore and must not let their HTTP stack persist
  responses: iOS `NSURLCache` stored a `no-store` second-factor response with both tokens in
  `Library/Caches/<bundle>/Cache.db`, so the app disables or clears its URL cache.

## Watch state

Clients report playback with `POST /api/v1/viewer/watch/progress`
(`start`, periodic `progress`, `stop`) using canonical work ids — `tmdb-movie-603`,
`tmdb-tv-1396-s01e01`. The rules follow Jellyfin's defaults and are configurable, with one
addition: two watched minutes always count as started, so a few minutes of a long movie still
land in continue watching (5 % of a two-hour movie would be six minutes):

| Setting | Default | Effect |
|---|---|---|
| Minimum resume | 5 % | Below it (and below two minutes), no resume point is kept. |
| Played at | 90 % | The work is marked played, its position resets, and the play count increases once per `playbackId`. |
| Minimum resumable length | 300 s | Shorter items never get a resume point. |
| Next-up window | 365 days | Series without activity for longer are left out of next up. |

- **Continue watching** lists works with a resume position, most recent first. Once a playback
  crosses the played threshold, later reports of that same playback (late or out-of-order progress,
  seeking back during the credits) leave the work played without a resume point, so it leaves
  continue watching and next up moves on to the next episode. Watching a played work again
  (a new `playbackId`) keeps it played and gives it a resume point that playback starts offer
  (`resumePositionTicks`). A replay inside the same playback counts the same way: once a report of
  the completing playback goes back below the minimum resume percentage, it starts a new viewing
  (later reports set a resume point again, the work stays played, reaching the end counts another play).
- **Next up** takes the furthest played episode of each recently watched series and
  suggests the first unplayed, already aired episode after it, crossing into the next
  season when needed. Episode lists come from TMDB (cached; no indexer searches). If
  TMDB cannot be asked for a series, the response sets `incomplete: true`.
- **Current episode of a series:** an episode with a resume point that was played more recently
  than the latest completion in its series (e.g. a replay of a watched episode) wins over next up —
  in next up, continue watching (which then shows only that episode of the series) and the series'
  `nextEpisode`. Next up never skips an episode without versions; it comes with `available: false`.
- **Offline reports** carry `occurredAt` (when the viewer really watched, at most 30 days back): they count at that time;
  a report older than the work's last activity never moves its position back, but reaching the end still marks it played
  (once per playback).
- **Played / unplayed** accept movie and episode ids, and also season (`tmdb-tv-1396-s02`)
  and series (`tmdb-tv-1396`) ids that expand to all aired episodes.
- A report that includes a `releaseId` (and optionally the stream token) is also passed
  on to the shared playback event stream with source `streamarr-viewer`, so
  notifications, playback ranges, and next-episode pre-downloads behave as they do for
  Jellyfin. A report with the `playbackId` of a [server playback](#playback) fills both in
  and doubles as that playback's heartbeat.

## My List

Each viewer has a list (`/api/v1/viewer/list`): every series they started lands on it automatically — also series
that next up dropped after the next-up window — and they can add movies, series and single seasons by hand. Each entry
shows a status (*want to watch*, *watching*, *caught up*, *watched*) and how far the viewer got (`S02E05 · 12/20`).
Removing a started series keeps it off the list for good unless the viewer adds it again.

When a caught-up viewer's next episode airs, the server watches for it to become **playable** — usable releases on
the indexers, not just a TMDB listing — and then flags the entry as new (`summary.newCount` drives the app's badge).
Weekly episodes and new seasons both count. The monitor is gentle on indexers: it searches only for caught-up viewers
whose next episode has aired, re-checks a season every few hours, stops at a daily cap and skips a pass while every
indexer is down. Settings: [configuration](configuration.md#my-list-new-episode-monitor); the operator can also get a
Pushover message (*New episode available* in the notification settings, off by default).

## Service status

The apps tell viewers when a problem is on the server's side, so they don't have to ask. A strip on Home, Search and
My List names the affected service — Usenet provider, release search (indexers), title info (TMDB) or the server
itself — since when, and what it means ("Playback may fail right now. It's the server, not your device."). Settings
starts with a status entry, and the Settings tab carries a dot during a problem. *Connection & diagnostics* opens with
a plain verdict: all fine means the viewer's own connection is the likely cause (with a speed test), otherwise what
does and doesn't work. When playback fails during a Usenet or server outage, the player's failure card leads with the
outage ("Server-side outage", not your device) and offers *Show server status* first instead of another version. Viewers never see names, hosts or error texts (`GET /api/v1/viewer/diagnostics/status`,
[API](api.md)). The server checks every few minutes on its own
([configuration](configuration.md#viewer-service-status)); with *Service outage / recovered* on in the notification
settings the operator gets one Pushover message when a problem has lasted two checks and one when it is fixed, and
the apps add "The admin is notified automatically."

## Streaming path and bitrate fit

*Connection & diagnostics* shows the streaming path as three stops — Usenet → server → this device — with the measured
speed of each leg, when it was measured, and the slower leg as the limit in plain words ("Your device is the bottleneck:
~38 Mbit/s → 4K remuxes will buffer"). *Measure everything* runs the server's Usenet test first and then the device's
own test, so they do not share the line. The device result is stored on the device (TV and phone differ); the Usenet
result comes from the server and is shared by everyone ([API](api.md#usenet-speed-test--diagnosticsusenet-speed-admin-and-viewer)).

The apps send their measured speed (at most 7 days old) with the versions list and with Play
(`measuredBandwidthKbps`). The server marks every version with `bandwidthFit`: it needs its estimated bitrate × 1.3
(headroom for the peaks of variable-bitrate video); `ok` when that fits the slower leg, `tight` when only the average
fits, `tooHigh` when not even that fits. The Usenet leg only counts for versions that are not already downloaded on
the server, the device leg not when the server would transcode anyway (it then sends its own bitrate). Versions that
are `tooHigh` rank below fitting ones, so *Recommended* and a plain Play pick a version that fits; nothing is hidden
and the viewer can still pick a `tooHigh` version. Without a measurement (or an older one) the sheet offers a speed
test instead of markers.

## Catalog

`/api/v1/viewer/catalog` is what a viewer app browses. It is a thin layer over what the server
already has — TMDB metadata, the viewer's watch state and the normal search ranking — so it
needs no extra setup beyond a TMDB credential and at least one indexer.

| What | How it works | Cost |
|---|---|---|
| Search | TMDB movie and series candidates for a query, as you type: exact title, then titles starting with the query, then every typed word starting a title word ("Ligh", "Leucht"); Turkish İ/ı count as i. Scripts written without spaces (Chinese, Japanese) match from the start of the title only. | TMDB only (cached) |
| Home rows | TMDB **trending** and **popular** movies and series. | TMDB only, cached for `Tmdb:DiscoverCacheTtlHours` (default 6 h) |
| Movies / Series pages | One page of TMDB discover for movies or series, filtered by genre and sorted by popular, top rated or newest, with paging; the genre list comes from TMDB. | TMDB only, each page cached like the home rows; genres for `Tmdb:CacheTtlHours` |
| Movie / series details | Metadata (incl. title logo, certification), the viewer's watch state, and for series the season list with played counts and the **next episode** to play (`start`, `next` or `resume`). | TMDB only (cached) |
| Season | Every episode with its watch state; with `availability=true` also how many versions each episode has. | TMDB only; `availability=true` runs one season-wide indexer search |
| Versions | The releases of a movie or episode the server would play, best first by the ranker score with the viewer's audio language, with parsed attributes (resolution, codec, HDR incl. Dolby Vision, audio, languages, size, estimated bitrate, age, health, local pre-download) and the recommended one. | One indexer search per movie or season, cached; none with `cachedOnly=true` |

- Rows, pages and search results are TMDB data: a title can appear there and still have no versions.
- Every title carries a **palette** (`tint` accent, `tint2` deep shade) extracted from its artwork in
  the background and cached; the first listing of a new title may come without it.
- List items carry a small **spec summary** (resolution, HDR, codec, audio) of the best version
  known from the last version lookup; it stays empty until someone opened the title's versions.
- When TMDB cannot be reached, the catalog says so (`503 catalog_unavailable`, retry) instead of
  answering "not found" or an empty list; home rows leave out only the rows that failed.
- Versions never contain NZB links, indexer names or keys.
- Version lists are cached for `Streamarr:ViewerVersionsCacheSeconds` (default 600 seconds) per
  movie and per season, shared by all viewers; a client can ask for `?refresh=true` (answered from
  the cache while a search runs or the list is younger than a minute). Health and
  local pre-downloads are always current: a release a playback just found dead drops out
  immediately.
- A client can send a compact device profile with the versions request to get a
  **predicted playback method** (`direct`, `remux`, `transcode`; `vlc` with `vlcAvailable=true`) per
  version. It is a prediction from the release name, labelled with every assumption it makes; the
  server decides for real when playback starts. Once the server has opened a release (a playback
  probe or a live stream), the prediction uses its real container instead of assuming MKV.
- **Versions follow the viewer's ranking profile.** The order is the ranker score of the profile in
  effect for this viewer: their own choice (Settings → Wiedergabe → Bewertungsprofil; stored per account), else the
  server default for movies or series, else the built-in Standard (resolution, source, codec, audio,
  size, …; Standard prefers 1080p over 2160p), not "highest resolution first". A profile's rejections
  apply too (e.g. a minimum custom-format score hides releases for its viewers only). The indexer
  results are searched once per movie or season with the server default and re-ranked per profile, so
  switching profiles never costs another indexer search. The same profile picks what a plain Play starts,
  which copy the next-episode pre-download prepares and whether My List flags a new episode as usable. Its language points are re-scored for the **viewer's audio language**: the
  languages the app sends (`audioLanguages`), else the app language (`Accept-Language`), else the
  profile's own (English). A German app therefore lists German releases above equally good English
  ones. `qualityRank` is this device-independent order.
- **Recommended depends on the device.** With a device profile, a version that plays without a transcode
  gains what its picture is worth on this screen: +50 per resolution step the device really shows above the
  profile's preferred resolution (Standard prefers 1080p, so a 4K file the TV plays as it is gets +50) and
  +15 when the screen shows its HDR. So a 4K HDR TV recommends the 4K HDR10 version, a 1080p screen or a
  4K file that needs a transcode keeps the profile's order. Each version's score then loses a few
  points for how it would play: direct 0, server remux 5, VLC 10, transcode 40. The list follows that
  order (`rank`), so a remux or transcode wins only when it is clearly better; at the same score direct
  beats remux beats VLC. A version the device cannot play at all comes last and is never recommended.
  A plain "Play" (playback without a version) starts the same pick for the device it sends, ranked by
  its preferred audio language, else the app language. The app sends the engine chosen in its
  capabilities settings (`engine=native|vlc`) with the list too — it only decides between equally good
  ways to play — so the list's first version is the one Play starts, and the player shows the playing
  version's place in that same order.
- **Downloaded versions come first.** A version already pre-downloaded for the viewer (`local: ready`)
  starts instantly, so it leads the list and is recommended whenever the device can play it.
- **A series stays on its release.** The next episode prefers the release the viewer played last: +40 for
  the same release (another copy of the season pack, the group's next episode), +30 for the same group in
  the same resolution and HDR, +15 for the same group in another resolution (so the group's 1080p pack does
  not tie with the 4K pack the viewer watched). Never a release in the viewer's language when the similar
  one is in another language, and never a downloaded one. The app marks these versions "Wie zuletzt".
- **One entry per release.** The same release name from two indexers (or a repost), within 2 % of the
  size, is listed once — the copy that is downloaded, else the one this episode last played, else the one
  being downloaded, else the healthiest. A pre-download of the next episode continues with the copy that is
  playing.
- **Best picture vs. this device.** The version sheet compares the best picture on offer (resolution,
  then HDR format, then the ranker's order; language and device play no role) with the best picture this
  device shows of any version (without a transcode when one plays so): a predicted downscale
  (`resolution_exceeds_limit`) or HDR→SDR conversion (`hdr_unsupported`, `hdr_tone_mapped`) is shown. When
  Play starts less than that, a third line names it ("Empfohlen 1080p · SDR – wie zuletzt gesehen" /
  "– sofort startklar"); when the sharper versions exceed the device's bandwidth limit it says so. The detail
  page compares the best picture with what the version Play starts shows here.
- **Cache-only lookups.** A screen that must not wait for an indexer search (the home hero) asks with
  `cachedOnly=true`: a cached list comes back ranked as usual, otherwise an empty list with
  `cacheMiss: true`, and the spec warm-up looks the title up in the background (once per cooldown) so a
  later request finds it.

See [API reference § 13](api.md#13-viewer-catalog-and-playback) for the contract.

## Playback

`/api/v1/viewer/playback` is how a viewer app starts watching. The app sends the work, optionally a
version, and what the device can play (a **device profile**: platform, its native or web player's
containers and codecs with limits, subtitle formats, HLS support, whether VLC is bundled, an
optional bandwidth cap) plus the viewer's preferences (engine, maximum height or bitrate, audio and
subtitle language, subtitle mode). The server then works asynchronously and the app polls a state
(a long-poll with `?waitMs=` answers as soon as it changes):

`queued → resolving → (fallback) → (repairing) → planning → starting → ready | failed`

- **Resolve** is the same pipeline the Jellyfin plugin uses: a Usenet health check, automatic
  fallback to the next healthy version when the chosen one is dead (every hop is listed in
  `attempts`), and a PAR2 repair with progress and ETA when nothing else is left (during play the
  playback's `repair` follows the live job until it is ready or failed). Without a version,
  the version recommended for the sent device profile plays.
- **Decision: the best player wins, a transcode is only the fallback.** The server probes the file and
  weighs every way to play it without a transcode — the device's own player playing the original file,
  the device's player via a server **remux** (video copied, audio copied or converted, text subtitles as
  WebVTT), **VLC** playing the original file (only when the app bundles it) — by what the viewer gets:
  picture first (resolution, HDR kept > base layer > SDR), then audio (as is > surround kept > downmix),
  then the selected subtitle. The engine chosen in the app's capabilities settings only decides between
  equally good ways. A full **transcode** comes last (only when the viewer may transcode; at the source
  height up to the viewer's, the device's and the server's limit, text subtitles as WebVTT, played by the
  device's own player even when the viewer prefers VLC). An engine the viewer picks in the player, or
  "Use VLC" after a failure, is forced for that playback (`forceEngine`). An engine that tone-maps HDR itself (VLC,
  browsers) gets HDR10/HLG files without a transcode; Dolby Vision plays from its HDR10/HLG base layer
  on a screen without Dolby Vision (profile 7 after a remux, only profile 5 is tone-mapped), and
  AC-3/E-AC-3/DTS the device passes through over HDMI is copied. The versions list predicts with the
  same decision. Image subtitles
  the device's player cannot show are played with VLC, else burned into a transcode, else left out
  (and said so). Audio and subtitle tracks follow the viewer's languages; forced subtitles for the
  audio language are the default.
- **Ready** carries the method, the engine, a URL, full track lists (what is delivered how) and
  the reasons for the decision as stable codes the app can translate. **Failed** carries an error
  code and what the viewer can do next (retry, another version, lower quality, use VLC).
- **URLs need no credentials.** They are capability paths on the server (`/api/v1/stream/…` for the
  original file, `/api/v1/transcode/…/master.m3u8` for HLS), so any player can open them. HLS URLs
  stop working when the playback ends; an original-file URL is the stream capability itself and
  works until it expires (24 h by default). A web app on another origin needs
  `Streamarr:ViewerCorsOrigins` ([setup](setup.md#7-configuration-reference-streamarroptions)).
- **Switching** audio, subtitles, engine, quality or version re-plans the same playback at the
  current position; the old URL keeps working for 30 seconds after the new one is ready. A player
  error can ask for the next method (`stepDown`).
- **Limits.** The age gate applies on start and on every switch (`403 age_restricted`). With
  **Max. concurrent streams**, a playback counts while it is prepared and while its app reports
  progress or its player fetches the HLS stream (within `Streamarr:ViewerPlaybackHeartbeatSeconds`,
  default 60 s); a second device at the
  limit gets `409 too_many_streams` naming the device that is playing, while the same device simply
  replaces its previous playback. Stopping (or `event: stop` in watch progress) ends the server's
  remux/transcode and frees the slot.
- **Ownership and expiry.** A playback belongs to the device that started it; everyone else gets
  `404`. Playbacks without polls, progress, switches or HLS fetches for `Streamarr:ViewerPlaybackIdleSeconds`
  (default 600 s) are stopped. They are kept in memory only.

The Dev World (`server/tests/Streamarr.DevWorld`) exercises all of it against real generated media;
`server/tests/Streamarr.DevWorld/tools/e2e_playback.py` plays every variant with Android TV, Apple TV,
Chrome and Safari profiles, and `tools/contract_check.py` checks the viewer API's real responses
(long-poll, switch errors, WebVTT in transcodes, HDR tone mapping, …) against `server/openapi/v1.json`.

## Downloads

A viewer app can keep a movie, an episode or a whole season on the device and play it without the server
(`/api/v1/viewer/downloads`, [API § 14](api.md#14-viewer-downloads)). Downloads belong to the viewer account, so the age
gate holds offline too.

- **Only what plays as it is.** A version is offered for download when its original file plays on this device without
  the server: the device's own player playing it directly, else VLC playing it directly (when the app bundles VLC). Never
  a remux or a transcode — nothing can convert the file offline. The list is the [versions list](#catalog) (same ranking
  profile, languages, copies merged, series affinity) with the downloadable versions first; the others are counted for
  an "only for streaming" footer. It is a prediction from the release name (`container_assumed` …); once the server
  opened a release, its real container and the exact size are known.
- **Seasons.** The season answer lists the season's packs (which episodes each covers — full and partial packs, as the
  season search matched them — the whole pack size and the share per episode) and every episode's candidates. A pack is
  downloaded episode by episode from the same release. "Pick one, the rest by similarity" asks the plan endpoint: per
  episode the downloadable release most like the picked one, with the same grades as the series affinity (same release
  → same group and picture → same group → best available). It follows the language of the version you picked — an
  untagged release brings the next untagged ones, a German pick German ones — even when your profile prefers another
  language; only an episode with nothing in that language falls back to your preferred language, with a note.
- **Preparing** works like a playback start: the version's health is checked on Usenet, a dead copy falls back only to
  another copy of the **same** release (never silently to a different version), the file is probed, and a **hard check**
  runs on the real file: if it does not play as it is on the device (a name that promised MP4 and AAC but hides an MKV with
  DTS), the download fails with `not_direct_playable` and the app suggests another version. Ready downloads carry the
  exact size, the file name, the engine (native or VLC) and the file's tracks (image subtitles only VLC shows are
  marked).
- **The file** comes from a long-lived link (`/api/v1/offline/…`, valid 30 days by default, renewable) that needs no
  sign-in header, so background downloaders can fetch it; it resumes with byte ranges, has a strong ETag and survives
  server restarts. The server opens the release again when the link is used after its stream session ended, and checks
  that it is still the very same file.
- **Records.** Every download is kept per viewer and device (state, release, size, bytes sent, created, finished, last
  transfer) until the app removes it; the device reports when it has the whole file. Admins see them, with live speed,
  under **Viewers → Downloads** and can revoke any. Retrying a prepare with the same `clientRef` from the same device
  returns the same download, also when the retries race.
- **Access ends when it is no longer allowed.** Turning downloads off, disabling the account, a tighter age limit that now
  excludes the title, the link's expiry, an admin revoke, `complete` and `delete` stop the link at once — an open transfer
  breaks off within 2 s and the next request gets `403 downloads_not_allowed`, `403 age_restricted`, `410 download_expired`
  or `404`. Turning downloads on again (or enabling the account) makes the same links work again.
- **Security sign-out vs. expiry.** A device that was signed out **for security** — an admin's "sign out all" or sign-out
  of that device, an admin password reset (also with "must change password"), an admin two-factor reset, a password reset
  by e-mail, or the viewer's own "sign out other devices", device sign-out or password change — loses its download links:
  they answer `410 download_revoked`, the records stay (`fileUrlRevoked`), and after signing in again the app renews each
  download and gets a **new** link to the same file (same ETag), resuming where it stopped. A download that was still being
  prepared becomes ready without a link and is renewed the same way; several renewals at once all get the same new link.
  The links are revoked in the same step as the sign-out itself, so they stay revoked even if the admin's browser was closed
  right after clicking, or the server stopped at that moment.
  Ordinary expiry of the sign-in
  (access or refresh token) and the app's own logout never touch the links, so a 30-day background download keeps going.
  Files already on the device stay there; that is the app's concern.
- **Never at the cost of someone watching.** Downloads use their own small share of the Usenet connections and wait
  behind playback reads, never fill the shared article cache the streams play from, and all downloads together are held
  to a low bandwidth (16 Mbit/s by default, or paused) while a live stream plays. Limits: 2 transfers per viewer and 4 on
  the server by default; downloads do not count towards **Max. concurrent streams**. See
  [configuration](configuration.md#viewer-downloads) and [architecture § 5.4](architecture.md#54-device-downloads-below-live-streams).
- **Progress made offline** is reported later with its real time (`occurredAt`): it counts at that time, never moves a
  position back that another device made later, and a finished viewing still counts as played — judged against the
  report's own duration (the offline copy may be another version) and counted once per playback, however often or late
  the report arrives (the last 32 completed playbacks of a work are remembered).

## Email delivery

| Mode | Behaviour |
|---|---|
| Disabled | No mail. Sign-in codes and password reset are unavailable. |
| SMTP | Real delivery through MailKit (host, port, `auto` / `none` / `startTls` / `sslOnConnect`, optional credentials, sender). The password is encrypted at rest and never returned by the API. **Send test email** reports transport errors directly. |
| Test outbox | The last 50 messages stay in memory and are visible to admins in the test harness (`GET /api/v1/config/viewers/outbox`). Nothing leaves the server. |

## API overview

See [API reference § 12](api.md#12-viewer-accounts-and-watch-state) (accounts and watch
state), [§ 13](api.md#13-viewer-catalog-and-playback) (catalog and playback), [§ 14](api.md#14-viewer-downloads)
(downloads) and the OpenAPI document for the complete contract.
