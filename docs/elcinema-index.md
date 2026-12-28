# Local elCinema catalogue (optional)

Quantum can read a small local catalogue of elCinema titles to answer Arabic/Latin title aliases
instantly, without waiting for the live elCinema search pages. The catalogue is built by the
separate **`elcinema-index`** tool (its own project, no dependencies) and is entirely optional:
without `ELCINEMA_INDEX_FILE` or the file, the live elCinema bridge behaves exactly as before.

Code: [`src/meta/elcinema-index.ts`](../src/meta/elcinema-index.ts) (reader and lookup),
[`src/meta/elcinema.ts`](../src/meta/elcinema.ts) (bridge that checks it first).

## What is stored

Only names and identifying metadata for Arabic-language films and series:

```json
{
  "v": 1,
  "updatedAt": 1760000000000,
  "works": [
    {
      "id": "2019662",
      "type": "movie",
      "year": 2014,
      "ar": "الفيل الأزرق",
      "en": "El Feel El Azraq",
      "platforms": ["Shahid", "Netflix"],
      "arabicAudio": true
    }
  ]
}
```

- `id` — elCinema work id (`/work/<id>/`).
- `type` — `movie` or `series`.
- `year` — release year, when shown in the listing.
- `ar` / `en` — Arabic and English/Latin title from the two index listings.
- `platforms` — optional streaming-platform tags (`Shahid`, `Netflix`, `Prime Video`, `STARZPLAY`,
  `TOD`, ...), bounded and sanitized when loaded.
- `arabicAudio` — optional `true` when an Arabic audio track was observed on one of the merged
  platforms (absence means unknown, not proof there is no Arabic dub).

No descriptions, ratings, posters or images are stored. The current phase covers Arabic-language
works (`/index/work/language/ar`); the Arabic and English listing pages are merged by work id.

## Merging external Arabic catalogues (optional)

Two open metadata projects can fill **missing** names and platform tags on works that already
exist in the local index:

- [Shahid-artwork-index](https://github.com/hfip/Shahid-artwork-index) `data/catalog.json`
  (Shahid movies/series with Arabic and English titles).
- [Watcher-Data](https://github.com/redwolf966/Watcher-Data) `platforms/<platform>/index.json`
  for Netflix, Prime Video, Shahid, STARZPLAY and TOD.

```bash
npm run merge:elcinema -- --file=/data/elcinema-index.json --backup
npm run merge:elcinema -- --shahid=./catalog.json --watcher=./Watcher-Data --dry-run
```

Both sources default to their upstream `main` URLs; pass local paths or URLs with `--shahid` and
`--watcher`, or skip one with `--no-shahid` / `--no-watcher`.

Rules:

- Only existing works are enriched — no works are added, so the index stays bounded.
- Matching is by normalized Arabic/Latin title, media type and year (exact, or ±1 when unique).
  Ambiguous matches are skipped rather than guessed.
- Only missing Arabic/Latin names are filled; existing names are never overwritten.
- Platform tags are unioned, deduplicated and limited to the canonical names above.
- `arabicAudio` is set from the Watcher-Data `full` feeds when an Arabic audio track is observed
  at work, season or episode level. Those releases are larger (~39 MB compressed for five
  platforms), so `--no-audio` skips them for a quick alias-only run.
- The file is written atomically; `--dry-run` prints statistics without writing and `--backup`
  saves a `.bak` copy first.

Source metadata remains subject to each project's terms; revisit the sources only as an offline
enrichment step and keep the stored fields limited to names, identifiers and platform tags.

## Building the file

Run the standalone `elcinema-index` tool on any machine (Node.js >= 20.6):

```bash
npm run index -- --output=/data/elcinema-index.json
```

It reads elCinema's `/index/work/language/ar` listing in Arabic and English sequentially,
respecting `robots.txt` with a 1-second delay by default, and writes the file atomically. Later
runs only read the newest pages until they reach stored works; `--full` crawls every page, and
`--merge=other.json` merges index files (for example from another machine) before saving. See the
tool's README for all options.

## Using it in Quantum

Set `ELCINEMA_INDEX_FILE` to the file path (default `.quantum-elcinema-index.json`; Compose uses
`/data/elcinema-index.json` so it survives restarts). A running server rechecks the file at most
every 30 seconds and picks up a new file without restarting.

Lookup order for an Arabic or Latin title:

1. Local catalogue — exact match (Arabic normalized or Latin folded, plus a plain-Latin fallback),
   preferring the nearest year and, when known, the requested media type. Returns the other
   spelling(s) immediately with no network request.
2. Live elCinema bridge — existing search/work-page lookup and in-memory cache, as a fallback for
   titles missing from the file or when the file is absent.

The local index is read-only in Quantum; crawling and merging live only in the standalone tool.
