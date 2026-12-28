# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). The addon version lives in
`package.json` and `src/version.ts` and is shown in the Stremio manifest.

## [Unreleased]

### Added

- **Local index merge for platform tags, missing names and Arabic audio:** `npm run merge:elcinema`
  enriches existing local elCinema works in place from Shahid-artwork-index and Watcher-Data
  (Netflix, Prime Video, Shahid, STARZPLAY, TOD): fills missing Arabic/English names, adds
  bounded canonical `platforms` tags and flags `arabicAudio` from Watcher-Data full feeds using
  strict title/type/year matching. No works are added and existing names are never overwritten.
- **Full Arabic hamza folding and word-order matching:** normalization now folds all hamza forms
  (`أ إ آ ٱ→ا`, `ؤ→و`, `ئ→ي`, dropping standalone `ء`) while Franco transliterations keep their
  original carriers, and Arabic-script release names match title words in any order (ignoring the
  definite article) as a fallback after the ordered skeleton match.
- **Local elCinema resolution for Arabic catalog slugs:** readable Arabic slug ids resolve through
  the local elCinema catalogue's IMDb/TVDB ids and names before any Cinemeta/TMDB/TVDB/elCinema
  search request; Cinemeta metadata is still fetched when the IMDb id is known.
- **Streaming platform tags:** release names are parsed for streaming platforms (`Shahid`, `Yango`,
  `Watch It`, `OSN`, `STARZPLAY`, `TOD`, `Netflix`, `Prime Video`, `Disney+`, `Apple TV+`, `HBO Max`,
  `Paramount+`, `Hulu`, `Peacock`), stripped from the clean title, and exposed as `{stream.platform}`
  in stream name/description templates.

- **Arabic film and series search:** Arabic titles are normalized (hamza/ya/ta-marbuta and
  diacritics) and expanded into Franco/Arabizi spellings, so releases named in Arabic, Franco or
  English match the same work. An elCinema bridge (cached, sequential with 429 backoff) maps
  Arabic titles to their Latin/English names and Latin Cinemeta titles back to Arabic and
  transliterated names. Sources (TPB, Knaben, BitSearch, Torrents-CSV, YTS, EZTV, Nyaa, Archive,
  Torznab/Newznab, Prowlarr, Easynews, own index, file/WebDAV/RSS search) query alternative
  spellings and dedupe results, Easynews tries Latin spellings first and stops at the first match
  (for Arabic-audio searches it checks Arabic spellings/episode forms and prefers dubbed copies),
  and Cinemeta catalog search falls back to elCinema Latin names for Arabic queries. Stream and
  catalog enrichments wait at most 800–900 ms for a cold elCinema lookup and keep warming the
  cache in the background, while the meta request prefetches the bridge so playback usually finds
  it already cached. When keys are configured (Configure fields or `TMDB_API_KEY` /
  `TVDB_API_KEY`), series resolve English/Arabic titles from TheTVDB first (TMDB fallback) and
  movies from TMDB first; elCinema is queried only when the primary source returns no usable name.
  TMDB/TVDB search titles also seed Cinemeta catalog search for Arabic queries.
- **Optional local elCinema catalogue:** Quantum can read a small v1 JSON index of Arabic-language
  film/series titles (Arabic and English names, year, type, work id) produced by the separate
  `elcinema-index` tool via `ELCINEMA_INDEX_FILE` (default `.quantum-elcinema-index.json`,
  `/data/elcinema-index.json` in Compose). Exact Arabic/Latin lookups answer instantly with no
  network request, preferring the requested year/type and never mixing sequels; the live elCinema
  bridge remains the fallback on a miss or when the file is absent. Only names and identifying
  metadata are stored; the crawler lives outside Quantum and is not loaded by the server. See
  `docs/elcinema-index.md`.

### Fixed

- **ArabP2P detail-page magnet reuse:** when a search result's detail page already exposes a
  complete magnet (info hash and tracker announce URL), Quantum builds the stream from that
  metadata and caches it instead of requesting `download.php`, so repeated searches avoid consuming
  the account's limited daily torrent-download quota unless the magnet is missing or incomplete.
- **Easynews NNTP fallback for Atlas NZBs:** if an NZB Atlas/Newznab release is missing from the
  Easynews web search index, Quantum reads the NZB, selects the matching video file and relays its
  yEnc segments on demand through the visitor's Easynews NNTP account with HTTP Range support. No
  video is written to disk and no background download continues after the player disconnects, so
  Atlas releases such as `طالع نازل` play through Easynews without filling the addon server's disk.
- **Cached debrid library fallback:** when a stream search finds no playable result or only Usenet
  releases (for example on TorBox plans without Usenet and titles missing from Easynews), Quantum
  reads the visitor's own debrid library as a read-only fallback. Season packs are matched down to
  the requested episode file, cached TorBox/Real-Debrid releases lead the stream list, and TorBox
  file id `0` now resolves correctly. This makes cached episodes such as `طالع نازل` play even when
  the tracker's daily torrent-download quota is exhausted.
- **Arabic catalog search and Easynews playback:** catalog search for an Arabic series with a
  colon subtitle (`طالع نازل: الحب اللي كان`) now resolves the base title before querying
  TVDB/TMDB, so it returns the right series instead of fuzzy unrelated matches. NZB Atlas playback
  through Easynews also searches the Atlas release's own filename when catalogue aliases differ,
  and NZB cards show Easynews as the Usenet backend when it is configured.
- **Arabic series/movie results:** Cinemeta works with Arabic metadata now load their full Arabic
  title (including subtitles such as `طالع نازل: الحب اللي كان`) from the public TMDB page by id
  without an API key, keep the short/original title forms and use the Cinemeta release year, so
  ArabP2P, NZB Atlas and Easynews all receive the right Arabic aliases. ArabP2P no longer forces
  only `SxxExx` for series: it searches the short Arabic title and `الحلقة N`/bare forms and puts
  matching rows ahead of generic foreign hits. Newznab/Atlas adds Arabic episode-name fallback
  queries, Easynews searches punctuation-free Arabic episode forms, and scoring rejects foreign
  releases that only share a generic translated word, skeleton collision or wrong year. ArabP2P
  now caches downloaded torrent metadata, fetches only relevant episode rows, stays under the
  tracker's downloads-per-minute limit and stops retrying once its daily download cap is hit.
  NZB Atlas/Newznab series search falls back to free-text `Title SxxEyy`/`الحلقة N` queries when
  `tvsearch` returns nothing, keeps canonical/folded aliases within the title budget, and recognizes
  `AKA` alternate release titles, so dubbed series episodes show up; Easynews exact-release lookup for
  NZB playback tries the release filename first and treats empty responses as no results, and the
  TorBox Usenet plan error explains when the NZB is missing from Easynews. CNCVerse wrapped
  catalog ids resolve their Arabic title from the embedded URL slug, and debrid library search
  matches Arabic alternative titles too. Other adult catalog ids now expose their direct links:
  packed `jstrm:`/`jstrg:` entries use their embedded info hashes, and `pornrips:` entries resolve
  the PornRips page's public `.torrent` info hashes (so TorBox-cached scenes appear in Quantum).

- **Ordinary searches with `showInMain`:** enabling "Include adult sources in ordinary
  searches" now adds the adult pool alongside mainstream sources instead of turning the whole
  query adult-only, so Arabic films and series still reach NZB Atlas and Easynews while adult
  catalog items keep finding their sources.
- **No automatic debrid downloads by default:** `playback.autoCache` and
  `playback.prefetchNext` now default to `false`, so searching or playing a title no longer sends
  releases to TorBox/Real-Debrid in the background unless the visitor explicitly opts in.
- **Foreign titles and stopword names:** releases for titles made only of stopwords (such as
  `From`) are scored with their raw tokens, and Arabic metadata translations no longer switch a
  known English/foreign work into Arabic-audio-only mode, so foreign films and series keep their
  normal streams. NZB Atlas transliterations strip apostrophes (`Tale' Nazel` → `Tale Nazel`) and
  ignore unrelated free-text hits, so Arabic series such as Talea Nazil find their Atlas episodes.
- **Arabic search speed and aliases:** TMDB/TVDB alternative titles now drop translations in
  unrelated scripts/languages (Hebrew/CJK/Thai/Finnish/etc.) and keep Arabic/English/Turkish
  names within a small budget, source title budgets always keep the catalog title even when many
  aliases exist, and NZB Atlas playback falls back to the closest Easynews episode release when the
  exact NZB name is absent, so Usenet streams play through Easynews instead of hitting a TorBox
  plan error. Easynews caches search terms per server client for 10 minutes, bounds Arabic
  searches to a small spelling budget, and stops on HTTP 429 instead of retrying the quota; NZB
  Atlas TV searches run sequentially and its slow free-text episode fallback pairs the
  canonical/original Latin titles first and combines both results. Stream searches now cap
  best-effort public torrent indexes at 2.5 s, Easynews at 5 s and private/Arabic sources at 7.5 s, aborting slow
  requests instead of letting one slow tracker hold the whole response for 30–60 s; the default
  debrid cache-check budget is 1.5 s, and known non-Arabic/Turkish works skip the alternative-title
  lookup entirely. No-key profiles read TMDB's public `/titles` page for release-friendly
  transliterations (`Tale' Nazel`), and NZB Atlas pages are cached for five minutes with one fast
  TV-search attempt before the free-text fallback; inside a fallback pair, a slow sibling query is
  aborted as soon as the other returns a relevant release.

- **Tarboosh/TMDB catalog ids:** the no-key TMDB page fallback no longer gets a 403 from TMDB's
  CDN, Tarboosh ids request their Arabic title, and that title joins the search aliases so
  Arabic-audio filtering applies to dubbed Turkish catalog entries.
- **Easynews Arabic dub search:** Arabic-audio searches try Arabic-script titles and
  original-title aliases ahead of the English catalog title, continue instead of stopping on
  foreign-audio matches, parse `الحلقة N`/ordinal episode markers, and retry Arabic
  episode/title spellings when `SxxExx` finds nothing.
- **Configure language choices:** choosing a "Second choice" language while "Preferred language"
  is "Any language" no longer promotes it into the preferred slot on save (which could turn on
  language-only filtering and hide results). The second-choice select is disabled and cleared
  until a preferred language is chosen.

## [1.13.11] - 2026-12-18

### Fixed

- **K2S/file search quality:** technical tokens (`1080p`, year, codec) no longer inflate title
  coverage, so generic K2S spam titles cannot rank above real releases; generic clickbait titles
  are demoted, and duplicate same-host titles (including listing `- Page N` variants) collapse
  in `/api/files`, the PWA/Android companion search and `/files` (extra same-host mirrors stay
  available under a "more links" disclosure instead of a wall of identical K2S buttons).
- **Deeper K2S discovery:** PornBB preset archives were deepened (PornBB HD/XXX Videos 16 pages,
  movies/mega threads 12, models/amateur 8, VR/webcam/vintage 6) and the dork pool gained
  K2S/Keep2Share-focused adult and mainstream queries.

## [1.13.10] - 2026-12-18

### Fixed

- **TPB source latency:** The Pirate Bay movie searches no longer append the year (common year
  tokens such as `1999` stall apibay's search backend); series keep `SxxExx`, and a stalled
  request is a single 6 s attempt instead of an 18 s double-timeout inside stream searches.

## [1.13.9] - 2026-12-18

### Fixed

- **File-index crawling:** thread discovery scans the whole listing and skips already-harvested
  and sticky rules threads before spending its budget (PornBB sections had stalled at 0 new links
  once their first page of threads was remembered), canonicalises `#post` quote links, the Google
  dork backend honours the scheduled result page, Atom feeds prefer `rel="alternate"` links, and
  the CAPTCHA-gated HDEncode preset (always 0 links) was removed.
- **Release tagging:** ambiguous words such as *teen*, *feet* and *trans* no longer mark
  mainstream titles (`Happy Feet`, `Teen Titans`, `Teen Wolf`, `A Trans Story`) as adult; bare
  `WEB`, `HDRip`, spaced `H.264`/`H.265`, `DDP.5.1` audio and `EP04` markers are recognised;
  file-index language filters read the filename when the stored title is a generic heading.
- **Debrid provider failure paths:** AllDebrid, Debrid-Link, Premiumize and Offcloud now report
  401/403 keys as rejected/expired with the provider name, retry 429/503 once honoring
  `Retry-After` on every request method, refuse to blind-add a magnet/transfer/cloud request when
  their list/history read fails, reuse an existing Premiumize transfer by hash, and fail cleanly
  on malformed or empty responses. Added a failure matrix across the four providers.

## [1.13.8] - 2026-12-17

### Fixed

- **Companion PWA polish:** loaded posters are no longer covered by the placeholder film icon
  (the fallback now sits behind images and adult badges), home cards stop repeating the year
  (`2026 · 2026`), episode files in the new-files row open as series, and the phone search
  placeholder no longer truncates.
- **Mobile site UX:** the phone header shows all four navigation sections without clipping, the
  file-search host/quality filters stay on one swipeable row so results sit above the fold, and
  the Configure page no longer emits a duplicate hidden language field.
- **Phone companion layout:** home stats and quick actions stay one swipeable line so the first
  poster row and its titles clear the fixed tab bar.

### Changed

- **Quantum Discover 1.1.0 (Android):** 48 dp touch targets, outlined rounded inputs, a loading
  spinner, stale-response protection, recycled result rows, tablet/landscape gutters, saved
  query/mode/results across rotation, and a query-specific empty state. The served debug APK and
  README screenshot were refreshed.

## [1.13.7] - 2026-12-17

### Fixed

- **TorBox failure paths:** API 401s report a rejected/expired key with the TorBox reason,
  429/503 responses retry once honoring `Retry-After` across torrent/usenet/web download and
  cache-check requests, account-list timeouts no longer fall through to a duplicate torrent add,
  and malformed/empty responses fail cleanly. Added TorBox failure-matrix tests alongside
  Real-Debrid (invalid key, timeout mid-list, 429 retry without duplicate adds, malformed JSON,
  empty files/cache).

## [1.13.6] - 2026-12-17

### Changed

- **File-host index cap raised from 100,000 to 1,000,000 entries** (`FILE_INDEX_MAX_ENTRIES`),
  keeping the existing 30% safe/mainstream reservation; merge benchmark uses the shared cap
  constant. Docs updated.

## [1.13.5] - 2026-12-17

### Fixed

- **Cold file-index safety filter (#10):** the mainstream-release classifier regex had ambiguous
  nested quantifiers that backtracked catastrophically on long index titles (27 s to classify the
  100k live index on a local copy). Rewrote the scene-style pattern with disjoint token/separator
  classes and bounded repeats; classifying the same live index now takes ~0.12 s. Added a
  pathological-title regression case.

## [1.13.4] - 2026-12-17

### Fixed

- **Real-Debrid failure paths:** API errors are reported with the provider's reason (`bad_token` /
  key rejected, 429/503 retried once honoring `Retry-After`), account-list timeouts no longer fall
  through to a blind `addMagnet` that could duplicate a torrent, and cache checks retry rate limits
  before falling back to on-demand resolution. Added a Real-Debrid failure-path test matrix
  (invalid/expired key, 429 with `Retry-After`, timeout mid-list, malformed response, empty
  results/files/links, no duplicate add).

## [1.13.3] - 2026-12-17

### Fixed

- **File-search typo fallback speed (#10):** the fuzzy fallback now uses an allocation-free
  within-one-edit check instead of allocating Levenshtein arrays for every token of every entry,
  cutting the 100k-entry cold no-match search from seconds to sub-second locally (and keeping the
  mtime-aware index cache from v1.13.2).

## [1.13.2] - 2026-12-17

### Fixed

- **File-search cold-path regression (#10):** the file index now remembers the index file's mtime
  and reuses its parsed entries plus per-entry search-doc cache until the file actually changes
  (external `index:files` runs and refreshes still reload within the 30 s freshness window),
  instead of rebuilding 100k-entry search docs every 30 s.

### Changed

- **QA instrumentation:** deep smoke now enforces PWA budgets (`/app` initial weight ≤ 250 KB,
  first-interactive proxy ≤ 2 s, player-start proxy ≤ 2.5 s); refreshed performance budgets and
  test count in `AGENTS.md`; added versioned QA evidence in `docs/qa/` (speed log, release QA,
  incident log).

## [1.13.1] - 2026-12-17

### Fixed

- **FileJoker login and key check:** the account login now posts the AJAX login form with
  `X-Requested-With: XMLHttpRequest` and accepts FileJoker's `data-status="ok"` / `xfss` responses,
  detects captcha blocks with a clear message, and "Check my keys" explains that website accounts
  have no API key (use email/password or a browser session cookie) instead of silently doing
  nothing for a reseller key.
- **TorBox integration:** cache checks now retry `429`/`503` with `Retry-After` (so cached TorBox
  releases are not missed during rate limits), cached-only adds only fall through on
  `DOWNLOAD_NOT_CACHED` instead of duplicating requests on auth/other errors, web-download
  creation sends the documented `application/x-www-form-urlencoded` body, hashes are normalised
  case-insensitively, and completion relies on TorBox's presence/finished flags rather than the
  unreliable `completed` download state.

### Added

- **Companion PWA player keyboard and TV-remote controls:** Space/K or MediaPlayPause toggles
  playback, MediaPlay/MediaPause work directly, Left/Right seek 10 s (Shift: 30 s), Up/Down adjust
  volume, M mutes and F toggles fullscreen. Existing client-side resume memory and handoff are
  covered by the PWA smoke assertions.

### Changed

- Configure → Advanced → Releases cached ahead now states the privacy posture: auto-cache runs in
  the background with the visitor's own debrid account and stores nothing on the Quantum server.

## [1.13.0] - 2026-12-17

### Changed

- Merged Dependabot upgrades: TypeScript `7.0.2`, `@types/node` `26.6.11`, and the production
  Docker image moved to `node:25-alpine`.
- Added a read-only Alchemi review workflow for pull requests.

### Added

- **Optional own-index source (`QNTM_CORE_URL`):** self-hosters running
  [`qntm-core`](https://github.com/amiriteorg/qntm-core) can point the addon at its API; indexed DHT
  releases then join searches as a supplementary torrent source (`QNTM Index`). Off by default;
  requests time out after 3 s and failures degrade to nothing; adult titles stay out of safe-mode
  results. See [docs/self-hosting.md](docs/self-hosting.md#own-index-optional).
- **Companion PWA at `/app`:** an installable, offline-shelled companion app for phones, tablets and
  desktops. It searches torrents, Usenet, tube/stream sources and the local hoster index through a
  new unified API, shows live facets (source, resolution, HDR, codec, audio, language, host, cached
  provider, site/studio, tags, performers), plays results in the browser with a native player and a
  lazy-loaded HLS.js fallback, saves to cloud, downloads through the existing proxy, and keeps the
  watchlist, continue-watching progress and recent searches in browser storage only. It supports
  sealed links and saved profiles in the path (`/app/<cfg>`), imports addon links, gates 18+ mode
  behind an age confirmation, and keeps the same strict CSP (no inline scripts/styles). See
  [README.md](README.md#companion-pwa) and [docs/architecture.md](docs/architecture.md).
- **Companion APIs:** `GET /api/app/bootstrap` (capabilities only — never keys), `GET /api/app/home`
  (cached trending/anime/index rows) and `GET /api/app/search` (unified search with pageable
  results, facets, filters, sealed play/download/cloud tokens, safe-by-default mode with `nsfw=1`
  opt-in, and an `indexOnly=1` fast path for the file index). Search responses are briefly cached
  per config/query and rate-limited with the existing `/api/` budget.
- **HLS playback fallback:** the PWA lazily loads `hls.js` (Apache-2.0, the only new runtime
  dependency) only when a browser without native HLS fails on an adaptive stream; the asset is
  served from the server bundle as `/assets/hls.min.js`.
- **FileJoker cookie login is treated as a configured host login** by stream pairing, hoster
  playability and the companion UI (previously only a password/API key counted as a login).

### Fixed

- **FileJoker captcha workaround:** server logins are being redirected to `/login&captcha`, so the
  resolver now supports an optional `FileJoker session cookie` field (Configure → File hosts):
  paste the browser cookie for filejoker.net and playback uses that session directly, bypassing
  the captcha. "Check my keys" validates the cookie and reports a captcha-specific message for
  password logins. Added safe `loginCaptcha` diagnostics to the failure log.
- **Fast startup / first search after a deploy:** the file-index scheduler now checks the stored
  index age on boot and only crawls immediately when it is missing or stale, instead of starting
  a full refresh five seconds after every restart and stealing CPU from the first file searches.
- **Locked or unsupported file hosts now search for alternative streams:** opening a file row whose
  host the visitor's providers cannot open queries the torrent/NZB/tube/index sources using the
  file's own release name (instead of a generic thread/collection heading), adds performer/tag
  terms, retries with the file-name title if the first search finds nothing, drops other locked
  host pages, and keeps the fixed host card last for context. A FileJoker-only release can now
  play from a torrent, NZB, tube scene or another playable mirror when one exists.
- **Torrents/magnets and NZBs now lead the stream list:** ranking puts torrent and NZB candidates
  ahead of web/tube/file-host links, and a fixed torrent/NZB row moves to the front too; cached,
  relevant and higher-quality releases still order first within that group.
- **Eporner removed:** it is gone from the tube-site adapters, browse row, site toggles, defaults,
  dorks and docs. The Tube row now browses PornHub trending via yt-dlp, and leftover configs that
  still name Eporner are ignored without disabling the other tube sites.
- **Unbounded torrent and NZB search:** set Max streams and Candidates per source to `0` in
  Configure → Results → Advanced (or up to 1000) to lift the 200-result caps. Newznab, Torznab and
  Prowlarr indexers now follow `offset` pages, and Knaben/BitSearch walk result pages, up to 500
  per source, instead of stopping after the first page.
- **Offcloud works with its documented API again:** POST calls now send form variables
  (`application/x-www-form-urlencoded`) instead of JSON, cache checks use the documented
  `/api/cache` endpoint with `hashes[]` (falling back to `/cache/info`), and "Check my keys" probes
  the cache endpoint instead of a non-existent history route.
- **FileJoker login and playback hardened:** a site login form on a file page can no longer be
  mistaken for the download form (download1/download2 are preferred; login/payment forms are
  ignored), and the resolved file link carries the session cookie and `filejoker.net` referer so
  playback through the proxy works like the browser.
- **Tube sites are tagged and filterable:** PornHub/RedTube/other tube scenes and PornDD
  rows now carry their site name in catalog genres and stream cards, and the PornDD toggle is
  labelled clearly as a tube site in Configure.
- **The index stays balanced and fast at its cap.** Once the index reaches 100,000 entries, 30%
  of the cap is reserved for safe/mainstream releases so constantly re-crawled adult mega-threads
  cannot evict every older film/TV link; and live file sources (PornDD, SMG, feeds) are bounded to
  3.5 seconds per search, so a slow source can no longer stall `/files` and Stremio file searches.
- **File search stops showing unrelated or unplayable rows.** The typo fallback now allows one edit
  only, so "inception" no longer matches a release group like `iNTENTiON`; split archives
  (`.part1.rar`, `.zip`) are hidden from the `/files` page, `/api/files`, typeahead suggestions and
  the RSS feed as well as the catalogs; and when a post heading does not name the searched
  performer but the file name does, results show the file name instead of a confusing collection
  title.
- **Found streams and torrents now use every attached provider to get a playable link.** Cache
  checks cover all candidates per provider (Real-Debrid 40/AllDebrid 20/Offcloud 40/Premiumize 100
  used to be the only batch checked, so later torrents looked uncached), and playback asks the
  attached providers' cache once more when a candidate has no status yet, putting a provider that
  already has the release cached first. Fixed catalog torrent rows are cache-checked and queued for
  caching too, auto-cache now hands a release to every attached provider that does not have it
  cached yet (already-cached providers are skipped individually), and the main File search catalog
  hides hosts no attached account can open (the adult file rows already did this).
- **PornDD plays again.** Video pages put an access token after `.mp4/` (`…mp4/?v-acctoken=…`); the
  scraper stopped at `.mp4`, requested a 404 and never reached the file. KVS flashvars are now read
  directly, keeping the token and selecting the highest quality (1080p) video instead of the first
  URL in the markup (and ignoring `preview.mp4.jpg` thumbnails).
- **Clicking a scene no longer plays a different video.** PornDD rows now play their own scene
  directly instead of running a title search whose other results filled the stream list; adult
  scene/file searches require most of the scene title to match (whole words only — "bang" no longer
  matches "bangbros", "lena" no longer matches "helena") so another scene with the same performer
  is rejected. KVS pages and generic scrapes also ignore stats/ad/trailer media URLs.
- **Searching for a performer returns content featuring them.** PornDD's loose search results,
  tube-site keyword hits (RedTube/PornHub) and metadata providers are filtered against the
  query's words and fields (title, performers, tags): searching "Lena Paul" drops unrelated
  compilations, other performers and "Lena Love" results. The local index no longer matches query
  tokens inside unrelated words, and RSS/SMG searches use the same relevance check.
- **Porndd duration parsing** now handles hour-long videos (`1:03:21` → 63 min), and search results
  keep only titles naming the query.
- **Anime detail pages work again:** the meta route had no `anilist:` branch, so clicking an anime
  from the anime catalogs fell through to Cinemeta and returned an empty meta. AniList metas
  (including `anilist:<id>:<season>:<episode>` episode ids) are now served from AniList.
- "Only show cached results" no longer hides tube scenes and file-host links (they cannot be
  cache-checked); it drops only uncached torrents and NZBs.
- **Streams reach the current Stremio apps again (iOS, Android, Apple TV):** stream entries sent
  both `title` and `description`, which the Rust stremio-core parser treats as aliases of one
  field and rejects as a duplicate — the whole stream list failed to parse, so those clients showed
  "No addons were able to provide streams." for every item while desktop/web worked. Stream
  entries now send `title` only (read by every client, old and new).
- Release-name word filters (studio/tag/genre pills) now match across separators and on token
  boundaries: "Reality Kings" matches `RealityKings`, "Big Tits" matches `Big.Tits`, and "Anal"
  no longer matches `Canal` or `Analysis`.
- **FileJoker playback with a login no longer stalls behind debrids that cannot open it.** The
  account login is tried first, and debrids whose host lists do not include a host are skipped
  (TorBox/Offcloud web-download attempts could poll for a minute per provider before the login
  ran). When several debrids are configured, one that lists the host is tried before the rest.
- **A failed hoster resolve is no longer cached.** One transient failure (timeout, rejected
  login, debrid hiccup) used to poison the link for the 20-minute cache window, making every retry
  look like "no provider" until it expired.
- **Adult detection recognises studio and platform names** (Brazzers, RealityKings, OnlyFans,
  PornHub, XVideos, …), so adult titles opened from other catalogs are routed to the adult index,
  tube and torrent sources instead of finding nothing.
- **The file index is matched to the visitor's providers before ranking.** Index stream lookup used
  to score the whole pool first and filter unplayable hosts afterwards, so a FileJoker-heavy index
  could push playable K2S/Rapidgator/Nitroflare mirrors out of the result window. The pool is now
  filtered to hosts the visitor's debrid accounts or logins can open before scoring, and series
  requests match only the right season/episode rows.
- A premium host that cannot be opened (a rejected FileJoker login, a debrid that does not list
  the host) now says exactly that in the player instead of falling into a slow, pointless yt-dlp
  attempt on the hoster's HTML page.
- **A file row now offers the providers that can actually play it first.** Opening a premium
  file-host link (FileJoker, K2S, …) used to return only that link — or a dead "Host page" card —
  instead of also searching torrents, magnets and NZBs for the same release. The search always
  runs now and its results rank above the file link, which moves to the end.
- **The adult file catalog hides dead ends.** With any account configured, rows whose host no
  configured debrid lists and no login covers (typically FileJoker now) no longer appear; a
  FileJoker login brings them back. The other adult rows already worked this way.
- **A FileJoker login is now verifiable:** "Check my keys" probes the login and reports whether the
  account is accepted, instead of leaving users guessing why nothing changed.
- Host-page cards explain the fix: add the host login on the addon's Configure page and reinstall
  the updated link.
- A tube scene's stream request resolves its page directly through yt-dlp instead of running a
  full title search first: the card keeps the site name (it used to read "Stream"), playback
  starts seconds sooner, and the scene is no longer buried under unrelated torrent matches.
- Debrid↔host pairing now tells the truth: the built-in host lists were stale (FileJoker was
  labelled "unlocked by Real-Debrid/TorBox/AllDebrid" long after all three dropped it, so found
  content showed streams no account could open). The server now refreshes Real-Debrid's, TorBox's
  and AllDebrid's published host lists every six hours, and falls back to a snapshot verified on
  2026-12-14. Locked premium links say "not unlocked by your debrids" instead of implying a
  debrid exists.
- The production image bundles `yt-dlp` (musllinux build), so adult tube search and playback work
  out of the box instead of silently disabled.
- Adult and file search results no longer include split archives (`.rar`, `.zip`, `.part1`);
  they could never stream in Stremio even after a debrid unlocked them.

### Changed

- Adult catalog searches now include tube-site scenes (PornHub, XVideos, …) as first-class
  results for every visitor with adult enabled, not only as a fallback when few file rows match.
  The yt-dlp fan-out runs in parallel with the file search behind a hard deadline, so cold
  searches stay inside the performance budget.
- An adult film or series opened from Cinemeta (an "Adult"/"Erotic" genre) searches the adult
  pool for visitors who enabled adult catalogs, instead of finding no providers.
- Adult scene searches pass performer names as extra terms, matching scene file names
  ("Performer.26.01.01…") more often.

### Added

- **Vlogs, Behind-the-Scenes & Tender feed:** new `Quantum · Vlogs & BTS` catalog row mixing
  RedTube (fast JSON API) scenes with adult index rows for Vlog, Behind the Scenes and Tender
  (romantic/passionate/intimate/softcore) categories, with a genre filter.
- **Way more adult tags and filters:** the adult genre/tag pickers grew to ~70 options (Big Ass,
  Casting, Compilation, Deepthroat, Feet, Hairy, Handjob, Homemade, Lingerie, Massage, Natural,
  Office, Outdoor, Petite, Public, Redhead, Romantic, Softcore, Solo, Stockings, Webcam,
  Vlog, Behind the Scenes, Tender, Passionate, Intimate, studios, platforms and more), and tag
  detection recognises them on row metadata. New `Max streams per resolution` filter caps a
  resolution after ranking.
- **Performance benchmarking + hot-path speedups:** `npm run benchmark` measures index search,
  filtered pools, merging and title parsing on synthetic data. The file-index search hot path
  now skips the full release parser (cold 100k-entry search ~3.4x faster), computes languages
  lazily, and caches identical query results defensively. Live file-source lookups are capped at
  2.5 s.
- **FileJoker download extraction hardened:** relative/protocol-relative download buttons,
  `id`/`class` before `href`, JS redirects and direct 302 locations are handled; the resolver
  logs safe diagnostics when no link is found and the player error no longer claims the login was
  rejected when the file flow changed.
- **Direct Torrent & NZB search catalogs:** `Quantum · Torrent & NZB search` (and
  `Quantum · Adult torrents & NZB` for adult-enabled configs) put every torrent and Usenet
  release for a search phrase straight into Stremio's search results; opening one goes to its
  streams with that release first. Results are paginated and respect the attached providers and
  the active quality/size/language filters.
- **Exclude HDR / Dolby Vision:** a Results toggle drops HDR10/HDR10+/DV releases for TVs and
  players that wash them out or refuse to play them.
- **Save PornDD scenes to Offcloud/TorBox:** PornDD rows now offer the same `Quantum ☁` cloud
  card as other tube scenes; the addon resolves the direct video first and hands it to the
  attached cloud account.
- **Your debrid library now feeds stream searches (opt-in):** with Configure → "Your debrid
  library" enabled, finished downloads in Real-Debrid, TorBox, AllDebrid, Debrid-Link and Offcloud
  are matched against searches and offered as cached stream entries (💾 badge, played from the
  account that holds them, deduped across accounts). Listings are read-only and cached per account
  for five minutes.
- **Usenet auto-cache:** found NZB releases are now warmed on Usenet-capable attached accounts
  (TorBox, Offcloud) like torrents, so the next search finds them downloaded and ready to play.
- **Far more hosts play through Real-Debrid, TorBox, Offcloud, Debrid-Link and Premiumize:**
  the hoster registry grew from ~20 to ~170 hosts (150+ premium hosts unlocked through debrid
  accounts) — including Mega, Dropbox, Google Drive,
  Yandex Disk, ClicknUpload, Filer.net, 1fichier mirrors, 4shared, MediaFire, Uploaded-style hosts,
  Fikper, UploadGig, FileFactory, Uploady, UsersDrive, Fshare, Uloz.to, pCloud, WorkUpload and the
  many aliases of Turbobit, HitFile, StreamTape, MixDrop, Bunkr and Rapidgator — so forum and feed
  links to them are now recognised, indexed, extracted and paired only with the account that
  actually lists the host. Debrid-Link's and Premiumize's public host lists joined the six-hourly
  refresh alongside Real-Debrid, TorBox and AllDebrid; Offcloud's fallback follows its documented
  host list. When a free-host scrape fails (GoFile without a token, Pixeldrain, Bunkr, StreamTape,
  MixDrop, VOE), the visitor's debrid web download is tried instead. Mega links keep their
  `#key` fragment during indexing (it is required to decrypt), and Mega/MediaFire/FileFactory
  joined the file and adult hoster pills plus the rotating discovery dorks.
- **Auto-cache works across all your debrid accounts:** the best uncached releases are now handed
  to **every** configured debrid service (Real-Debrid, TorBox, AllDebrid, Debrid-Link, Premiumize,
  Offcloud — all implement warm-up), not just the first. The default is 4 releases per search and
  it is configurable (0–20) under Filters → Advanced → "Releases cached ahead". Failed hand-offs
  are retried on a later search instead of waiting out the six-hour window.
- **More creator-platform seeding:** rotating dorks now target Fansly, FanCentro, LoyalFans,
  OnlyFans, ManyVids, Clips4Sale, Chaturbate and VR releases, on both FileJoker and K2S.
- **Update settings in place (saved profiles, ADR 0004):** Configure → "Keep this link updated
  automatically" stores the configuration sealed on the server behind a short random `p_<id>` link.
  Editing settings on that profile applies automatically — no reinstall or new URL in Stremio.
  The default stays URL-carried config; profiles are opt-in, encrypted at rest, documented on the
  privacy page and can be deleted (`DELETE /api/profile/<id>`).
- **More creator platforms and studios:** Fansly, FanCentro, LoyalFans, JustForFans, Clips4Sale,
  AVN Stars, Chaturbate, Stripchat, CamSoda, MyFreeCams, LiveJasmin, SexLikeReal, Hegre, Sex Art,
  Wow Girls, LetsDoeIt, Bellesa, Slayed, MILFY, Family Strokes, Passion HD and Private joined
  detection, the adult-word list and the Studios picker (with spacing variants like "Fan.Centro").
- **Richer adult rows — art, description and detection:** studio and tag detection from release
  names (Brazzers, Reality Kings, OnlyFans, Anal, Big Tits, MILF, …) now feeds catalog genres and
  detail pages: adult rows get a readable line ("Brazzers · Anal · Big Tits · 1080p", plus size and
  hoster on the detail page) instead of a bare filename. Eporner keywords/rating and RedTube
  tags/rating travel into the packed scene id, genres and rating. Dead preview images on adult
  rows fall back to the neutral 18+ cover instead of a broken tile.
- **Filter tube sites out of Stremio streams:** Configure → Adult → "Tube sites used in Stremio streams"
  has a toggle per site (PornHub, XVideos, Eporner, …). Unticking Eporner filters its scenes out
  of adult searches and the Tube row while FileJoker links, torrents and Usenet results stay. The
  site list now accepts all 11 sites (was capped at 10) and "Direct site search" off really
  persists now.
- **Adult discovery rows on par with the dedicated adult addons:** a browsable `Quantum · Tube`
  row lists top Eporner scenes (JSON API, paged) mixed with PornHub trending on the first page —
  click and play instantly through the proxy. `Quantum · Studios` and `Quantum · Tags` rows join
  `Adult files`, with pickers for 24 studios (Brazzers, Reality Kings, OnlyFans, …) and 23 tags
  (Big Tits, Anal, MILF, …) that filter the adult index by release name.
- **More debrid-host pills** in the file pickers: Rapidgator, Nitroflare, DDownload and 1Fichier
  join FileJoker/K2S/TezFiles so visitors can filter straight to the hosts their accounts unlock.
- **HDEncode RSS** joined the index presets: daily 1080p/4K releases on Rapidgator, Nitroflare and
  DDownload; its feed is excerpt-only, so the indexer follows each article to reach the hoster
  links.
- **BitSearch torrent index:** a new default torrent source (bitsearch.eu, the successor of
  SolidTorrents) — a DHT/meta index with infohashes, seeders and both mainstream and adult
  categories (the XXX category only answers adult queries). Toggle: `torrent.bitsearch`.
- **More SFW archive seeding:** RlsBB Foreign Movies and Foreign TV archives joined the presets
  (the foreign TV archive carries ~165 hoster links per page).
- **Your own cloud row in Discover:** a configured Nextcloud/WebDAV folder now appears as a
  browsable "Quantum · My cloud" catalog, and its videos join the File search catalog, the `/files`
  tool and stream searches alike. WebDAV rows lead every file result list, and the auth flag
  survives catalog packing so clicking a row on the board plays with the visitor's Basic auth.
- **Indexer seeding and robustness:** the rotating dorks now look directly for the hosts debrid
  accounts actually unlock (K2S, Keep2Share, TezFiles, Rapidgator, Nitroflare, DDownload) instead
  of mostly FileJoker, and the preset listings walk deeper (PornBB HD/videos 8 pages, RlsBB
  archives 20). A single failing page no longer aborts a source — the crawl continues and a source
  that found nothing because of errors now reports the reason in the refresh status.
- **Save a tube scene to your debrid cloud:** scenes from RedTube/Eporner/PornHub and direct web
  files now offer a "Quantum ☁ · save to cloud" card when Offcloud or TorBox is configured. The
  action resolves the scene to its real video URL (or hands the page over) and lets the debrid
  download it into your cloud, so the copy outlives the signed CDN link. HLS-only sites say so
  honestly and point at the download entry instead.
- **Real detail pages for file-index rows:** clicking a mainstream item from the file catalogs now
  shows Cinemeta's synopsis, background art, genres, cast, rating and trailer, with the host page
  one click away. Looked up once per title and cached for six hours; adult rows keep their own
  metadata.
- **Your own Nextcloud/WebDAV:** set a folder URL plus login on Configure and its videos join movie
  and series searches. Listings are live and per-user (never written to the shared file index);
  playback goes through the proxy with the visitor's Basic auth inside the sealed token, and a
  LAN/Tailscale address works even with `PRIVATE_URLS=block` because the proxy learns that the
  target is the visitor's own drive. Two levels, sixteen folders and eight seconds bound each
  listing, adult-named files follow the usual opt-in rule, and their files skip the release-size
  filters (a 20 MB clip on your drive is still your video).
- Tube-site search covers more ground: RedTube and Eporner are searched through their public
  JSON APIs (keyless, sub-second, and they work even when `yt-dlp` is not installed — playback
  still resolves through yt-dlp's page extractors at play time), alongside the yt-dlp site search.
- "New files" and "Adult new" page through the whole local index instead of stopping after a few
  dozen rows: 60 rows a page, `skip` honoured, one row per release (quality variants collapse).
  Adult rows and adult searches now come from the indexed FileJoker/K2S links too, not only live
  torrents, and the genre pills filter by hoster (FileJoker, K2S, …) or content word (Anal,
  Fetish, …).
- Adult-enabled configs get a mixed "New files" row (mainstream and 18+ interleaved) instead of
  whichever refresh batch happened to be newest.
- File catalogs gain resolution (`4K`, `1080p`, `720p`) and type (`TV`, `Films`) genre pills, and
  mainstream rows without a post picture get a Cinemeta poster.
- The index reaches more of the catalogue: five more PornBB sections (amateur, movie and video
  mega-threads, webcam, vintage), a bigger rotating dork pool (K2S/TezFiles formats, 4K, forum
  dorks), and `FILE_INDEX_EXTRA_SEARCH` to ask a second search backend in the same refresh.
- Previews are found more often: a single-post article's `og:image`/`twitter:image` cover stands in
  when the body has no picture, and the widest `srcset` candidate wins over a thumbnail.
- `/files` pages search results (`?p=`) as well as browsing.
- File search now has typeahead suggestions from the local index and a browser-local recent-search
  list. `/api/files/suggest` powers it, and the `/api/files` API gains paging, `hasMore`, posters,
  an `adult` marker, provider pairing (`hosterLabel`, `unlockers`, `login`, `playable`) and optional
  config-carrying play links. Locked rows on `/files` link straight to the debrid setup.
- A native Android companion, **Quantum Discover**, searches Cinemeta and the file index, includes
  an 18+ gate, stores the user's install link locally and opens results in Stremio or the host page.
  Source and build instructions are in [`android/`](android/).
- Stremio file-catalog items now also run the normal provider search: a locked FileJoker/K2S copy
  no longer hides torrents, Usenet copies or other providers. Locked premium links expose their
  host page, and metadata-only adult scenes fall back to their source page when nothing plays.
- Stream cards show dynamic range (HDR, HDR10+, Dolby Vision), premium audio (Atmos, TrueHD,
  DTS-HD) and REMUX, and rank them above a plain encode of the same resolution. Titles no longer
  keep `DTS-HD MA`/`5.1` fragments.
- When nothing playable is found, the stream list offers the official YouTube trailer instead of
  an empty panel.
- 3D SBS/HSBS releases are excluded by default (`filters.exclude3d`) and can be allowed in
  Configure.
- Adult scenes gain cast, studio, release date, tags, source links and the provider trailer;
  TPDB-sourced scenes offer the trailer as a preview stream.
- FansDB is supported as a second stash-box: creator scenes (OnlyFans/Fansly/ManyVids) appear in
  adult search and recent rows when a key is configured.
- `Quantum · Adult files` browses the full local file-host index with resolution and hoster
  filters, and “Adult new” pages metadata providers instead of stopping after the first 60 scenes.
- Adult file rows without a post picture are enriched with TPDB/FansDB posters, cast and tags.
- `adult.discreet` shows a neutral 18+ cover in adult catalog rows while the detail page keeps the
  real art.
- Adult titles and index entries with non-consensual markers (leaks, hidden/spy cameras,
  deepfakes, upskirt, revenge porn) are blocked in every mode.

### Fixed

- Index titles shed "Download file …"/">>> DOWNLOAD" prefixes and "Click here to watch" anchors
  (they fall back to the file name), and links titled only with their hoster id leave the browse
  rows.
- Browse rows skip split archives (`.part1.rar`, `.zip`, `.7z`) that cannot stream, and "File
  Download" anchors fall back to the file name.

## [1.12.0] - 2026-12-13

### Added

- FileJoker accounts work without an API key: a normal email and password is enough. Quantum logs in
  at play time and asks for the premium link. A reseller API key still works when there is one.
- Auto-cache (`playback.autoCache`, on by default): after a search, the best uncached releases are
  handed to your own debrid account in the background, so the next search or episode finds them
  cached. Bounded to `autoCacheLimit` (2) per search, never repeats a release, and stays out of the
  way when you asked for cached results only.
- The preset index reaches further back: the SCNLOG film, TV and foreign feeds now page five, five and
  three times instead of three, three and two.
- Episode thumbnails from Cinemeta now go through the image proxy, so series pages show real stills
  in Stremio.
- File cards say what opens a link: the debrid account that unlocks the host, a saved host login, or
  "Needs debrid" when nothing configured can. Links the visitor cannot open rank below ones they can,
  and `/files?cfg=…` (linked from the Configure page) does the same with your own settings. Index
  streams in Stremio only include links your account can open, and now run with a host login too.

### Fixed

- TorBox honors `429`/`503` with `Retry-After` (one short retry instead of a failed search), treats a
  `DOWNLOAD_NOT_CACHED` answer as "add it normally", uses file ids from `checkcached` to skip the
  wait, and keys cached links by client IP as well, because TorBox download URLs are IP-locked.
- Stream listings now also send `description` (Stremio's current field) alongside the older `title`.

## [1.11.1] - 2026-12-13

### Security

Fixes from a second audit of everything added since 1.7.0:

- "Your debrid library" only ever reads the user's own debrid keys. With `SHARE_SERVER_KEYS=true`
  a link without keys could list the operator's library; the rows and the catalog now ignore
  shared server keys.
- `PRIVATE_URLS=block` trusts the operator's env indexers by exact origin (host and port), not
  every port on that host, and the indexer key check answers every non-key failure the same way,
  so it can't be used to probe services on the server's network.
- Redirects followed under `PRIVATE_URLS=block` drop cookies, authorization and API-key headers
  when they leave the original origin (like fetch's own redirect handling), and a 303 continues
  as a plain GET.
- "Check my keys" has its own rate limit (6 per minute per client), runs at most 8 non-debrid
  checks per press, 3 at a time, and skips duplicate indexers.
- Encrypted links: an address only counts as unchanged when it comes back exactly as shown
  (masked), so someone holding a link can't confirm guesses at a masked value. More credential
  patterns are masked: `torrent_pass`, `api_token`, `access_key` and passkey-like path segments
  (`/rss/<passkey>`).

### Fixed

- The YTS/EZTV failover goes back to the primary address 30 minutes after switching, instead of
  staying on the fallback for as long as it keeps answering.

## [1.11.0] - 2026-12-13

### Changed

- Pages load a 3 KB icon instead of the 512 px originals (92 KB WebP plus a 370 KB PNG as the
  favicon): sized copies for the header (64 px WebP), favicon (64 px PNG), touch icon (180 px)
  and Stremio logo / link previews (256 px). The originals stay available for old links.
- Performance budgets are written down (AGENTS.md) from measurements on qntm.sh, and
  `npm run smoke -- <url> --deep` now enforces the warm-stream, file-search and page-weight ones.

- Subtitles come in your preferred languages first (the ones picked under Results → Languages),
  in the order you chose, with the rest after.

## [1.10.0] - 2026-12-13

### Added

- "Your debrid library" (opt-in, Configure → Catalogs): movie and series rows in Stremio with the
  finished downloads in your own Real-Debrid, TorBox, AllDebrid, Debrid-Link and Offcloud
  accounts. Release names are matched to their titles through Cinemeta, so the rows show posters
  and open the title page (where the cached copy plays first); episodes of one show collapse into
  one item, and releases that don't match a title stay playable. Read-only, from your own keys.

- Operator alerts: set `ALERT_WEBHOOK_URL` and Quantum posts to it (Discord and Slack-style
  webhooks work as-is) when a public search source goes down or recovers, and when index sources
  start or stop failing or the refresh itself breaks. Only changes are sent, so an outage is one
  message, not one per refresh.

### Changed

- Next-episode prefetch also handles Usenet: on services that take NZBs (TorBox, Offcloud) the top
  release can be an NZB, not only a torrent.
- Source health tracks each source's last 20 requests. The status page, the Configure flags and
  alerts use that recent rate, so a source shows as recovered right away instead of carrying its
  error rate since the last restart (`/health` sources gain `recentRequests`, `recentErrorRate`).

## [1.9.0] - 2026-12-13

### Added

- File search: language flags on result cards, language chips for the languages in the results,
  and a `lang` filter (`fr`, `de`… or `multi`; untagged releases count as English) on `/files`,
  `/api/files` and `/files/feed.xml`.
- Configure marks public sources that are down or slow right now ("down right now", "slow lately")
  next to their switch, from the live source health.

### Changed

- Autoplay stays on the same release: each stream's `bingeGroup` now follows the release group,
  quality, source and codec, so Stremio's next-episode autoplay keeps the same encode, audio and
  subtitles instead of jumping between releases (P2P streams too).

## [1.8.0] - 2026-12-13

### Added

- "Check my keys" now covers everything that logs in: K2S, TezFiles and GoFile accounts,
  Easynews, Newznab/Torznab indexers (`t=caps`), Prowlarr and Trakt/MDBList keys, besides debrid.
  Debrid results show next to each provider; the rest are listed under the button. Indexer
  addresses honour `PRIVATE_URLS=block`. Only valid/premium/expiry comes back.
- File search opens links through your own accounts with encrypted saved settings too (it used to
  need a plain link).

### Security

- Encrypted links: credentials inside addresses (a password in `user:pass@host`, or query
  parameters such as `passkey`, `apikey`, `token`) are masked on the Configure page too. Saving
  puts them back only when the address is unchanged; an edited address loses the masked parts
  instead of carrying them to a new host.

### Fixed

- File search: GoFile links that need the account cookie now stream through the proxy (the cookie
  stays server-side) instead of redirecting the browser to a link that can't open without it.

## [1.7.2] - 2026-12-13

### Fixed

- Language detection no longer mistakes episode titles or release groups for language tags
  ("Hells.Kitchen.S22E05.The.Italian.Job…" is not Italian, "…-KOR" is not Korean). Only the
  technical part of the name is scanned, from the quality/source tags, plus language words just
  before it (years, episode numbers and `DL`/`DUAL` in between are skipped).
- A list address with a stray `%` no longer makes the request fail with a server error.
- Trakt list items are requested with the singular types the API expects (`movie,show`).
- "Check my keys" sends Offcloud keys the same way the adapter does, so valid keys aren't
  reported as rejected.
- The debrid request pacer keys accounts by a hash and prunes finished slots, so it can't grow
  without bound or hold raw keys.
- Host previews that failed to load are retried after 10 minutes instead of 6 hours.
- The deep smoke test (`npm run smoke -- <url> --deep`) now fails when any public source fails
  every request, so an outage like YTS's is caught right after a deploy.

## [1.7.1] - 2026-12-13

### Security

- Operator `TPDB_KEY` and `STASHDB_KEY` were read straight from the environment for every user,
  bypassing ADR 0002, and a user-chosen StashDB URL received the operator's StashDB key. Adult
  metadata providers are now built only from the resolved configuration (the user's own keys, or
  the operator's when `SHARE_SERVER_KEYS` is on), and a StashDB key is only sent to the URL
  configured with it. StashDB requests also honour `PRIVATE_URLS=block`. Found in an audit.
- Stream proxy (`/x/`) hardening, from the same audit: every sealed token now carries its purpose
  (`px` stream, `ln` link, `img` image) and each route accepts only its own, so an image token
  minted from a feed picture can no longer open the stream proxy or redirect anywhere through
  `/l/` (older hoster links still work). The proxy honours `PRIVATE_URLS=block` on every
  redirect hop, relays only media and playlist types (HTML and other pages get `415`), forces
  downloads to `application/octet-stream` attachments, and sends `nosniff` plus a sandboxing CSP
  on every response, so nothing it relays can run script on this origin. Image fetches stop
  reading as soon as a body passes the size limit, and previews are capped at 3 MB.

### Fixed

- YTS returned nothing: yts.mx stopped answering. YTS now uses the API's announced new base
  (`movies-api.accel.li`) and falls back to `yts.pw`, remembering whichever answers. Found by the
  new status page, which showed YTS failing every request.
- EZTV asks its new domain (`eztvx.to`) first instead of following eztv.re's redirect on every
  search, with eztv.re as a fallback.
- Status page: tables are laid out properly, the headline reports sources that are down or
  server errors instead of always saying "All systems running", and the index count is the full
  index with the safe-search subset alongside.

## [1.7.0] - 2026-12-13

### Added

- `/status`: a public status page with version, uptime, index freshness, public source health and
  this server's response times (median and p95 per route kind). `/health` gains `version`,
  `uptimeSeconds` and `routes`. Only route kinds and timings are kept, never paths or settings.
- `npm run smoke -- <url> [--deep]`: a smoke test for a running server (health, manifest, CSP,
  pages, assets, API input checks, rate-limit headers; `--deep` adds streams for a known film and a
  working file preview). CI now runs it against the freshly built server on every push.

## [1.6.1] - 2026-12-13

### Fixed

- Configure: the install panel and the phone's Install/Copy bar no longer judder while scrolling.
  The page backdrop moved to its own fixed layer (instead of `background-attachment: fixed`, which
  repainted the whole window every frame), and the sticky panel is solid instead of live-blurred.

## [1.6.0] - 2026-12-13

### Security

- `PRIVATE_URLS=block` stops users' indexer, feed and NZB addresses from reaching the server's
  private network: the destination's DNS answers are checked on every request and redirect.
  Indexers and feeds the operator set in env stay allowed. The default stays `allow` for
  self-hosters with LAN indexers; qntm.sh's deploy file sets `block`.

### Added

- Configure: "Check my keys" asks each debrid service whether your key works and whether the
  account is premium (and until when), without saving anything (`POST /api/keys/check`). Keys in
  an encrypted link being edited are checked without revealing them. Only the outcome comes back;
  no user names or emails.

### Changed

- GoFile links resolve with the user's own account token (`files.hosters.gofile.token`,
  `GOFILE_TOKEN`), sent as a bearer token and download cookie: GoFile's API now serves premium
  accounts only, and the old guest token no longer works. Without a token GoFile links open on
  gofile.io. GoFile previews were removed for the same reason; Pixeldrain and Bunkr keep theirs.

## [1.5.0] - 2026-12-13

### Added

- File search previews: results show the cover or screenshot from the post that shared the link,
  saved by the indexer as an address only (`entries[].image`, optional, index schema still `v: 1`).
  Pixeldrain, GoFile and Bunkr links use the host's own thumbnail, looked up on demand. Pictures
  pass through `/files/preview/:token` and are never cached or stored on the server. Mainstream
  film and TV results keep their Cinemeta poster. Adult previews appear only in 18+ mode, blurred
  until tapped, with an "Unblur previews" switch remembered on the device. Stremio's file catalogs
  show the same previews.
- Pixeldrain as a file host: links (`/u/`, `/l/`) are indexed, searchable and play through its
  public API. Discovery queries now also look for Pixeldrain, GoFile and Bunkr album links.

### Removed

- JAV and idol material, everywhere: the `jav-load`, `pornbb-jav`, `akiba`, `akiba-posts`,
  `akiba-jav`, `akiba-jav-pages`, `akiba-idol`, `akiba-idol-dvd` and `akiba-idol-clips` presets
  (ids still set in `FILE_INDEX_PRESETS` are ignored), the JAV/FC2/uncensored discovery queries,
  the "JAV" catalog genre and ThePornDB's JAV results. JAV-style titles (product codes such as
  SSIS-123, FC2, gravure, Japanese-script adult titles) are dropped from the index and live results.

### Security

- Material that sexualises minors, or is coded that way, is never indexed or shown in any mode:
  explicit minor-coded terms (loli/shota, underage, preteen, junior idol, 10代, JK/JC…) always,
  school-age wording (schoolgirl, high school girl…) outside scene-style film and TV releases, and
  anything posted in idol forums. Existing index entries that match are dropped when the index is
  read; live results are filtered too. Some adult roleplay titles are dropped as a result.

- The image proxy resolves each host name and refuses private, loopback and link-local answers,
  and follows redirects one hop at a time with the same check, so a public-looking name or a
  redirect cannot reach the server's private network.

### Changed

- Bunkr links are adult-only: hidden in safe search, shown in 18+ mode.
- Posters and previews count against the image rate limit instead of the search limit, so a page
  of results no longer uses up the search budget.
- Previews ask image hosts for their thumbnail size where the address is predictable
  (freeimage.host), skip pixhost entirely, and treat "removed" placeholder pictures as no preview.

## [1.4.0] - 2026-12-12

### Security

- Encrypted addon links (ADR 0003): the configurator now builds links sealed with the server's
  AES-256-GCM secret by default, so keys can't be read from a shared or leaked link. Plain links
  keep working. Opening an encrypted link's Configure page shows the settings with keys masked;
  saving restores them server-side, only into the same place (`POST /api/config/seal`).

### Added

- Configure: "Set up on your phone" shows a QR code of your setup page. Scan it, tap Install, and
  Stremio syncs the addon to your TV and other devices. The code is drawn in the browser by a small
  built-in encoder (`assets/qr.js`); the link never leaves the page.
- Languages: release names are scanned for language tags (FRENCH, GERMAN, iTA, NORDiC, MULTi…) and
  streams show flags. Pick a preferred and a second language in Configure to rank those releases
  first, and optionally hide other languages (`filters.languages`, `filters.languagesOnly`).
- Premiumize as a debrid provider (`debrid.premiumize`, `PM_KEY`): cache checks, cached and
  uncached torrents, and file-host links such as Rapidgator or 1fichier.
- Easynews (`easynews`, `EASYNEWS_USERNAME`/`EASYNEWS_PASSWORD`): Usenet search and streaming
  with no indexer or debrid. Playback goes through the stream proxy, which adds the login
  server-side; the proxy now keeps credentials across same-site redirects only.
- Your lists as catalogs: add Trakt or MDBList lists (paste the list's address) and they show up
  as movie and series rows in Stremio, using your own Trakt client ID or MDBList API key
  (`lists`, `listKeys`).
- File search: "Open in Stremio" on film and episode results jumps to that title (and episode) in
  the Stremio app, where Quantum lists its streams; unmatched releases open a Stremio search. The
  RSS button is now "Follow (RSS)".
- `/health` reports response times (average and p95) and error rates of the public search
  sources since the last restart; users' own indexers are never listed.
- Next episode, ready: when an episode starts, Quantum adds the next episode's top release to your
  debrid account if it isn't cached yet, so it plays instantly (`playback.prefetchNext`, on by
  default, toggle in Configure).

### Fixed

- File search: result buttons wrap on narrow screens instead of running off the edge.

## [1.3.0] - 2026-12-12

### Security

- Per-client rate limits on the public routes (search, API, feeds, posters, image proxy, play
  links, pages and addon requests), answering `429` with `Retry-After`. Tune or disable with
  `RATE_LIMIT`. The client address now comes from the nearest proxy only (`TRUST_PROXY`, default
  1), so a forged `X-Forwarded-For` cannot dodge the limits.

### Added

- Landing hero: an HTML/CSS product mockup of Quantum's stream list in Stremio (cached 4K first,
  an index release unlocked by debrid, Usenet, merged duplicates) instead of a large logo.

- Mainstream index releases as Stremio streams: with a debrid key, Rapidgator/Nitroflare/DDownload/
  FileJoker/K2S releases from the index appear next to torrents for the matching film or episode
  (`files.streams`, default on, toggle in Configure). Archives and adult entries are never offered.
- Better file search: prefix matching (`S02`), typo tolerance, exact-phrase and resolution ranking,
  and 4K/1080p/720p/SD and films/TV filters on `/files`, `/api/files` and feeds.
- Posters for mainstream results (Cinemeta, strict title/year match, lazy-loaded through the image
  proxy); adult results get none.
- Source health: per-source links and status from the last refresh under "About this index" and in
  `/api/files/status`.
- `/files/feed.xml` RSS for any search or filter (always safe mode) and `/opensearch.xml`.
- Configure: one-click Newznab presets with verified API endpoints — nzb.life, NZBgeek, NZBFinder,
  DrunkenSlug, NinjaCentral; users paste their own API key.

- Deeper adult sources (all adult-only, hidden in safe search): SCNLOG XXX, JAV-Load and PornBB's
  studio, HD, movie, model, JAV and VR sections, rich in FileJoker and K2S links. Amateur, celebrity
  and webcam sections are deliberately excluded. More mainstream: SCNLOG foreign-language feeds and
  paged SCNLOG feeds.
- Dork rotation: `FILE_INDEX_DORKS=auto` walks a ~50-dork pool (FileJoker/K2S by studio and niche,
  mainstream premium-host film and TV) and their deeper result pages, `FILE_INDEX_DORKS_PER_RUN` at a
  time, instead of repeating the same queries every refresh.
- Listing templates support `{offset}` with `step` (phpBB-style pagination); phpBB `-t123.html`
  threads are followed; paged WordPress feeds for presets.

- More sources: RlsBB and SCNLOG movie/TV presets (feeds plus RlsBB listing archives) and the
  debrid-only premium hosts Rapidgator, Nitroflare, DDownload, 1fichier, Katfile, Turbobit and
  MediaFire, which open through the visitor's own debrid account. Safe search now has real film
  and TV results. `FILE_INDEX_PAGE_DEPTH` raises paged-preset depth for a one-off backfill.
- The indexer enforces `robots.txt` (RFC 9309) before every feed, listing, thread and result-page
  fetch, and never fetches file hosts.
- File search groups one release posted on several hosts into a single card with a button per
  host, shows readable titles and the contributing source, and builds host filters from what is
  actually in the index.

- Public, browsable file index: `/files` without a query lists the newest links (paginated), host
  filters show counts, and an "About this index" panel shows totals, sources and refresh time.
  `/api/files` without `q` pages through the newest links; `/api/files/status` adds `hosts` and
  `sourceCount`.
- `/files` opens hoster links through the visitor's *own* accounts when they saved their settings on
  the device (`/<cfg>/l/<token>`, `no-store`, `no-referrer`); copy buttons keep the key-free link.
- Adult catalogs in Configure require an explicit "I confirm I am 18 or older"; new `/privacy` page
  listing exactly what is stored (settings link, optional localStorage, one opt-in cookie).
- Configurator: opt-in "Remember my settings on this device" (browser `localStorage` only) with a
  "Forget saved settings" button; the shared-keys toggle appears only when the operator shares keys.
- Safe file search by default, with an explicit 18+ mode. Safe mode skips adult sources and shows
  only links that look like mainstream releases with no adult markers, and says how many matches it
  withheld. 18+ mode is opted into on a confirmation page (`/files/adult`), stored in an `HttpOnly`
  cookie, searches adult forums too and keeps more results. The adult-only PornDD filter appears
  only in 18+ mode.

### Fixed

- Phone (iOS Safari): scrolled content showed through the sticky header, Configure section strip and
  install bar, which relied on a backdrop blur Safari does not always apply; the bars are now solid.
- Page titles start at the same position on every page (the landing hero is top-aligned and the 18+
  and error pages use the standard page header), and the scrollbar gutter is reserved so short and
  long pages no longer shift sideways on desktop.

- A files config containing only `streams` was dropped as empty during normalisation.

- Thread budget was spent first-come, first-served, so sources listed after Akiba's archive never had
  threads followed; it is now split evenly. Already-harvested articles and threads are skipped on
  later refreshes instead of being re-fetched every run.
- `{page}` templates in operator-configured listing paths were percent-encoded by URL parsing and
  never paginated.
- Page titles drop a trailing site-name suffix ("… - pornBB").

- Enabling 18+ mode failed on qntm.sh: the proxy's `Referrer-Policy: no-referrer` makes Chrome send
  `Origin: null` on same-origin form posts, which the cross-site check refused. The check now relies
  on `Sec-Fetch-Site` and falls back to `Origin` only when it is absent.

- Listing pages that label links with the host name ("RAPiDGATOR") produced that name as the title;
  titles now come from the release filename, expanded from the post heading when a blog abbreviates
  it to initials, and links titled only by a file id are skipped.

- The hoster-resolution cache was keyed by provider name, so one user's unlocked link could be
  served to another user of the same provider for 20 minutes. It is now keyed per account.

### Changed

- The keyless `brave` dork backend is disabled because search.brave.com's `robots.txt` disallows
  `/search`; use `brave_api`. The configurator no longer offers it.
- File search pages use the same page header as Configure and Privacy; the privacy grid is 3×2.
- The reference Traefik deployment turns access logs off for Quantum and SearxNG routers: addon
  URLs carry users' encoded settings and search URLs carry queries.
- **Users bring their own keys.** Operator credentials from environment variables (debrid,
  Newznab/Torznab/Prowlarr, ThePornDB/StashDB, hoster logins, forum cookies) are no longer applied
  to users' requests, the bare manifest or `/files` links unless `SHARE_SERVER_KEYS=true`. Play
  tokens minted while keys were shared have them removed on use. A server-side `TPDB_KEY` no longer
  turns adult catalogs on for everyone. `/health` reports `serverKeysShared`. See ADR 0002.
- `/api/files` is safe by default and reports `mode`; pass `nsfw=1` for adult results (previously
  adult sources were always searched).
- Stremio file-host catalogs return safe results unless the config also enables adult catalogs; with
  no search term they list recent safe links instead of an adult default query.

## [1.2.0] - 2026-12-12

### Added

- Rebuilt configurator: the install link updates live as you type; debrid cards with "Get key"
  links and keyboard-accessible priority arrows; row editors for Newznab, Torznab, RSS feeds and
  listing pages (replacing pipe-delimited text areas); inline validation that blocks a broken link;
  quality presets; URL-length meter; import of an existing `https://` or `stremio://` link; sticky
  install panel on desktop and an install bar on phone and iPad.
- `/<cfg>/configure` reloads a personal link's settings into the form (Stremio's **Configure**
  button now lands there). Fields the form does not expose are preserved, and re-saving an
  unchanged config yields the identical link.
- Redesigned landing page (install card, per-platform instructions, FAQ), file search (result
  cards with Open / Copy / Source actions, empty states, `/` to focus search) and HTML 404/400
  pages.

- Open-source release: MIT license, GitHub Actions CI (Node 20/22/24, typecheck, lint, tests,
  build, Docker build), tag-driven image release to `ghcr.io/wckdboy/quantum-stremio`, Dependabot,
  issue and pull-request templates.
- Documentation: rewritten README, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, and
  `docs/` (configuration reference, self-hosting, architecture, file index, ADR 0001).
- Biome for linting and formatting (`npm run lint`, `npm run format`, `npm run check`),
  `.editorconfig` and `.nvmrc`.
- File index: forum thread following on listing pages (budgeted and deduplicated) and page /
  `og:title` titles for generic link text.
- File index presets: `akiba-posts`, `akiba-jav`, `akiba-jav-pages`, `akiba-idol`,
  `akiba-idol-dvd`, `akiba-idol-clips`.
- `FILE_INDEX_THREAD_BUDGET` (default 180, max 2000) and the `brave_api` dork backend
  (`BRAVE_SEARCH_KEY`).
- Site polish: WebP icon on pages, footer, skip link, focus-visible styles, reduced-motion support,
  `robots.txt`, `sitemap.xml`, description/OpenGraph metadata, `noindex` on `/files`, version and
  index-count pills, Configure section navigation.

### Changed

- Manifests set `behaviorHints.configurable: true` (the Stremio spec value) instead of an object.
- The configurator never renders the server's own indexer URLs or keys; it shows only which
  providers and how many indexers the server supplies, and writes only non-default values.
- HTML pages are served with a strict Content-Security-Policy (no inline scripts or styles),
  `X-Frame-Options: DENY` and `nosniff`; stylesheet and scripts are versioned static assets cached
  as immutable.
- Invalid encoded configs answer `400` instead of `500`; server errors log the route pattern, never
  the raw URL (which can contain an encoded config).
- Index entries whose title is just a URL now use the filename instead.
- Documentation states that FileJoker's `robots.txt` disallows crawling and that only third-party
  sources are indexed.

### Fixed

- File-search result cards were missing their card wrapper.
- Regenerating a link from Configure could replace real indexer keys with masked server hints.
- Removed unused imports and variables flagged by the new linter.

### Removed

- The macOS LaunchAgent example (`deploy/com.quantum.stremio.plist`), which contained
  machine-specific paths.

## [1.1.0] - 2026-12-12

### Added

- Stremio subtitles resource proxied from OpenSubtitles v3, advertised only when enabled
  (`subtitles: false` turns it off).
- Install flow: **Install in Stremio**, **Download manifest** and **Copy link** actions, platform
  guidance, favicon, OpenGraph/Twitter metadata and a mobile layout.
- Configurator covers debrid priority, Torznab, torrent sources, anime, subtitles, per-source caps
  and the cache-check budget.
- File search quality tags, relevance/newest sorting and richer result cards.
- Searchable local file-host index (FileJoker, K2S, TezFiles, …) built from RSS feeds and listing
  pages, refreshed in the background or with `npm run index:files`, merged into `/files`,
  `/api/files` and the file catalogs.
- Dork discovery with Google Custom Search, SearxNG and keyless Brave backends; index presets
  (SCNLOG, RlsBB, Akiba-Online) and Social Media Girls forum feeds with a session cookie.
- SearxNG service in the reference deployment and `SEARX_ENGINES`.
- Sealed `/img` poster proxy with SSRF, redirect, type and size guards.
- File-host search, anime (AniList + Nyaa), Internet Archive public-domain films, Torznab sources,
  and debrid unlocking of file-hoster links.
- Coolify/Traefik deployment for `https://qntm.sh`.

### Changed

- Adult and file-host catalogs are only advertised when explicitly enabled; `behaviorHints.adult`
  is no longer set on the default manifest.
- Unplayable results are dropped before ranking.
- Default port is `7010` (macOS uses `7000` for AirPlay).
- Container runs hardened (non-root, healthcheck, `no-new-privileges` in the reference deployment).
- Restyled landing and configure pages.

### Fixed

- Compose build context for the `deploy/` directory.
- Hoster-resolution fallbacks and labels for file-host streams.

## [1.0.0] - 2026-12-11

### Added

- Initial release: torrent, Usenet and adult sources with Cinemeta metadata.
- Real-Debrid, TorBox, AllDebrid, Debrid-Link and Offcloud resolution, cached results first.
- AES-256-GCM play tokens, web/HLS proxy and P2P fallback without debrid.
- Configuration carried in the addon URL, `/configure` page, Docker image and docs.

[Unreleased]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.11...HEAD
[1.13.11]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.10...v1.13.11
[1.13.10]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.9...v1.13.10
[1.13.9]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.8...v1.13.9
[1.13.8]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.7...v1.13.8
[1.13.7]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.6...v1.13.7
[1.13.6]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.5...v1.13.6
[1.13.5]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.4...v1.13.5
[1.13.4]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.3...v1.13.4
[1.13.3]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.2...v1.13.3
[1.13.2]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.1...v1.13.2
[1.13.1]: https://github.com/amiriteorg/quantum-stremio/compare/v1.13.0...v1.13.1
[1.13.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.12.0...v1.13.0
[1.12.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.11.1...v1.12.0
[1.11.1]: https://github.com/amiriteorg/quantum-stremio/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.10.0...v1.11.0
[1.10.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.7.2...v1.8.0
[1.7.2]: https://github.com/amiriteorg/quantum-stremio/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/amiriteorg/quantum-stremio/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/amiriteorg/quantum-stremio/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/amiriteorg/quantum-stremio/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/amiriteorg/quantum-stremio/compare/efc7027...v1.3.0
[1.2.0]: https://github.com/amiriteorg/quantum-stremio/compare/756e5b1...efc7027
[1.1.0]: https://github.com/amiriteorg/quantum-stremio/compare/47ff040...756e5b1
[1.0.0]: https://github.com/amiriteorg/quantum-stremio/commit/47ff040
