# Configuration

Streamarr starts with only an administrator account and a machine key. Real search and
playback require a provider, an indexer, and usually TMDB. Almost everything can be
configured from the management UI without editing files.

## The shortest working setup

| Item | Why it is needed | Where to configure it |
|---|---|---|
| Usenet provider | Supplies the NNTP articles that become the media stream | **Providers** |
| Newznab indexer | Finds releases and supplies NZB links | **Indexers** |
| TMDB credential | Finds canonical movies/series and supplies metadata and artwork | **Settings → General** |
| Quality profile | Decides which releases to accept and prefer | **Profiles** |
| VPN tunnel (optional) | Sends indexer (and, if you want, provider) traffic through WireGuard | **Tunnels** |

The built-in **Standard** profile is ready to use, so the first three entries are the
only source configuration needed for an initial test. Add a tunnel before the indexers if
indexer traffic must never leave your network unprotected: pick it as the indexer's route
when you create the indexer.

Use the **Test** action after adding a provider or indexer. A green container healthcheck
only means the Streamarr process is alive; these connection tests prove the external
credentials and addresses.

## Administrator and machine credentials

The Docker deployment uses two unrelated credentials:

- `STREAMARR_ADMIN_PASSWORD` bootstraps the `admin` account on a brand-new database.
- `STREAMARR_API_KEY` authenticates Jellyfin and other machine clients.

Changing the bootstrap password in `.env` does not reset an administrator who already
exists. Change that password in the management UI instead. Additional scoped machine
keys can also be created in **Settings → API keys**.

Provider passwords and indexer/API keys are encrypted before they are stored in SQLite.
The encryption keys live in the separate `streamarr-keys` volume, which is why that
volume must be backed up together with `streamarr-data`.

## Usenet providers

For each provider, enter the hostname, NNTP port, TLS setting, username, password, and
maximum connection count supplied by the provider. Port `563` with TLS is common; use
your provider's actual values.

Set **Advertised retention (days)** to the provider’s published retention (1–20,000 days).
A release gets a red **Beyond retention** chip when its known age exceeds the longest
retention of all enabled providers, including backup-only accounts. Leave the field
blank for unknown retention. The warning requires a value for every enabled provider
and does not affect release ranking or playback. For first-run configuration, use
`Streamarr:Providers:<index>:RetentionDays` (environment variable
`Streamarr__Providers__<index>__RetentionDays`).

Streamarr shares a global connection budget across search checks, playback, optional
pre-downloads, and repairs. Do not set a provider's connection count above the account
limit. If you have a block account or secondary provider, add it with a lower priority
and mark it as backup-only where appropriate. Streamarr can retry missing articles
through another configured provider.

## Newznab indexers

Add the indexer's Newznab API base URL and API key. The **Test** action reads its
capabilities and reports latency. Multiple enabled indexers are searched together; one
slow or unavailable indexer does not have to stop the others from returning results.

Only use indexers you trust. Streamarr accepts NZB links from the configured indexer
origin and applies size and content limits before parsing them.

### Indexer pagination and rate limiting

Searches fetch the first page before requesting later offsets concurrently. Results are merged in
offset order and duplicate GUIDs are discarded. A transient page failure retries that offset.
The indexer connection test remembers the advertised maximum page size for one hour. Searches
otherwise use `Streamarr:Search:DefaultLimit` (100) and always cap pagination at 100 offsets per
indexer.

| Setting | Default | Effect |
|---|---:|---|
| `Streamarr:Search:PerIndexerPageConcurrency` | 4 | Maximum in-flight page requests to one indexer, shared across searches. |
| `Streamarr:Search:PerIndexerRateLimitMilliseconds` | 1000 | Time to refill one request token. Set to 0 to disable token pacing. |
| `Streamarr:Search:PerIndexerRateLimitBurst` | 4 | Maximum accumulated request tokens per indexer. Use 1 for evenly paced starts. |
| `Streamarr:Search:PerIndexerSequentialCooldownSeconds` | 30 | After HTTP 429 and the advertised `Retry-After` delay, the indexer serves one request at a time for this long. Without a delay header, the server waits one refill interval, or one second when pacing is disabled. |

## VPN tunnels

Under **Tunnels**, import your VPN provider's WireGuard `.conf` (Mullvad, ProtonVPN,
Surfshark, PIA, AirVPN, Windscribe, IVPN, or any custom WireGuard server), wait for the
state `connected`, and run **Test** to see the exit IP. Then choose the tunnel as the route
of each indexer, and of a provider if you want its NNTP traffic tunneled too. A routed
provider or indexer whose tunnel is not connected fails immediately with "VPN down";
Streamarr never silently falls back to a direct connection. Details, states and
troubleshooting: [Built-in VPN tunnels](vpn.md).

## TMDB

TMDB powers title discovery, canonical movie/series identity, metadata, and artwork.
Streamarr accepts either a short v3 API key or an API Read Access Token. Add it under
**Settings → General** after the first login.

Without TMDB, the low-level release diagnostics can still inspect raw indexer results,
but normal title discovery and Jellyfin injection are intentionally limited.

Metadata language: `Streamarr:Tmdb:Language` (unset = TMDB's default, English) is the server's language — used for
the management UI, Jellyfin and every indexer search. Viewer apps may ask for another language per
request with `Accept-Language`; `Streamarr:Tmdb:ViewerLanguages` (default `de,en,es,fr,it,nl,pl,pt`)
lists the primary tags that are honoured, others get the server language. Each language has its own
TMDB cache entries; empty overviews and episode names fall back to English, a tagline is only shown in the
viewer's language (none otherwise). Indexers are
never searched with a viewer's translated title.

Country: `Streamarr:Tmdb:Region` (an ISO 3166-1 code such as `DE`; unset = TMDB's global behaviour) localises the
TMDB content to one country. It is also editable under **Settings → General → TMDB country**, applies
immediately and, once saved there, takes precedence over the configuration value. With a country set:

- movie "popular" and browse lists use TMDB's regional release data (`region`), so unreleased-in-your-country titles
  drop out of "newest";
- series lists use streaming availability in that country (`watch_region`, any rent/buy/stream type), because TMDB
  offers no other regional signal for series; origin countries are never filtered, foreign titles stay;
- "trending" rows, which TMDB cannot localise, become the popular titles that recently released (movies) or aired
  (series) in that country;
- age ratings prefer that country's certification, then the US one, then any other (this feeds the viewer age gate);
- searches are unaffected, so any title can still be found.

Each country has its own TMDB cache entries.

## Quality profiles and release selection

The Standard profile gives sensible defaults. A profile can prefer resolutions,
sources, codecs, languages, release groups, size ranges, and custom formats. It can
also reject releases before scoring them.

Use **Search → Release diagnostics** to understand a choice: it shows accepted and
rejected releases, parsed details, the score contribution of each rule, and the exact
rejection reason. The profile editor can preview unsaved changes against a sample
search.

Existing Sonarr or Radarr profiles and supported custom-format scores can be imported.
Review the preview before saving because Streamarr intentionally supports the portable
selection rules, not every file-management setting from an `*arr` application.

See [Ranker tuning](ranker-tuning.md) for worked examples.

### Default ranking profile and viewer choice

**Profiles → Default ranking profile** picks the profile everything ranks with unless something chooses
its own: viewers who follow the server, Jellyfin and searches without a profile. Optionally pick a
different one for **Movies** or **Series** (only profiles that apply to that media type are offered); a
profile limited to one media type never ranks the other, which then uses the general default or
Standard. The list marks the profile in use with a **Default** (or **Movies default** / **Series
default**) badge. Fresh installs rank with Standard as before.

**Viewers may choose a profile** (on by default) lets each viewer account pick its own profile in the
app (Settings → Wiedergabe → Bewertungsprofil / Playback → Ranking profile); the choice is stored per account, so TV, phone and
web rank alike. Turn it off to make the server default binding for everyone — stored choices are kept
for when you turn it back on. Give profiles a short **Description for viewers** ("Prefers 4K HDR",
"Saves bandwidth"); the app shows it with the profile's derived traits. Deleting a profile moves its
users back to the server default. Changes apply immediately, without a restart.

## Cache, pre-downloads, and disk use

Streamarr streams on demand, but it is not a zero-disk application. The data volume can
contain:

- the SQLite database and encrypted configuration;
- cached NZB documents and media metadata;
- retained stream materializations;
- optional current-file and next-episode pre-downloads; and
- temporary or retained PAR2 repair artifacts.

The caches are bounded and configurable. The optional pre-download policy can finish
the current item after playback begins and prepare the next TV episode after a watch
threshold. It runs at lower priority than active playback and is disabled by default.

Configure it under **Settings → Pre-download**. Pay particular attention to the cache
path, minimum free-space reserve, concurrency, and next-episode threshold on a small
disk.

## Fallback and PAR2 repair

Before playback, Streamarr checks whether a release is still available and can try the
next suitable release automatically. During playback it can also fail over between
providers. When articles are missing and no healthy alternative is available, the
repair pipeline can reconstruct supported releases from their PAR2 data.

The default repair policy favors a healthy alternative before doing repair work. The
**Repairs** page shows active jobs, progress, limits, and retained artifacts. Repair can
consume significant temporary disk space and provider bandwidth; review the advanced
limits before changing its defaults.

## Jellyfin plugin settings

The plugin needs two values:

- **Core Server URL** — reachable by the Jellyfin server itself; and
- **API key** — the machine key, not the administrator password.

Playback devices never contact Core directly: every stream is served by Jellyfin itself
(a server-side remux of the opened Core stream), so Core can stay on a private network
that only the Jellyfin host reaches.

Search interception is opt-in. When enabled, failures and timeouts deliberately fall
back to Jellyfin's native results. Keep the plugin and Core versions matched and check
[Jellyfin compatibility](jellyfin-compatibility.md) before upgrading Jellyfin.

## Optional integrations

### Indexer-only HTTP proxy (legacy)

Prefer the [built-in VPN tunnels](vpn.md). For an existing Gluetun setup, `INDEXER_PROXY`
(an `http://` proxy the Core container can reach, for example `http://gluetun:8888`) still
routes Newznab capability checks, searches, and NZB retrieval of indexers that have no
tunnel through that proxy. TMDB and NNTP traffic stay direct. If the configured proxy
fails, Streamarr does not silently retry those indexer requests outside it.

### Pushover notifications

Under **Settings → Notifications**, add a Pushover application token and user/group key,
then send a test. Notifications for playback, failures, outages, and recovery are
individually configurable and are delivered outside the playback request path.

### Viewer accounts

Streamarr can manage its own viewer accounts with watch state (resume, played, next up)
for a future Streamarr-native viewer app. The module is off by default; switch it on in
**Viewers → Settings**. Viewer accounts are separate from the administrator and cannot
sign in to the management UI. For password reset and sign-in codes, configure SMTP or use
the in-memory test outbox. See [Viewer accounts and watch state](viewers.md).

### Viewer downloads

Viewers can keep versions on their devices for offline playback (the app's *Herunterladen*; on by default for every
account, switch it off per viewer with **Downloads allowed**). The server stores no file: it passes the bytes through
from Usenet and keeps a record per download. Limits and the priority below live streams sit in **Viewers → Settings →
Downloads** (`PUT /api/v1/config/viewers/settings` → `downloads`, saved with the viewer settings, applied at once):

| Setting | Default | Meaning |
|---|---|---|
| At once per viewer (`maxActivePerViewer`) | 2 | Transfers one viewer runs at once; a viewer's own **Max downloads at once** wins. More answer `429 too_many_downloads`. |
| At once on the server (`maxActiveGlobal`) | 4 | Transfers of all viewers together. |
| Preparing at once (`maxConcurrentPrepares`) | 1 | Downloads being resolved and probed at once, so playback starts keep the resolve slots (`Streamarr:MaxConcurrentResolves`). |
| Usenet connection share (`connectionSharePercent`) | 25 % | Share of `Streamarr:ConnectionBudget` download transfers may hold; they always enter the budget at low priority, behind playback reads. |
| Bandwidth while someone watches (`bandwidthWhileStreamingKbps`) | 16 Mbit/s | All downloads together while a live stream plays (a player, or a remux/transcode reading its source); `0` pauses downloads until the stream ends. |
| Bandwidth otherwise (`bandwidthKbps`) | unlimited | All downloads together while nobody watches; `0` = unlimited. |
| File links valid for (`capabilityDays`) | 30 days | Lifetime of a download's file URL; the apps renew it. |

Download transfers never use the shared decoded-article cache (`Streamarr:SegmentCacheSizeMb`), never count towards
`Streamarr:MaxConcurrentStreams` or a viewer's **Max concurrent streams**, and their stream sessions do not take
`Streamarr:EphemeralCacheSizeMb`. **Viewers → Downloads** shows the live transfers with their speed, whether live streams
hold them back, and every stored download per viewer (revoke stops its link at once). Details: [viewers.md](viewers.md#downloads),
[api.md § 14](api.md#14-viewer-downloads).

Download preparations (resolve, health check, probe) run under the same priority: their Usenet commands go through the
download share at low priority, and they hold at most all but one of `Streamarr:MaxConcurrentResolves` (with a single
resolve slot nothing can be kept back), so a playback start always finds a slot. At `Streamarr:MaxSessions` a download
never displaces a playback session; its file request answers `503 download_source_unavailable` with `Retry-After` instead.


### Spec warm-up (viewer cards)

Viewer cards show the best version's quality (e.g. "4K · DV · Atmos"). So that cards carry it before anyone opens
the title, Streamarr looks up versions in the background for titles shown in the viewer home rows, browse pages,
continue watching and next up (one season per series). The lookup is the normal indexer search and ranking, so
**each one costs indexer API hits**; it never runs while a list request waits. Specs appear on the next list fetch.

| Key | Default | Meaning |
|---|---|---|
| `Streamarr:SpecWarmup:Enabled` | `true` | `false` switches the warm-up off (cards then get a spec only after a title was opened). |
| `Streamarr:SpecWarmup:Concurrency` | `2` | Lookups running at once. |
| `Streamarr:SpecWarmup:CooldownHours` | `24` | Minimum time before the same title is looked up again. |
| `Streamarr:SpecWarmup:DailyCap` | `200` | Maximum titles looked up per UTC day. |

As environment variables: `Streamarr__SpecWarmup__Enabled=false` and so on.

### My List new-episode monitor

The viewers' My List flags series with a new episode once that episode has usable releases. A background monitor checks
the listed series of caught-up viewers: TMDB (cached) says whether the next episode aired, and only then a season
version lookup (an indexer search) says whether it is playable. Ended, fully watched series are not polled.

| Key | Default | Meaning |
|---|---|---|
| `Streamarr:MyList:MonitorEnabled` | `true` | `false` stops the monitor (no searches); the list itself keeps working, just without new flags. |
| `Streamarr:MyList:IntervalMinutes` | `30` | Minutes between passes. |
| `Streamarr:MyList:StartupDelaySeconds` | `120` | Delay after startup before the first pass. |
| `Streamarr:MyList:Concurrency` | `1` | Season lookups running at once. |
| `Streamarr:MyList:DailyCap` | `150` | Maximum season lookups per UTC day. |
| `Streamarr:MyList:RecheckMinutes` | `180` | Minimum time before an aired episode without usable releases is searched again. |
| `Streamarr:MyList:StaleAfterDays` | `14` | Episodes that aired longer ago and still have no release are searched once a day. |
| `Streamarr:MyList:FinishedRecheckDays` | `7` | How often an ended, fully watched series is looked at again. |

### Viewer service status

Viewer apps show a banner when search, Usenet, metadata or the server have a problem
(`GET /api/v1/viewer/diagnostics/status`). A background check keeps it current; it reuses the shared dependency
snapshot (`DeepHealthCacheSeconds`) and the probes' own timeouts, one check at a time.

| Key | Default | Meaning |
|---|---|---|
| `Streamarr:Diagnostics:StatusRefreshSeconds` | `180` | Seconds between background checks (clamped to 60–900); `0` turns the refresher off (the status is then checked on request through the snapshot cache). |
| `Streamarr:Diagnostics:StatusStartupDelaySeconds` | `30` | Delay after startup before the first check. |
| `Streamarr:Diagnostics:NotifyAfterChecks` | `2` | Consecutive checks an outage (and its recovery) must last before the opt-in Pushover "service outage / recovered" message. |

### Viewer web app

The Docker image also serves the viewer web app at `https://<server>/watch`. It reads the export
from `ViewerWebPath` (default: a `viewer-web` folder next to the app, `/app/viewer-web` in the
image). When that folder has no `index.html`, `/watch` is simply not served.

### Jellyfin logs in Streamarr

The Logs view always includes a bounded, sanitized Core feed. It can optionally merge
relevant Jellyfin warnings and Streamarr-related entries when a Jellyfin administrator
API key and server URL are supplied. Treat that key as an administrator secret.

### Viewer version lists

Version searches are shared per movie or season. Each result is ranked for the viewer and device.
These settings use the `Streamarr:` prefix.

| Setting | Default | Effect |
|---|---:|---|
| `ViewerVersionsCacheSeconds` | 600 | Fresh lifetime for a complete list, counted from search completion. Set to 0 to disable retention of settled results. |
| `ViewerVersionsIncompleteCacheSeconds` | 90 | Fresh lifetime when some requests failed, limited by the regular cache TTL. An all-failed background refresh also waits this long before trying again while the old list is usable. |
| `ViewerVersionsMaxAgeSeconds` | 3600 | Hard age limit in seconds. Once reached, requests wait for a new search to finish. |
| `ViewerVersionsMaxIndexerPages` | 8 | Page cap per indexer for a viewer movie or season search, including the first page. |
| `ViewerVersionsMaxResultsPerIndexer` | 800 | Release cap per indexer before viewer ranking. |
| `ViewerVersionsSoftDeadlineSeconds` | 3 | After this much indexer time, a cold picker request can show the ranked results from the pages received so far. The shared search then fills the cache. Set to 0 to wait for the full search. |

A regular picker request for an expired list below the hard age limit serves that list while one
background search refreshes it. Explicit refreshes and consumers such as season availability wait
for the settled result. Page and result caps apply to viewer searches and leave the general search
page guard at 100.

## Advanced reference

The exhaustive option table, environment-variable mapping, development settings, and
resource limits remain in the [advanced setup reference](setup.md#7-configuration-reference-streamarroptions).
For network and lifecycle settings, continue with [Operations](operations.md).
