# Self-hosting

Quantum is a single Node.js process (Fastify) with no database. It needs a writable directory for
two small files — the play-token secret and the file index — and, for Stremio clients outside your
LAN, a public HTTPS URL.

- [Run it](#run-it): Docker, Docker Compose, or from source
- [Environment variables](#environment-variables)
- [Reverse proxy and `PUBLIC_URL`](#reverse-proxy-and-public_url)
- [Data, secrets and backups](#data-secrets-and-backups)
- [File index and SearxNG](#file-index-and-searxng)
- [Reference deployment (Traefik)](#reference-deployment-coolify--traefik)

## Run it

### Docker

```bash
docker build -t quantum .
docker run --rm -p 7010:7010 --env-file .env -v quantum-data:/data quantum
```

The image (`node:25-alpine`, multi-stage) runs as the non-root `node` user, exposes port `7010`,
sets `SECRET_FILE=/data/quantum-secret` and has a `HEALTHCHECK` on `/health`. Mount a volume at
`/data` and set `FILE_INDEX_FILE=/data/file-index.json` so the secret and index survive restarts.
Optionally place a local elCinema catalogue at `/data/elcinema-index.json` (`ELCINEMA_INDEX_FILE`).
Opt-in saved profiles live in `quantum-profiles.json` next to the index (`PROFILE_FILE` overrides) and belong in the same backup.

Release tags also publish an image to the public `ghcr.io/amiriteorg/quantum-stremio` registry
(tags `X.Y.Z`, `X.Y` and `latest`) via [`.github/workflows/release.yml`](../.github/workflows/release.yml).
The legacy `ghcr.io/wckdboy/quantum-stremio` path stops at `1.12.0`.

### Docker Compose

```bash
cp .env.example .env    # edit it
docker compose up -d
```

[`docker-compose.yml`](../docker-compose.yml) publishes `7010:7010`, reads `.env`, mounts the
`quantum-data` volume at `/data`, and sets `SECRET_FILE=/data/quantum-secret` and
`FILE_INDEX_FILE=/data/file-index.json`. `PUBLIC_URL` defaults to `http://localhost:7010`.

### From source

Requires **Node.js 20.6+** (CI tests 20, 22 and 24; the image uses 22).

```bash
npm ci
npm run build
npm start               # node dist/index.js → http://localhost:7010
```

For development use `npm run dev` (`tsx watch`). `yt-dlp` is optional; install it
(`pipx install yt-dlp`) to enable direct adult-site search. The Docker image bundles a
pinned `yt-dlp` musllinux build, so container installs need nothing.

On macOS, port `7000` is taken by AirPlay, which is why Quantum defaults to `7010`.

### Check it

```bash
curl -sS http://localhost:7010/health
curl -sS http://localhost:7010/manifest.json | head -c 200
npm run smoke -- http://localhost:7010          # from a checkout; add --deep to test streams too
```

`/status` shows the same health as a page: uptime, index freshness, source health and response
times.

Then open `http://localhost:7010/configure`, copy the install link and add it to Stremio.

## Logging and privacy

Addon URLs contain users' encoded settings, including their keys. Do not keep request-path access
logs for Quantum. The reference deployment sets
`traefik.http.routers.<router>.observability.accesslogs: "false"` on every Quantum and SearxNG
router (Traefik ≥ 3.1). Quantum itself logs errors by route pattern only.

## Environment variables

Every variable is optional. Credential variables (`RD_KEY`, `TB_KEY`, `AD_KEY`, `DL_KEY`,
`OC_KEY`, `PM_KEY`, `NZB_INDEXERS`, `TORZNAB_INDEXERS`, `PROWLARR_*`, `TPDB_KEY`, `STASHDB_KEY`,
`FANSDB_KEY`, `FILEJOKER_API_KEY`, `K2S_*`, `TEZFILES_*`, `GOFILE_TOKEN`, `SMG_COOKIE`) are used only by the
server's own background jobs (the file indexer). They are **not** lent to users unless you set:

| Variable | Description |
| --- | --- |
| `SHARE_SERVER_KEYS` | `true` to let every user of this instance use your credentials for anything they leave blank (the bare `/manifest.json` too). Default off — only for a private, single-household instance. See [ADR 0002](adr/0002-users-bring-their-own-keys.md). |
| `RATE_LIMIT` | Per-client request limits. Unset or `on` uses the defaults (per minute: 240 addon requests, 60 plays, 120 searches/feeds, 600 proxied images, posters and previews, 120 pages, 6 key checks), a number scales them (`2` doubles), `off` disables them. Over the limit, clients get `429` with `Retry-After`. |
| `ALERT_WEBHOOK_URL` | Optional webhook for operator alerts. Quantum POSTs JSON (`text` for Slack-style hooks, `content` for Discord, plus `event` and `items`) when a public search source goes down or recovers (checked every 5 minutes over its last 20 requests) and when index sources start or stop failing. Only changes are sent. Messages name sources only: no user data, addresses or keys. |
| `PRIVATE_URLS` | `allow` (default) or `block`. With `block`, addresses from users' configurations (Newznab, Torznab and Prowlarr URLs, RSS feeds, NZB links) may not resolve to loopback, private, link-local or other reserved addresses, checked on every redirect. Indexers and feeds set in this server's own env stay allowed. Set `block` on any instance open to the public. |
| `TRUST_PROXY` | How many reverse proxies sit in front of Quantum (default `1`). The client address used for rate limits is the one the nearest trusted proxy saw; `true` trusts any `X-Forwarded-For`, which lets clients pick their own address. |

Credential-free values (public URL, public feeds, index settings) always apply.

A copy with comments lives in [`.env.example`](../.env.example).

### Server

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `7010` | Listen port. |
| `HOST` | `0.0.0.0` | Listen address. |
| `PUBLIC_URL` | request host | Public base URL used in generated links. Set it behind a reverse proxy. |
| `SECRET` | — | Play-token secret (≥ 16 characters, otherwise ignored). `QUANTUM_SECRET` is accepted as an alias. |
| `SECRET_FILE` | `.quantum-secret` | Where the generated secret is stored when `SECRET` is unset (`/data/quantum-secret` in the image). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

### Debrid

| Variable | Purpose |
| --- | --- |
| `RD_KEY` | Real-Debrid API token |
| `TB_KEY` | TorBox API key |
| `AD_KEY` | AllDebrid API key |
| `DL_KEY` | Debrid-Link API key |
| `OC_KEY` | Offcloud API key |
| `PM_KEY` | Premiumize API key |

Unconfigured providers are skipped. With no debrid key, torrent results fall back to P2P.

### Own index (optional)

| Variable | Default | Purpose |
| --- | --- | --- |
| `QNTM_CORE_URL` | — | Base URL of a self-hosted [qntm-core](https://github.com/amiriteorg/qntm-core) API (own DHT index, e.g. `http://127.0.0.1:7010`). When set, `/search` results join every search as a supplementary torrent source (`QNTM Index`). Safe-mode filtering applies; adult releases only appear in opt-in 18+ searches. Off by default. |

### Usenet and indexers

| Variable | Purpose |
| --- | --- |
| `NZB_INDEXERS` | JSON array of `{ "name", "url", "key", "categories"? }` Newznab indexers. |
| `TORZNAB_INDEXERS` | JSON array for Jackett/Torznab endpoints (same shape). |
| `PROWLARR_URL` / `PROWLARR_KEY` | Prowlarr server (both required). |
| `TRAKT_CLIENT_ID` / `MDBLIST_KEY` | Keys for list catalogs. Only lent to users with `SHARE_SERVER_KEYS=true`. |
| `TMDB_API_KEY` | Optional TMDB v3 key (server fallback for profiles without one). Looks up English/Latin/translated titles for Arabic search first (cached); elCinema remains the fallback when unset or unmatched. |
| `TVDB_API_KEY` / `TVDB_PIN` | Optional TheTVDB v4 key (+ subscriber PIN when required). Used first for series titles; TMDB remains for movies and as series fallback. |
| `ELCINEMA_INDEX_FILE` | Optional local elCinema title catalogue (`/data/elcinema-index.json` in Compose; default `.quantum-elcinema-index.json`), built by the standalone `elcinema-index` tool and optionally enriched with `npm run merge:elcinema` (missing Arabic/English names and platform tags). Checked before the live elCinema bridge; names/IDs/year/type/platforms only. See [elcinema-index.md](elcinema-index.md). |
| `EASYNEWS_USERNAME` / `EASYNEWS_PASSWORD` | Easynews account (both required). Easynews streams pass through this server's proxy, so they use its bandwidth. |

### File hosts and file search

| Variable | Default | Purpose |
| --- | --- | --- |
| `RSS_FEEDS` | — | JSON array of `{ "name", "url", "adult"?, "type"? }` file feeds. |
| `FILE_INDEX_FILE` | `.quantum-file-index.json` | Path of the persistent hoster index (`/data/file-index.json` in Compose). |
| `FILE_INDEX_ENABLED` | `true` | `false`, `0`, `no` or `off` disables the index refresh timer. |
| `FILE_INDEX_REFRESH_HOURS` | `6` | Background refresh interval, 0–168. `0` disables the periodic timer. |
| `FILE_INDEX_PAGES` | — | JSON array of `{ "name", "url", "pages"?, "follow"? }` listing pages. `{page}` placeholder supported. |
| `FILE_INDEX_DORKS` | — | Search queries as a JSON array, one per line, or `auto` for the starter list. |
| `FILE_INDEX_SEARCH` | auto | Dork backend: `google`, `searx` or `brave_api` (`brave`, keyless scraping, is disabled because search.brave.com's robots.txt disallows it). |
| `FILE_INDEX_DORK_RESULTS` | `10` | Results read per dork (1–50). |
| `FILE_INDEX_THREAD_BUDGET` | `180` | Forum threads followed per refresh (max `2000`). |
| `FILE_INDEX_PRESETS` | — | Built-in sources, comma-separated: `scnlog`, `rlsbb`, `rlsbb-movies`, `rlsbb-tv`, `rlsbb-movies-archive`, `rlsbb-tv-archive`, `scnlog-movies`, `scnlog-tv`, `scnlog-foreign`, `scnlog-xxx`, `pornbb-videos`, `pornbb-hd`, `pornbb-movies`, `pornbb-models`, `pornbb-vr`, or `all`. See [file-index.md](file-index.md#presets). |
| `FILE_INDEX_PAGE_DEPTH` | — | One-off backfill: raise the page count of paged presets (max `50`). |
| `FILE_INDEX_DORKS_PER_RUN` | `4` for `auto` | Dorks (query, result page) run per refresh, rotating through the pool. |
| `FILE_INDEX_TOKEN` | — | Enables `POST /api/files/refresh` when the `x-index-token` header matches. |
| `GOOGLE_CSE_KEY` / `GOOGLE_CSE_CX` | — | Google Custom Search credentials (`google` backend). |
| `SEARX_URL` | — | SearxNG base URL with JSON output enabled (`searx` backend). |
| `SEARX_ENGINES` | — | Comma list restricting SearxNG engines, e.g. `searchrockit,luxxle`. |
| `BRAVE_SEARCH_KEY` | — | Brave Search API key (`brave_api` backend). |
| `SMG_COOKIE` | — | `forums.socialmediagirls.com` session cookie (hidden file links, SMG forum feeds). |
| `FILEJOKER_USER` / `FILEJOKER_PASS` | — | FileJoker premium account login (website accounts have no API key). |
| `FILEJOKER_API_KEY` | — | Optional reseller FileJoker API key (`api.filejoker.net`). |
| `K2S_USER` / `K2S_PASS` | — | Keep2Share premium login. |
| `TEZFILES_USER` / `TEZFILES_PASS` | — | TezFiles premium login. |
| `GOFILE_TOKEN` | — | Optional GoFile premium account token (GoFile's API serves premium accounts only). |

### Adult metadata (opt-in)

| Variable | Purpose |
| --- | --- |
| `TPDB_KEY` | ThePornDB API key |
| `STASHDB_KEY` / `STASHDB_URL` | StashDB API key and GraphQL endpoint (default `https://stashdb.org/graphql`) |
| `FANSDB_KEY` | FansDB API key (fixed endpoint `https://fansdb.cc/graphql`) |
| `YTDLP_PATH` | `yt-dlp` binary (default `yt-dlp` on `PATH`) |
| `YTDLP_COOKIES` | Cookie file passed to `yt-dlp --cookies` |
| `YTDLP_ARGS` | Extra `yt-dlp` arguments, whitespace-separated |

`TPDB_KEY` / `STASHDB_KEY` / `FANSDB_KEY` only turn adult catalogs on for users when
`SHARE_SERVER_KEYS=true` (a shared key counts as adult opt-in). Without sharing, each user opts in
with their own key or the Adult catalogs switch.

### Gotchas

- JSON variables (`NZB_INDEXERS`, `TORZNAB_INDEXERS`, `RSS_FEEDS`, `FILE_INDEX_PAGES`, a JSON
  `FILE_INDEX_DORKS`) that do not parse are ignored silently.
- If any URL in the env-derived config is invalid (for example an indexer URL without `http(s)://`),
  `configFromEnv` falls back to **debrid keys only** and drops every other env setting. Check
  `/health` after changing env JSON.
- A `SECRET_FILE` that exists but holds fewer than 32 characters is overwritten with a new secret.

## Reverse proxy and `PUBLIC_URL`

Stremio requires HTTPS for remote addons (plain HTTP works on `localhost`). Put Quantum behind any
TLS-terminating proxy (Traefik, Caddy, nginx) and set `PUBLIC_URL` to the external origin, for
example `PUBLIC_URL=https://quantum.example.com`.

Without `PUBLIC_URL`, Quantum derives the base URL from `X-Forwarded-Proto` / `X-Forwarded-Host`
and falls back to the `Host` header. Generated links — play tokens,
the stream proxy, the image proxy, the configurator's install link — all use this base.

Quantum trusts one proxy hop by default (`TRUST_PROXY=1`) for the client address used by rate
limits. With Cloudflare's orange-cloud proxy in front of your proxy, set `TRUST_PROXY=2`.

Requirements for the proxy:

- Allow long paths: the config segment can be up to 16 KB and play tokens are long.
- Do not buffer or time out streaming responses on `/x/…` (the HLS-aware proxy) and `/d/…`
  (downloads); pass `Range` headers through.
- Keep the manifest URL private: it contains user keys. Avoid logging full request paths if you
  can.

## Data, secrets and backups

| File | Default path | Image / Compose path | Purpose |
| --- | --- | --- | --- |
| Token secret | `.quantum-secret` | `/data/quantum-secret` | AES-256-GCM key material for play, proxy, image and link tokens. Generated on first start (mode `0600`) unless `SECRET` is set. |
| File index | `.quantum-file-index.json` | `/data/file-index.json` | Hoster index, JSON `v: 1`, written atomically. |

- If the secret changes, every previously issued play/download link stops working (Stremio simply
  asks for a fresh stream list). Addon install URLs are **not** affected; they are not encrypted.
- On a read-only filesystem, Quantum falls back to a per-process random secret: links stay valid
  only until the process restarts.
- Back up the data directory (the reference deployment uses `/opt/quantum/data`). There are no
  schema migrations; rolling back means redeploying the previous image and restoring that directory.

## File index and SearxNG

The local index makes file hosts such as FileJoker searchable without crawling them. How it works,
which sources it reads and what it never touches are described in [file-index.md](file-index.md).

Operational summary:

- With any index source configured (`RSS_FEEDS`, `FILE_INDEX_PAGES`, `FILE_INDEX_DORKS`,
  `FILE_INDEX_PRESETS` or `SMG_COOKIE`), the server runs a first refresh 5 seconds after start and
  then every `FILE_INDEX_REFRESH_HOURS` hours.
- Build or refresh it by hand: `npm run index:files`, or
  `npm run index:files -- --dorks --presets` for the starter dorks plus all built-in presets.
  A running server picks up the new file within 30 seconds.
- `GET /api/files/status` returns the entry count, last update and configured sources.
- `POST /api/files/refresh` with header `x-index-token: $FILE_INDEX_TOKEN` refreshes now. It returns
  `404` when `FILE_INDEX_TOKEN` is unset, `401` for a wrong token and `400` when no sources are
  configured.

### SearxNG backend

Dorks need a search backend: Google Custom Search, your own SearxNG, or the Brave Search API
(`BRAVE_SEARCH_KEY`). Keyless Brave scraping is disabled because search.brave.com's robots.txt
disallows it.

```bash
install -d -m 755 /opt/quantum/searxng
install -m 644 deploy/searxng/settings.yml /opt/quantum/searxng/settings.yml
umask 077
printf 'SEARXNG_SECRET=%s\n' "$(openssl rand -hex 32)" > /opt/quantum/searxng/env
```

Edit `server.base_url` in `settings.yml` to your own hostname, then point Quantum at it over the
internal Docker network:

```dotenv
SEARX_URL=http://qntm-searxng:8080      # internal network, no TLS/DNS dependency
SEARX_ENGINES=searchrockit,luxxle       # engines that actually return dork results
FILE_INDEX_SEARCH=searx
FILE_INDEX_DORKS=auto
FILE_INDEX_PRESETS=all
FILE_INDEX_TOKEN=...                    # enables POST /api/files/refresh
```

## Reference deployment (Coolify / Traefik)

[`deploy/coolify-quantum.yml`](../deploy/coolify-quantum.yml) is the live deployment of
`https://qntm.sh`. Use it as a template for a Traefik-fronted setup:

- The app joins an existing external Docker network (`coolify`) and publishes **no host port**, so
  only Traefik can reach it.
- Traefik terminates TLS with a Let's Encrypt HTTP-01 resolver. Labels add an HTTP→HTTPS redirect,
  HSTS (one year, subdomains), `nosniff`, `frameDeny`, `Referrer-Policy: no-referrer` and
  compression.
- The container runs with `no-new-privileges`, rotated JSON logs, `restart: unless-stopped`, the
  image's non-root user and healthcheck.
- `/opt/quantum/data` is mounted at `/data`; `/opt/quantum/.env` supplies the environment.
- SearxNG is the second service in the same file, with its own router, a Traefik rate limit and
  `X-Robots-Tag: noindex, nofollow`.

```bash
cd /opt/quantum
install -d -m 700 data
openssl rand -hex 32 > data/quantum-secret && chmod 600 data/quantum-secret
docker compose -f deploy/coolify-quantum.yml up -d --build
```

If you sync the checkout to the host with `rsync --delete`, exclude the runtime directories the
repository does not contain (`searxng/`, `data/`, `.env`). Otherwise the next sync deletes the
SearxNG config, its secret and the file index, and `compose up` fails on the missing env file.

To adapt it, change the `Host(...)` rules, `PUBLIC_URL` and `SEARXNG_BASE_URL`, and the network
name if you are not on Coolify. DNS records for Let's Encrypt HTTP-01 must point straight at the
host (on Cloudflare: DNS-only, not proxied).

### Other ways to get HTTPS

The addon is a live Node server, so static hosting such as GitHub Pages cannot run it. For a
personal instance at home, a tunnel works well, for example Tailscale Funnel:

```bash
tailscale funnel --bg --https=10000 http://127.0.0.1:7010
```

Then use `https://<machine>.<tailnet>.ts.net:10000/configure` on your phone, tablet or TV, and set
`PUBLIC_URL` to that origin. To keep the server running at login on macOS or Linux, use your
platform's service manager (launchd, systemd) to run `node dist/index.js` with your environment.
