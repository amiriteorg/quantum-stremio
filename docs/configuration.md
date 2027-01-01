# Configuration reference

Quantum keeps no per-user state by default. Everything a user configures — debrid keys, indexers, filters,
playback options — lives in a JSON document that is encoded into the addon URL. This page is the
reference for that document (schema `v: 1`). The source of truth is
[`src/core/types.ts`](../src/core/types.ts) (`Config`) and the `normalize*` functions in
[`src/core/config.ts`](../src/core/config.ts).

For server-side environment variables see [self-hosting.md](self-hosting.md). For why the config
lives in the URL see [ADR 0001](adr/0001-config-in-addon-url.md).

## How the config travels

1. The Configure page (`/configure`) builds a JSON object in the browser. It writes only values
   that differ from the defaults, in a fixed key order, so loading and re-saving a link without
   changes yields the identical link. Fields the form does not expose are carried through untouched.
2. The JSON is encoded as **base64url** (RFC 4648 §5, no padding).
3. The encoded string becomes the first path segment of every addon URL:

```text
https://qntm.sh/<encoded-config>/manifest.json
https://qntm.sh/<encoded-config>/catalog/movie/quantum-movies/search=dune.json
https://qntm.sh/<encoded-config>/stream/movie/tt1160419.json
```

Encode one yourself:

```bash
node -e 'console.log(Buffer.from(JSON.stringify({v:1,debrid:{torbox:"TB_KEY"}})).toString("base64url"))'
```

On every request the server decodes the segment (`decodeConfig`), rejects anything longer than
16,384 characters or that is not a JSON object, and runs it through `normalizeConfig`. Normalisation
is forgiving: unknown fields are dropped, strings are trimmed and length-capped, numbers are rounded
and clamped to the ranges below, and invalid enum values are ignored. A URL field that is not a
valid `http(s)` URL is the one hard error (`ConfigError`).

The bare `/manifest.json` (or the literal segment `default`) uses the server's environment
configuration instead of a user document.

> **Keep the addon URL private.** A plain link embeds your debrid and indexer keys as base64, which
> is an encoding, not encryption. Anyone holding a link — plain or encrypted — can use those keys.
> Play links (`/p/…`, `/d/…`) are sealed with AES-256-GCM and never expose keys.

### Encrypted links

The configurator encrypts links by default ("Hide my keys in the link"): it sends the document to
`POST /api/config/seal`, which returns the same document sealed with the server's AES-256-GCM
secret (`q1.…`). Sealed segments contain a `.` and plain ones never do, so both are accepted on
every route. A sealed link only works on the server that made it, and stops working if that
server's secret changes. Opening `/<sealed>/configure` shows the settings with keys masked; saving
restores each masked key from the original link, only into the same place and only while its URL
or user name is unchanged. See [ADR 0003](adr/0003-encrypted-addon-links.md).

### Saved profiles (update in place)

Changing a setting normally creates a new addon link, and Stremio keeps using the old one until it
is reinstalled. "Keep this link updated automatically" in Configure (or opening a
`/p_<id>/configure` link) instead stores the configuration on the server as a **saved profile**:
the link carries only the random `p_<id>` segment and the config is stored sealed with the server
secret in `quantum-profiles.json` next to the file index (`PROFILE_FILE` overrides). Saving in
Configure updates the stored document, so the addon installed in Stremio picks up the change on
its next request — no reinstall, no new URL. Profiles are opt-in, bearer-secret like links, and
can be deleted with `DELETE /api/profile/<segment>`; see ADR 0004.

## Server keys (`useServerKeys`)

**Every user brings their own keys.** Operator credentials from environment variables — debrid
keys, Newznab/Torznab/Prowlarr, ThePornDB/StashDB keys, hoster logins and forum cookies — are
**not** applied to anyone's requests unless the operator sets `SHARE_SERVER_KEYS=true`
([ADR 0002](adr/0002-users-bring-their-own-keys.md)). Without sharing, only credential-free server
settings (public URL, public feeds, index settings) are merged, and old play tokens that still carry
server keys have them removed on use.

When sharing is on, `effectiveConfig` merges the operator's values into each user's document:

| Field | Merge rule when `useServerKeys` is not `false` |
| --- | --- |
| `debrid` | Per provider; the user's key wins over the server's. |
| `debridOrder` | User order first, then server order, then the default order; only configured providers remain. |
| `newznab`, `torznab`, `prowlarr`, `easynews`, `anime` | Server value is used only if the user has none. |
| `files` | Server value if the user has none; otherwise a shallow merge where user fields win, `hosters` are merged per hoster, and `feeds` fall back to the server's when the user has none. |
| `adult` | Merged when the server has adult keys; user fields win, `stashdb`/`web` from the user replace the server's. |
| `publicUrl` | Server value if the user has none. |
| `filters`, `playback`, `torrent`, `subtitles`, `name` | Never merged; the user's values (or the defaults) apply. |

`useServerKeys` only matters when the operator shares keys. It then defaults to on: only an
explicit `false` turns the merge off. A user who sets it to
`false` gets exactly what is in their document. (ThePornDB and StashDB keys from the server
environment can still be used as a fallback by the adult providers.)

## Top-level fields

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `v` | `1` | `1` | Schema version. Always written as `1`. |
| `name` | string (≤ 64) | `"Quantum"` | Addon name shown in Stremio. |
| `useServerKeys` | boolean | on | Only has an effect when the operator sets `SHARE_SERVER_KEYS=true`. See above. |
| `publicUrl` | http(s) URL | request host | Base URL for generated links (play, proxy, images). Trailing slashes are removed. |
| `debrid` | object | `{}` | See [Debrid](#debrid). |
| `debridOrder` | `DebridId[]` | see below | Provider priority. |
| `torrent` | object | all on | See [Torrent sources](#torrent-sources). |
| `newznab` | array | none | See [Usenet and indexers](#usenet-and-indexers). |
| `torznab` | array | none | See [Usenet and indexers](#usenet-and-indexers). |
| `prowlarr` | object | none | See [Usenet and indexers](#usenet-and-indexers). |
| `easynews` | object | none | See [Usenet and indexers](#usenet-and-indexers). |
| `lists` | array (≤ 12) | none | Trakt / MDBList lists shown as catalogs: `{ source: "trakt" \| "mdblist", id, name? }`. `id` accepts a list URL, `user/list-slug`, `user/watchlist` (Trakt) or a numeric MDBList id; it is stored as `user/slug` or the number. Each list adds a movie and a series row. |
| `library` | boolean | `false` | Adds "Your debrid library" movie and series rows with the finished downloads in your own debrid accounts (Real-Debrid, TorBox, AllDebrid, Debrid-Link, Offcloud), and matching library releases also join stream searches as cached results (shown with the 💾 badge and played from that account first). Read-only; release names are matched to their titles through Cinemeta, unmatched releases stay playable. Needs a debrid key in the link. |
| `listKeys` | object | none | `{ trakt?: client id, mdblist?: API key }`. A list is only offered when its service has a key. Masked in encrypted links. |
| `anime` | object | enabled | See [Anime](#anime). |
| `adult` | object | off | See [Adult](#adult-opt-in). |
| `files` | object | see below | See [File hosts and file search](#file-hosts-and-file-search). |
| `filters` | object | see below | See [Filters](#filters). |
| `playback` | object | see below | See [Playback](#playback). |
| `subtitles` | boolean | `true` | `false` removes the subtitles resource from the manifest and returns no subtitles. |

## Debrid

```json
{ "debrid": { "realdebrid": "…", "torbox": "…", "alldebrid": "…", "debridlink": "…", "premiumize": "…", "offcloud": "…" } }
```

| Field | Type | Notes |
| --- | --- | --- |
| `debrid.realdebrid` | string (≤ 512) | Real-Debrid API token. |
| `debrid.torbox` | string (≤ 512) | TorBox API key. Supports Usenet. |
| `debrid.alldebrid` | string (≤ 512) | AllDebrid API key. |
| `debrid.debridlink` | string (≤ 512) | Debrid-Link API key. |
| `debrid.offcloud` | string (≤ 512) | Offcloud API key. Supports Usenet. |
| `debrid.premiumize` | string (≤ 512) | Premiumize API key. Torrents and file-host links. |
| `debridOrder` | array of the ids above | Unknown ids are dropped. Missing providers are appended in the default order `realdebrid, torbox, alldebrid, debridlink, premiumize, offcloud`. Only providers with a key are kept. |

Whitespace inside keys is removed. With no debrid key at all, torrent results are returned as P2P
streams for Stremio's built-in torrent engine.

## Torrent sources

All sources are on by default. Only values that differ from the default are stored.

| Field | Default | Source |
| --- | --- | --- |
| `torrent.apibay` | `true` | The Pirate Bay (apibay) |
| `torrent.knaben` | `true` | Knaben |
| `torrent.bitsearch` | `true` | BitSearch DHT index (mainstream and adult; adult categories only answer adult queries) |
| `torrent.yts` | `true` | YTS |
| `torrent.eztv` | `true` | EZTV |
| `torrent.torrentscsv` | `true` | Torrents-CSV |
| `torrent.nyaa` | `true` | Nyaa (anime) |
| `torrent.archive` | `true` | Internet Archive public-domain feature films (direct web streams) |

## Usenet and indexers

```json
{
  "newznab": [{ "name": "nzb.life", "url": "https://nzb.life/api", "key": "…", "categories": [2000, 5000] }],
  "torznab": [{ "name": "jackett", "url": "http://jackett:9117/api/v2.0/indexers/all/results/torznab", "key": "…" }],
  "prowlarr": { "url": "http://prowlarr:9696", "key": "…", "indexerIds": [1, 4] }
}
```

| Field | Type | Limits / notes |
| --- | --- | --- |
| `newznab[]` | `{ name?, url, key, categories? }` | Up to 25 entries. Entries without `url` or `key` are skipped. `name` (≤ 64) defaults to the URL host. `categories`: up to 20 integer ids (1–999,999); empty means all. |
| `torznab[]` | same shape as `newznab` | Up to 25 entries. Jackett or any Torznab endpoint. |
| `prowlarr` | `{ url, key, indexerIds? }` | Dropped unless both `url` and `key` are set. `indexerIds`: up to 50 integers. |
| `easynews` | `{ username, password }` | Dropped unless both are set. Easynews searches and streams Usenet itself, so no indexer or debrid is needed. Streams are played through the server's proxy, which adds the login as a header; the password never reaches the player. |

NZB results need a Usenet-capable debrid provider: **TorBox** or **Offcloud**. Newznab aggregators
(such as nzb.life) are only queried when one of those accounts is configured; torrent-only users
do not pay the search latency or rate-limit cost.

TorBox limits Usenet submissions [per API token](https://api-docs.torbox.app/docs/rate-limits).
Quantum submits TorBox NZBs on play unless you explicitly set `playback.autoCache` to
`true` for background search submissions. Next-episode prefetch is a separate setting.
Retries reuse the same NZB job for up to six hours within a server process. A processing
response (409) means the file is still being prepared. An account restriction (403) or
rate limit (429) pauses affected submissions while other providers can still serve the release.
A failed extraction or a finished archive without playable video (422) pauses that job for
ten minutes. Choose another stream in the meantime.

## Anime

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `anime.enabled` | boolean | `true` | `false` empties the AniList anime catalogs. |
| `anime.showInMain` | boolean | — | Accepted and stored; reserved (no effect in the current code). |

## Adult (opt-in)

Adult catalogs are only advertised (and `behaviorHints.adult` only set) when `adultEnabled` is true:
`adult.enabled === true`, or `adult.showInMain === true`, or `adult.web.enabled === true`, or a
ThePornDB, StashDB or FansDB key is present. `adult.enabled: false` always wins and turns them off.

`Quantum · Adult` searches ThePornDB/StashDB/FansDB when keys are present and falls back to adult
torrents plus direct site search; `Quantum · Adult new` lists recent scenes; `Quantum · Adult files`
browses the full local file-host index with its own resolution and hoster filters. Web scenes are
resolved with `yt-dlp` on playback and proxied with the right `Referer`.

Adult **torrent and NZB** rows also get scene art: release names are matched against the configured
metadata providers (ThePornDB/StashDB/FansDB) and, when no key is set, against the keyless PornDD
catalog; missing covers are resolved lazily through `/files/adult-poster` and fall back to the
neutral 18+ cover. Collection pages (PWA) use the same route.

| Field | Type | Notes |
| --- | --- | --- |
| `adult.enabled` | boolean | Explicit opt-in / opt-out. |
| `adult.tpdb` | string | ThePornDB API key. |
| `adult.stashdb.url` | http(s) URL | StashDB GraphQL endpoint (default `https://stashdb.org/graphql`). |
| `adult.stashdb.key` | string | StashDB API key. |
| `adult.fansdb` | string | FansDB API key (fixed endpoint `https://fansdb.cc/graphql`). Creator-focused metadata for OnlyFans/Fansly/ManyVids scenes. |
| `adult.web.enabled` | boolean | Direct site search (on by default once adult is enabled). RedTube is searched through its public JSON API; the other sites via `yt-dlp` (bundled with the Docker image, optional otherwise). |
| `adult.web.sites` | string[] | Any of: `pornhub`, `xvideos`, `xhamster`, `spankbang`, `xnxx`, `hqporner`, `motherless`, `redtube`, `youporn`, `txxx`. Default: all. Unticking a site on Configure filters it out of adult searches, the Tube row and stream results. |
| `adult.web.maxPerSite` | integer 1–30 | Results per site (the search clamps it to 2–20; default 8). |
| `adult.discreet` | boolean | Show a neutral 18+ cover in adult catalog rows; the detail page still shows the real poster, cast and metadata. |
| `adult.showInMain` | boolean | Counts as opt-in for the adult catalogs. |

Adult titles and index entries are also screened for minor-coded material, JAV/idol markers and
non-consensual markers (leaks, hidden/spy cameras, deepfakes, revenge porn, upskirt and similar).
Those entries are never indexed or shown, in any mode.

## File hosts and file search

File-host catalogs (`Quantum · File search`, `Quantum · New files`) are opt-in: they are
advertised when `files.catalogs` is `true`, or when `files.enabled` is `true` and `catalogs` is
unset. `files.enabled: false` disables every file source and the catalogs.

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `files.enabled` | boolean | on (sources), catalogs off | `false` turns off all file sources. |
| `files.catalogs` | boolean | — | Advertise the file-host catalogs. |
| `files.porndd` | boolean | `true` | PornDD keyless search and RSS, resolved straight to MP4 (adult queries only). |
| `files.streams` | boolean | `true` | Offer mainstream releases from the file-host index (Rapidgator, Nitroflare, DDownload, FileJoker, K2S…) as Stremio streams for movies and episodes. Runs with a debrid key or a host login, and only offers links that account can open; only safe-classified, non-archive entries are offered. |
| `files.smg` | boolean | `true` | Social Media Girls search (adult queries only). |
| `files.smgCookie` | string (≤ 4096) | — | `forums.socialmediagirls.com` session cookie; reveals hidden links and enables the SMG forum feeds in the index. |
| `files.smgForums` | integer[] | `[33, 155, 138]` | XenForo forum ids (up to 25). Live search uses these instead of the defaults; the index reads them in addition to the defaults. |
| `files.feeds[]` | `{ name?, url, adult?, type? }` | — | Up to 25 RSS feeds. `name` ≤ 48 (defaults to host), `type` is `movie` or `series`. Adult feeds only answer adult queries. |
| `files.hosters.filejoker.user` / `.password` | string | — | Normal FileJoker account login. Website accounts have no API key, so this is the supported path: Quantum logs in and asks for the premium download link at play time. |
| `files.hosters.filejoker.apiKey` | string | — | Optional FileJoker API key, only for reseller accounts that were given one. |
| `files.hosters.filejoker.cookie` | string | — | Optional browser session cookie for filejoker.net. Use this when server logins hit FileJoker's captcha: log in in a browser, copy the `Cookie` header for filejoker.net from DevTools → Network, and paste it here. Playback uses this session directly. |
| `files.hosters.keep2share` | `{ user?, password? }` | — | Keep2Share premium login. |
| `files.hosters.tezfiles` | `{ user?, password? }` | — | TezFiles premium login. |
| `files.webdav` | `{ url, user, password, name? }` | — | Videos on the visitor's own Nextcloud (or any WebDAV drive). Searched live for every query and streamed through the proxy with their Basic auth; nothing is written to the shared file index. `url` is the folder's WebDAV address (≤ 2048), `name` ≤ 32 labels the stream cards. An app password is recommended. |
| `files.hosters.gofile.token` | string | — | GoFile account token. GoFile's API only serves premium accounts; without a token GoFile links open on gofile.io. |
| `files.index` | object | — | Local hoster index settings, see below. |
| `files.maxLinks` | integer 1–20 | — | Accepted and stored; reserved (no effect in the current code). |

Keep2Share, TezFiles, Rapidgator, Nitroflare, DDownload and the wider set of 150+ premium hosts
(Mega, Dropbox, Google Drive, ClicknUpload, Filer.net, UploadGig, Fikper, …) are unlocked by the
debrid providers that still list them (the server refreshes Real-Debrid's, TorBox's, AllDebrid's,
Debrid-Link's and Premiumize's published host lists every six hours; Offcloud follows its
documented list; a verified snapshot covers cold starts), so a hoster login is optional. FileJoker is no longer listed by the major debrid services and needs its own login. K2S/TezFiles
auth tokens and successful FileJoker login sessions are cached per account (short TTL) so multiple
links do not trigger a login per play. If a debrid fails to unlock a host, it is deprioritized for
that host for five minutes so the next link tries a working provider first. Links whose host
nothing in the document can open are kept but labelled "Needs debrid", and rank below links the
visitor can actually play.

### `files.index`

The local index is server-wide: it is built from the **server's** configuration (environment
variables), not from individual user documents. These fields are read from the server env config
by the background refresh and the `npm run index:files` CLI. See [file-index.md](file-index.md).

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `files.index.enabled` | boolean | `true` | `false` disables the refresh timer. |
| `files.index.refreshHours` | number 0–168 | `6` | `0` disables the periodic timer. |
| `files.index.pages[]` | `{ name?, url, pages?, follow? }` | — | Up to 20 listing pages. `pages` 1–50; `{page}` in the URL is replaced with the page number. `follow` (default `true`) follows same-site forum threads once. |
| `files.index.dorks` | string[] | — | Up to 40 search queries (≤ 200 chars). `["auto"]` uses the built-in starter list. |
| `files.index.search` | `google` \| `searx` \| `brave_api` \| `brave` | auto | Dork backend. Auto order: `google` (if `GOOGLE_CSE_KEY` + `GOOGLE_CSE_CX`), `brave_api` (if `BRAVE_SEARCH_KEY`), `searx` (if `SEARX_URL`), else `brave`, which is disabled (robots.txt) and reports an error instead of scraping. |
| `files.index.maxResultsPerDork` | integer 1–50 | `10` | Results read per dork. |

## Filters

| Field | Type | Range | Default | Notes |
| --- | --- | --- | --- | --- |
| `filters.maxResults` | integer | 0–1000 | `50` | Streams returned; `0` means unlimited (no cap after ranking). |
| `filters.maxPerSource` | integer | 0–1000 | `40` | Candidates per source before ranking; `0` means unlimited — torrent/NZB sources paginate up to 500 results each. |
| `filters.minSeeders` | integer | 0–100,000 | `1` | Applies when a source reports seeders. |
| `filters.minSizeMB` | integer | 0–100,000 | `40` | |
| `filters.maxSizeGB` | integer | 1–2000 | `200` | |
| `filters.qualities` | string[] | up to 8 | `["2160p","1080p","720p","480p"]` | Preference order. Values are normalised (`4k` → `2160p`, `1080` → `1080p`). |
| `filters.excludeCam` | boolean | | `true` | Drop CAM/TS rips. |
| `filters.exclude3d` | boolean | | `true` | Drop 3D SBS/HSBS rips, which most players show as a split image. |
| `filters.excludeHdr` | boolean | | `false` | Drop HDR10/HDR10+/Dolby Vision releases (useful for TVs/players that wash them out or refuse them). |
| `filters.maxPerResolution` | integer | 0–50 | `0` | Keep at most this many streams per resolution after ranking (`0` = unlimited). |
| `filters.languages` | `string[]` | ≤ 4 ISO 639-1 codes | `[]` | Preferred languages, best first. Releases tagged in them (FRENCH, iTA, NORDiC…) rank above others, even cached ones; MULTi releases count as a likely match. Untagged releases count as English. Unknown codes are dropped. |
| `filters.languagesOnly` | boolean | | `false` | With `languages` set, drop releases in none of them (multi-language releases stay). |
| `filters.requireCached` | boolean | | `false` | Only return results a debrid provider reported as cached. |
| `filters.cacheCheckTimeoutMs` | integer | 250–15,000 | `3000` | Budget for batched cache checks at stream-listing time. |

## Playback

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `playback.downloads` | boolean | `true` | Add a second "Download" stream (`/d/…`) per result. |
| `playback.proxy` | `auto` \| `always` \| `never` | `auto` | `auto`: redirect debrid CDN links, proxy web links. `always`: proxy every link. `never`: redirect everything (web sources are still proxied because they need headers). Downloads are always proxied. |
| `playback.resolveTimeoutMs` | integer 5,000–300,000 | `75000` | Budget for materialising an uncached torrent. |
| `playback.p2pFallback` | boolean | `false` | Accepted and stored; reserved. P2P streams are currently returned only when no debrid key is configured. |
| `playback.prefetchNext` | boolean | `true` | When an episode starts playing, find the release Quantum would list first for the next episode and, if it is not cached, add it to your debrid account so it is ready in time. At most once per episode per account every 6 hours; needs a torrent-capable debrid service. |
| `playback.autoCache` | boolean | `true` | After a search, hand the best uncached releases to every configured debrid account in the background, so a later search or episode finds them cached. Skips releases that are already cached and never runs with `filters.requireCached`. |
| `playback.autoCacheLimit` | integer 0–20 | `4` | How many releases auto-cache may queue per search; each goes to every configured debrid account that supports torrents. A failed hand-off is retried on a later search. |

## Example

```json
{
  "v": 1,
  "name": "Quantum (home)",
  "useServerKeys": false,
  "debrid": { "torbox": "TB_KEY", "realdebrid": "RD_KEY" },
  "debridOrder": ["torbox", "realdebrid"],
  "torrent": { "eztv": false },
  "newznab": [{ "name": "my-indexer", "url": "https://indexer.example/api", "key": "NZB_KEY" }],
  "filters": { "maxResults": 30, "qualities": ["1080p", "2160p"], "requireCached": true },
  "playback": { "downloads": false, "proxy": "auto" },
  "subtitles": true
}
```

## Compatibility

The document schema `v: 1` is a public contract: existing addon URLs are installed in users'
Stremio clients and cannot be updated by the server. Changes must stay backward compatible (add
optional fields; never rename, repurpose or tighten existing ones). A breaking change needs a new
schema version, an ADR and a migration path.
