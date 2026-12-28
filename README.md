<div align="center">

<img src="assets/icon.png" alt="Quantum" width="112" height="112" />

# Quantum

**One Stremio addon for every source you already use:** torrents, Usenet, anime, public-domain film
and file hosts, searched in parallel, cached-first on your debrid accounts, played through a stable
encrypted link.

[![CI](https://github.com/amiriteorg/quantum-stremio/actions/workflows/ci.yml/badge.svg)](https://github.com/amiriteorg/quantum-stremio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 20.6](https://img.shields.io/badge/node-%3E%3D20.6-brightgreen.svg)](package.json)

[Hosted instance](https://qntm.sh) · [Configure](https://qntm.sh/configure) · [Self-hosting](docs/self-hosting.md) · [Configuration](docs/configuration.md) · [Architecture](docs/architecture.md)

<img src="docs/images/landing.webp" alt="Quantum landing page with install button" width="860" />

</div>

| Configure | File search | Phone |
| --- | --- | --- |
| <img src="docs/images/configure.webp" alt="Configurator with debrid priority list and live install link" width="320" /> | <img src="docs/images/file-search.webp" alt="File search results with host filters" width="320" /> | <img src="docs/images/configure-phone.webp" alt="Configurator on a phone with a sticky install bar" width="150" /> |

## Use the hosted instance

1. Open **<https://qntm.sh/configure>**.
2. Add your debrid key(s) and pick sources, filters and catalogs. The install link updates live.
3. Tap **Install in Stremio**, or **Copy** the link and paste it into Stremio's addon box.
   The same link works on iPhone, iPad, Android, TV and desktop.
4. To change settings later, press **Configure** on the addon inside Stremio (or paste your link into
   the importer on the Configure page). Your current settings load pre-filled; reinstall the new link.

The plain <https://qntm.sh/manifest.json> works with no configuration and returns P2P torrents.

> **Keep your addon URL private.** Links from the configurator are encrypted by default, so your
> keys cannot be read from them, but anyone holding the link can still use it. Plain (unencrypted)
> links embed your keys as base64. See [ADR 0003](docs/adr/0003-encrypted-addon-links.md).

## Features

- **Torrents:** The Pirate Bay (apibay), Knaben, BitSearch, YTS, EZTV, Torrents-CSV, Nyaa.
- **Usenet:** any Newznab indexer (nzb.life, NZBgeek, …), generic Torznab (Jackett) and Prowlarr.
- **Debrid:** Real-Debrid, TorBox, AllDebrid, Debrid-Link, Premiumize, Offcloud — cached results first, on-demand
  resolution for the rest, automatic fallback between providers, and "save to cloud" for tube scenes
  through Offcloud/TorBox web downloads.
- **Anime:** AniList metadata, episode lists, trending/season/film catalogs; Nyaa torrents.
- **Arabic titles:** Arabic normalization, Franco/Arabizi spellings and remote title bridges —
  TheTVDB first for series, TMDB first for movies, configurable in Configure or via `TVDB_API_KEY`
  / `TMDB_API_KEY` — fall back to an elCinema bridge for Egyptian transliterations, so Arabic-named
  films and series are found from either their Arabic or Latin/English titles across sources,
  catalogs and file search (with cached lookups). An optional local elCinema title catalogue
  (`ELCINEMA_INDEX_FILE`, built by the standalone `elcinema-index` tool; see
  [docs/elcinema-index.md](docs/elcinema-index.md)) makes those lookups instant.
- **Public domain:** Internet Archive feature films, streamed directly.
- **File hosts:** FileJoker, K2S/Keep2Share, TezFiles, GoFile, Pixeldrain, Bunkr, Turbo.cr — searchable
  through a local index of the feeds and pages you add, unlocked by your debrid account. Results show
  a preview: the cover or screenshot from the post that shared the link, or the host's own thumbnail
  (Pixeldrain, Bunkr).
- **Your own cloud:** point a Nextcloud (or any WebDAV) folder at Quantum and its videos join your
  movie and series searches, streamed through the proxy with your login. Nothing is copied to the
  server's shared index.
- **Update in place:** Configure normally produces a new link; "Keep this link updated automatically" saves an
  encrypted profile on the server so the installed Stremio link keeps working across setting changes.
- **Subtitles:** OpenSubtitles v3 as a native Stremio subtitles resource (can be disabled).
- **Playback:** AES-256-GCM play tokens that survive restarts, plus a built-in proxy for HLS/web
  sources and downloads. Stream cards label HDR, Dolby Vision, Atmos and REMUX, and an official
  trailer is offered when no source is playable.
- **Adult (opt-in):** ThePornDB, StashDB, FansDB and direct site search; scene pages carry cast,
  studio and trailers, file-host rows get metadata fallback, and catalogs are only advertised when
  enabled. Discreet covers and a consent blocklist are built in.
- **Companion PWA:** installable web app at `/app` for searching everything, playing results in
  the browser (native + HLS), browsing the file index, and keeping a local watchlist and
  continue-watching list — [Companion PWA](#companion-pwa).
- **Android companion:** a small native app for searching films, series, files and 18+ content,
  with the install link and Stremio hand-off built in ([android/](android/)).
- **No accounts, no database:** the configuration lives in the addon URL; the server keeps no
  per-user state.

## Companion PWA

Open **<https://qntm.sh/app>** on a phone, tablet or desktop and install it to the home screen. The
companion is a full web app served by the same Quantum instance:

- **Unified search:** torrents, Usenet, tube/stream sources and the local hoster index in one list,
  with instant local-index results while live sources finish, then client-side filters for source,
  resolution, HDR, codec, audio, language, host, cached provider, site, tag, performer, size and
  seeders. Results show cached-provider, unlocker, hoster and adult badges, plus host pages and a
  "Find streams" fallback for locked hosts.
- **Playback:** opens results in a native in-browser player (HLS supported natively on Safari/iOS;
  other browsers lazy-load `hls.js`, Apache-2.0). Downloads and "save to cloud" use the same sealed
  tokens as Stremio; `prefetchNext`, debrid fallback and cached-first ordering still work.
- **File index tab:** browse the newest hoster links or search with host/quality/type/language
  filters, with safe mode by default and explicit 18+ age confirmation.
- **Browser-local library:** watchlist, continue-watching progress and recent searches stay in
  `localStorage` only. No accounts, no server-side watch history.
- **Use your addon profile:** paste a manifest/configure/app link or profile segment in Settings, or
  open `/app/<segment>` (sealed links and `p_…` profiles work; `/configure` remembers the link on
  this device). The page HTML carries no settings; the segment stays in the path and is only sent
  back to this server's own API.
- **Offline shell:** a service worker caches the app shell and assets under `/app`; live search
  still needs a connection. Strict CSP (no inline scripts/styles, same-origin connect) is kept.

The companion uses `/api/app/bootstrap`, `/api/app/home` and `/api/app/search`; addon keys are
never returned by these endpoints. The Android app below remains available for a native hand-off to
Stremio.

## Android companion

[**Quantum Discover**](android/) searches Cinemeta and this server's file index from an Android
phone or tablet, includes an explicit 18+ switch, and opens results in Stremio or the host page.
It uses your own install link, so accounts already in the link choose the playable host. Download
the current debug build at **<https://qntm.sh/download/android>**, or build it with
`cd android && ./gradlew assembleDebug`; the APK lands in `android/app/build/outputs/apk/debug/`.

![Quantum Discover on Android](docs/images/android-discover.png)

## Quick start (self-hosted)

**Docker**

```bash
docker build -t quantum .
docker run --rm -p 7010:7010 --env-file .env -v quantum-data:/data quantum
```

**Docker Compose**

```bash
cp .env.example .env
docker compose up -d
```

**From source** (Node.js 20.6+)

```bash
npm ci
npm run dev            # http://localhost:7010
```

Then open <http://localhost:7010/configure>, copy the install link and add it to Stremio.
Stremio needs HTTPS for remote addons: put Quantum behind a reverse proxy and set `PUBLIC_URL`.
`yt-dlp` is optional (`pipx install yt-dlp`) and enables direct adult-site search and playback;
the Docker image bundles it. RedTube search works without it through its JSON API.

Mount `/data` (the image sets `SECRET_FILE=/data/quantum-secret`) so play tokens survive container
restarts; without a fixed secret, tokens are valid for the lifetime of the process.

**→ [docs/self-hosting.md](docs/self-hosting.md)** covers every environment variable, reverse
proxies, backups, the SearxNG search backend and the reference Traefik deployment
([`deploy/coolify-quantum.yml`](deploy/coolify-quantum.yml), which runs `qntm.sh`).

## Configuration

The manifest path carries the config, either encrypted by the server (the default from the
configurator) or as base64url-encoded JSON:

```text
https://qntm.sh/<encoded-config>/manifest.json
```

The configurator builds the link in your browser (the server only encrypts it) and validates it as you type (bad
indexer URLs or missing keys block the link instead of producing a broken one). It covers the addon name, server-key fallback, debrid tokens and priority,
Newznab/Torznab/Prowlarr, torrent sources, anime, subtitles, catalog opt-ins, result filters (stream
count, per-source cap, seeders, sizes, qualities, cache budget), playback (proxy mode, download
streams) and the file index. **Every user brings their own keys:** they live in the user's link
and, if they tick "Remember my settings on this device", in their own browser. Operator credentials
from environment variables are never lent to users unless the operator sets
`SHARE_SERVER_KEYS=true` ([ADR 0002](docs/adr/0002-users-bring-their-own-keys.md)).

**→ [docs/configuration.md](docs/configuration.md)** is the full field reference.

### Debrid notes

- Cache checks are batched at stream-listing time and short-TTL cached per provider account, so
  repeated searches do not re-hit provider APIs for the same hashes. The play endpoint
  materialises an uncached torrent only when you press play.
- Provider order is cached-first, then `realdebrid → torbox → alldebrid → debridlink → premiumize → offcloud` by
  default. When more than one account already has a release cached, they resolve in parallel and
  the first success wins (slower attempts are aborted). Otherwise the first provider that
  succeeds wins and failures fall through. Auto-cache hands the top uncached releases to every
  capable account in the background so later searches play instantly.
- Real-Debrid retired its instant-availability endpoint in late 2024, so RD links are resolved on
  demand.
- Usenet (NZB) results require **TorBox** or **Offcloud**. Newznab aggregators such as **nzb.life**
  are only queried when a Usenet-capable debrid account is present, avoiding wasted requests.
- Debrid links redirect straight to the CDN by default; web/HLS links are proxied automatically.

## File search

FileJoker has no public search, so Quantum keeps a **local index** of file-host links built from
the third-party RSS feeds, forum listings and search-engine dorks you configure. FileJoker's
`robots.txt` is `Disallow: /`, so **Quantum never crawls FileJoker itself**.

- **In Stremio too:** with a debrid key, mainstream releases from the index (Rapidgator,
  Nitroflare, DDownload…) appear as streams next to torrents for the matching film or episode
  (`files.streams`, on by default).
- **Search:** prefix matching (`S02`, `2160`), typo tolerance, exact-phrase ranking, 4K/1080p/720p
  and films/TV filters, posters for mainstream results, RSS per search and OpenSearch.
- **Public:** anyone can browse the newest links at `/files` or search (`?q=…&h=filejoker`,
  `sort=newest`); JSON at `/api/files`. Visitors who saved their settings on the device open links
  through their own debrid account.
- **Safe by default.** Safe search skips adult sources and shows only links that look like
  mainstream releases (a year, `S01E02` or a fansub name) with no adult markers. Visitors opt into
  **18+ mode** on `/files/adult` (stored in an `HttpOnly` cookie for that browser); it searches adult
  forums too and keeps more results. The API takes `nsfw=1`. Stremio file catalogs follow the
  config: safe unless adult catalogs are enabled as well.
- Opt-in Stremio catalogs `Quantum · File search` and `Quantum · New files`
  (`files.catalogs: true` or the Configure checkbox).
- Build the index with `npm run index:files` (`-- --dorks --presets` for the starter dorks and
  built-in feeds); the server refreshes it in the background (`FILE_INDEX_REFRESH_HOURS`, default 6).
- Dork backends: Google Custom Search, SearxNG or the Brave Search API. The indexer honours
  `robots.txt` on every fetch and never fetches file hosts.
- Mainstream release blogs (RlsBB, SCNLOG) supply Rapidgator, Nitroflare, DDownload and
  1fichier links, so safe search has real film and TV results; those hosts open through your own debrid
  account.
- `GET /api/files/status` shows the index; `POST /api/files/refresh` with
  `x-index-token: $FILE_INDEX_TOKEN` refreshes it now.
- Keep2Share, TezFiles, Rapidgator, Nitroflare, DDownload, 1Fichier, Katfile, Turbobit and Mediafire
  links are unlocked by the debrid services that still list them (the pairing follows the providers'
  published host lists, refreshed while the server runs). FileJoker links need a FileJoker account
  login (email and password — website accounts have no API key) or a browser session cookie
  (`files.hosters.filejoker.cookie`, useful when server logins hit FileJoker's captcha); a
  K2S/TezFiles login also works. Per-account K2S/TezFiles auth tokens and FileJoker login sessions are
  reused for their TTL, so opening several links does not log in for every play. A debrid account
  that failed to unlock a host is tried last for that host for five minutes, so the next link uses
  a working account first. Keyless hosts resolve automatically.

**→ [docs/file-index.md](docs/file-index.md)** explains sources, politeness limits and the index
format.

## How it works

```text
catalog / search ──► sources (parallel) ──► cache-check (parallel) ──► rank
                                                                          │
stream list ◄─────────────────────────────────────────────────────────────┘
   │
   └─ /p/<sealed token> ─► resolve cached provider ─► redirect (debrid)
                          └─ uncached ─► add + poll ─► redirect
                          └─ web ─► yt-dlp / hoster ─► HLS proxy
```

The stream list stays fast because it only does batched cache checks. The play token carries the
config, candidate and query, encrypted with AES-256-GCM, so playback resolves after a restart and
debrid keys never reach the client. Details: [docs/architecture.md](docs/architecture.md).

### Endpoints

| Path | Description |
| --- | --- |
| `/app` · `/app/:config` | Companion PWA (installable; sealed links/profiles can live in the path) |
| `/app/manifest.webmanifest` · `/app/sw.js` | PWA manifest and service worker (scope `/app`) |
| `/api/app/bootstrap` · `/api/app/home` | Companion capabilities (no keys) · cached home rows |
| `/api/app/search` | Unified search API: `q`, `type`, `nsfw=1`, `indexOnly=1`, `protocol`, `quality`, `hdr`, `codec`, `audio`, `lang`, `hoster`, `site`, `tag`, `performer`, `cached`, `provider`, `sort`, `limit`, `offset` |
| `/manifest.json` | Default manifest (server env config) |
| `/:config/manifest.json` | Manifest for an encoded config |
| `/:config/catalog/:type/:id.json` | Catalogs and search |
| `/:config/meta/:type/:id.json` | Metadata |
| `/:config/stream/:type/:id.json` | Streams |
| `/:config/subtitles/:type/:id.json` | Subtitles (OpenSubtitles v3) |
| `/p/:token` · `/d/:token` | Play · download (resolve + redirect/proxy) |
| `/x/:token` | Stream proxy (HLS-aware) |
| `/img/:token` | Poster/image proxy (sealed source URL) |
| `/l/:token` · `/:config/l/:token` | Resolve a file-hoster link and redirect (the second form unlocks through the visitor's own accounts) |
| `/files` · `/api/files` | Browser · JSON file search (safe by default; `nsfw=1` or 18+ mode for adult) |
| `/files/adult` · `POST /files/mode` | 18+ confirmation · set or clear the file-search mode cookie |
| `/files/feed.xml` | RSS of the newest safe matches for any search or filter (`q`, `h`, `quality`, `type`, `lang`) |
| `/files/poster` | Cinemeta poster for a mainstream release name (redirects to the image proxy) |
| `/files/preview/:token` | A file result's preview picture, passed straight through (never cached or stored) |
| `/opensearch.xml` | Add Quantum file search to a browser's search engines |
| `/api/files/status` · `/api/files/refresh` | Index status · refresh (`x-index-token`) |
| `/configure` · `/:config/configure` | Configurator (the second form reloads an existing link's settings) |
| `/privacy` | What is stored (no accounts, no analytics) and the 18+ policy |
| `/health` | Readiness, version, uptime, configured-provider summary, public source and route response times |
| `/status` | Human-readable status: uptime, index freshness, public source health and route latency |

## Development

```bash
npm ci
npm run dev            # watch mode
npm run check          # typecheck + lint + tests
npm run build && npm start
```

Tests use Node's built-in test runner through `tsx`; upstream HTTP is mocked, so the suite runs
offline. See [CONTRIBUTING.md](CONTRIBUTING.md) for layout, conventions and how to add a source or
debrid provider.

## Limitations

- Public indexers are best-effort; a dead tracker means fewer results, not an error.
- Adult-site search depends on `yt-dlp` and the sites' HTML; selectors change.
- Stremio's built-in player must support the returned container/codec (most 1080p H.264 MP4/MKV
  files do).
- Without debrid, the P2P fallback needs Stremio's torrent engine, and downloads via `/d` require a
  debrid account.

## Contributing, security and license

- [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) ·
  [Changelog](CHANGELOG.md)
- Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).
- Licensed under the [MIT License](LICENSE).

## Disclaimer

Quantum hosts no content. It indexes links that third parties already publish and resolves them
through the user's own debrid accounts and services. Users are responsible for complying with the
laws of their country and with the terms of the services they use. Adult and file-host catalogs are
opt-in and disabled by default. Quantum is not affiliated with Stremio or with any debrid provider,
indexer or file host.
