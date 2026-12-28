# Speed log

All live measurements are against `https://qntm.sh` unless noted. Append new entries at the top.

## 2026-12-28 — nightly budget patrol

Patrol time: `2026-12-28T04:52Z`. Live version: **1.13.11** (`uptimeSeconds 13,314` at health
fetch — ~3 h 42 m; 0 server errors on all routes).

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.11 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (120 ms)
ok    manifest is a valid Stremio manifest (21 ms)
ok    configure page renders with its scripts under a strict CSP (165 ms)
ok    file search, status, privacy and OpenSearch pages render (2591 ms)
ok    API endpoints answer and reject bad input (270 ms)
ok    rate limit headers are present (20 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (381 ms)
ok    streams for The Matrix (public sources) (1555 ms)
ok    no public source fails every request (639 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (1011 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (130 ms)
ok    a file preview loads (154 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (all 0 server errors):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| Stremio details | 2,061 | 13 ms | 60 ms | — | ok |
| Play links | 1,830 | 0 ms | 1 ms | — | ok |
| Stremio catalogs | 1,162 | 80 ms | 5,231 ms | — | ok (no AGENTS budget) |
| Posters & images | 886 | 1 ms | 126 ms | — | ok |
| Subtitles | 382 | 0 ms | 57 ms | — | ok |
| Stremio streams | 308 | 746 ms | 4,157 ms | cold p95 ≤ 12 s | PASS (34.6% — issue #31) |
| Manifests | 218 | 1 ms | 2 ms | — | ok |
| File search | 200 | 50 ms | **180 ms** | ≤ 2 s | PASS (9.0% — issue #32 closed) |
| Pages | 132 | 1 ms | 2 ms | — | ok |
| API | 5 | 1 ms | 2 ms | — | ok |
| File previews | 3 | 20 ms | 26 ms | — | ok |

Source health (overall / recent error rate, avg, p95):

| Source | Requests | Errors (overall / recent) | Avg | p95 | State |
| --- | ---: | ---: | ---: | ---: | --- |
| apibay | 383 | **20.1% / 0%** | 538 ms | 2,159 ms | ok (recent 20 clean; last error 04:06:32Z) |
| archive | 170 | 0% / 0% | 1,894 ms | 7,330 ms | ok |
| eztv | 205 | 0% / 0% | 181 ms | 2,185 ms | ok |
| index | 381 | 0% / 0% | 91 ms | 2,179 ms | ok |
| knaben | 383 | 0% / 0% | 532 ms | 2,303 ms | ok |
| nyaa | 205 | 0% / 0% | 333 ms | 586 ms | ok |
| torrentscsv | 383 | **5.2% / 10%** | 50 ms | 143 ms | degraded (last error 04:40:32Z) |
| yts | 170 | 0% / 0% | 466 ms | 2,383 ms | ok |

No source fails every request (`no public source fails every request` passed). apibay's 20.1%
overall error rate is offset by a clean recent window (20 requests, 0%); torrentscsv is noted
for follow-up but is not a budget breach.

Index: **242,146 links** (**66,918 safe**), last refresh at `2026-12-28T03:27:12Z` — **382 new
links from 25 sources**, **1 failed** (Search-engine discovery), duration **131,876 ms (2.2 min)**
vs ≤ 10 min budget — PASS; 2 h cadence (`updatedAt 2026-12-28T03:25:02Z`). Host counts include
FileJoker 65,566, K2S 57,676, Rapidgator 37,157 and Nitroflare 26,391.

Measured budgets:

- Configure page + assets: **182,041 / 200,000 bytes (91.0%)** PASS — within 20% of budget;
  issue #18 updated (17,959 bytes headroom).
- PWA `/app`: page weight **229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**;
  player start proxy **979 / 2,500 ms** — all PASS; page weight within 20% → issue #18 updated.
- Warm stream / file search / Configure smoke check: **1,011 ms** PASS. Separate patrol timings:
  warm stream **650 ms** (≤ 2 s), warm file search **429 ms** (≤ 2 s), Configure render **22 ms**.
- File search `/health` p95 **180 ms** vs ≤ 2 s PASS (9.0%; 200 requests, 0 server errors) —
  previous **URGENT** regression issue #32 closed as resolved.
- Stremio streams p95 **4,157 ms** vs ≤ 12 s cold budget — PASS (34.6%, 7,843 ms headroom;
  issue #31 commented, not within 20%).
- Index refresh duration **131,876 ms** (2.2 min) vs ≤ 10 min — PASS. Last refresh reported
  1 failing source (Search-engine discovery); no source fails every request.

Verdict: **all budgets pass, 12/12 deep smoke checks, no budget breached (not urgent).**
Configure/PWA page-weight headroom remains tracked in issue #18; streams p95 is 34.6% of budget
(issue #31); file-search headroom issue #32 is closed. No unverified budget: index refresh
duration was reported by `/api/files/status`.

## 2026-12-21 — nightly budget patrol

Patrol time: `2026-12-21T05:00Z`. Live version: **1.13.11** (`uptimeSeconds 341` at health fetch —
~5 m 41 s since process start ~04:54Z; 0 server errors on all routes except play links 3 / 4 =
75%). **URGENT: one budget breached — File search `/health` p95 2,243 ms vs ≤ 2 s (112.1%,
issue #32).**

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.11 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (875 ms)
ok    manifest is a valid Stremio manifest (131 ms)
ok    configure page renders with its scripts under a strict CSP (172 ms)
ok    file search, status, privacy and OpenSearch pages render (394 ms)
ok    API endpoints answer and reject bad input (187 ms)
ok    rate limit headers are present (22 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (326 ms)
ok    streams for The Matrix (public sources) (581 ms)
ok    no public source fails every request (596 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (886 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (136 ms)
ok    a file preview loads (127 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (0 server errors except play links noted):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| Stremio catalogs | 55 | 69 ms | 9,438 ms | — | ok (no AGENTS budget) |
| Posters & images | 21 | 42 ms | 92 ms | — | ok |
| Pages | 20 | 1 ms | 2,101 ms | — | ok |
| Stremio streams | 16 | 677 ms | 4,359 ms | cold p95 ≤ 12 s | PASS (36.3%) |
| Subtitles | 14 | 1 ms | 31 ms | — | ok |
| Meta | 10 | 40 ms | 222 ms | — | ok |
| Manifests | 8 | 1 ms | 2 ms | — | ok |
| API | 8 | 2 ms | 103 ms | — | ok |
| File search | 5 | 194 ms | **2,243 ms** | ≤ 2 s | **FAIL / URGENT (112.1% — issue #32)** |
| Play links | 4 | 568 ms | 1,185 ms | — | 3 server errors (75%) |
| File previews | 2 | 48 ms | 48 ms | — | ok |

File-search follow-up `/health` sample at `uptimeSeconds 382`: **13 requests, median 112 ms,
p95 still 2,243 ms**, 0 server errors. `/status` matches (File search 5 requests, median 194 ms,
p95 2.2 s). Deep smoke warm file-search timing passed (218 ms separately measured), so the tail
is the breach; see urgent issue #32 (regression of closed #10).

Source health (overall / recent error rate, avg, p95):

| Source | Requests | Errors (overall / recent) | Avg | p95 | State |
| --- | ---: | ---: | ---: | ---: | --- |
| apibay | 22 | 0% / 0% | 615 ms | 1,925 ms | ok |
| archive | 9 | 0% / 0% | 1,357 ms | 3,131 ms | ok |
| eztv | 9 | 0% / 0% | 230 ms | 346 ms | ok |
| index | 22 | 0% / 0% | 1,258 ms | 2,963 ms | ok |
| knaben | 22 | 0% / 0% | 620 ms | 677 ms | ok |
| nyaa | 9 | 0% / 0% | 54 ms | 80 ms | ok |
| torrentscsv | 22 | **13.6% / 15%** | 422 ms | 132 ms | degraded (last error 05:00:05Z) |
| yts | 10 | 0% / 0% | 486 ms | 2,867 ms | ok |

No source fails every request (`no public source fails every request` passed). Torrents-CSV
degraded error rate is noted for follow-up but is not a budget breach.

Index: **179,792 links** (**45,404 safe**); `updatedAt 1797828585782` (~04:49:45Z, ~10 min
before patrol); 2 h cadence. Index refresh duration is **unverified this patrol**: process uptime
is ~5 m 41 s, `/api/files/status` has no in-memory `lastRefresh` report after the restart, and
`/status` only shows the persisted index refreshed 10m ago.

Measured budgets:

- Configure page + assets: **182,042 / 200,000 bytes (91.0%)** PASS — within 20% of budget;
  issue #18 updated (17,958 bytes headroom).
- PWA `/app`: page weight **229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**;
  player start proxy **979 / 2,500 ms** — all PASS; page weight within 20% → issue #18 updated.
- Warm stream / file search / Configure smoke check: **886 ms** PASS. Separate patrol timings:
  warm stream **611 ms** (≤ 2 s), warm file search **218 ms** (≤ 2 s), Configure render **19 ms**.
- File search `/health` p95 **2,243 ms** vs ≤ 2 s — **BREACH (112.1%, 243 ms over) — URGENT;
  regression issue #32 opened** (13-request follow-up p95 still 2,243 ms).
- Stremio streams p95 **4,359 ms** vs ≤ 12 s cold budget — PASS (36.3%, 7,641 ms headroom;
  issue #31 commented, no longer within 20%).
- Index refresh duration: **unverified** (≤ 10 min budget; see above). Last refresh reported
  0 failing sources is also unavailable from the reset in-memory report.

Verdict: **URGENT — file-search p95 budget breached (2,243 ms > 2,000 ms, issue #32);
12/12 deep smoke checks pass; all other measured budgets pass.** Configure/PWA page-weight
headroom tracked in issue #18; streams p95 now 36.3% of budget (issue #31 updated); index
refresh duration unverified after restart.

## 2026-12-20 — nightly budget patrol

Patrol time: `2026-12-20T05:30Z`. Live version: **1.13.11** (`uptimeSeconds 89617` at health
fetch — ~24 h 54 m uptime since the v1.13.11 deploy at `2026-12-19T04:36Z`; 0 server errors on
all routes except play links 4 / 22,015 = 0.02%).

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.11 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (150 ms)
ok    manifest is a valid Stremio manifest (21 ms)
ok    configure page renders with its scripts under a strict CSP (182 ms)
ok    file search, status, privacy and OpenSearch pages render (1530 ms)
ok    API endpoints answer and reject bad input (225 ms)
ok    rate limit headers are present (21 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (340 ms)
ok    streams for The Matrix (public sources) (1641 ms)
ok    no public source fails every request (646 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (709 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (131 ms)
ok    a file preview loads (141 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (0 server errors except play links noted):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| File search | 12,228 | 29 ms | 89 ms | ≤ 2 s | PASS |
| Play links | 22,015 | 1 ms | 1 ms | — | ok (4 server errors, 0.02%) |
| Stremio streams | 113 | 1,621 ms | 10,961 ms | cold p95 ≤ 12 s | PASS (91.3% — issue #31) |
| Stremio catalogs | 326 | 40 ms | 406 ms | — | ok |
| Posters & images | 1,029 | 1 ms | 94 ms | — | ok |
| File previews | 942 | 25 ms | 51 ms | — | ok |
| Pages | 214 | 1 ms | 3 ms | — | ok |
| API | 32 | 3 ms | 3,045 ms | — | ok (small sample) |
| Meta | 17 | 24 ms | 161 ms | — | ok |
| Manifests | 111 | 1 ms | 6 ms | — | ok |
| Subtitles | 45 | 20 ms | 516 ms | — | ok |

Source health: apibay 1.2% error rate; torrentscsv 1.9%; all other public sources 0%; archive
p95 **11,491 ms**. No source fails every request (`no public source fails every request` passed).

Index: **165,564 links** (41,519 safe); last refresh added **2,574 new links from 25 sources**
with **0 failing sources**, duration **141,274 ms (2.4 min)** vs ≤ 10 min budget — PASS;
refresh every 2 h.

Measured budgets:

- Configure page + assets: **182,042 / 200,000 bytes (91.0%)** PASS — within 20% of budget;
  issue #18 updated.
- PWA `/app`: page weight **229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**;
  player start proxy **979 / 2,500 ms** — all PASS; page weight within 20% → issue #18 updated.
- Warm stream / file search / Configure smoke check: **709 ms** PASS.
- File-search page render check: **1,530 ms**; `/health` files p95 **89 ms** (≤ 2 s) PASS.
- Stremio streams p95 **10,961 ms** (≤ 12 s) PASS — **91.3% of budget (1,039 ms headroom)**,
  within 20% → issue #31 opened.
- Index refresh duration **141,274 ms** (≤ 10 min) PASS.
- Source latency noted: archive p95 **11,491 ms**; play links 4 server errors / 22,015
  (0.02%) noted for follow-up but not a budget breach.

Verdict: **all budgets pass, 12/12 deep smoke checks**; asset headroom tracked in issue #18 and
stream p95 headroom in issue #31. No budget breached (not urgent).

## 2026-12-19 — nightly budget patrol

Patrol time: `2026-12-19T05:47Z`. Live version: **1.13.11** (`uptimeSeconds 4213` at health
fetch — container restarted for v1.13.11 at 04:36Z; 0 server errors on all routes).

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.11 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (95 ms)
ok    manifest is a valid Stremio manifest (21 ms)
ok    configure page renders with its scripts under a strict CSP (163 ms)
ok    file search, status, privacy and OpenSearch pages render (476 ms)
ok    API endpoints answer and reject bad input (132 ms)
ok    rate limit headers are present (18 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (299 ms)
ok    streams for The Matrix (public sources) (990 ms)
ok    no public source fails every request (658 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (637 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (131 ms)
ok    a file preview loads (129 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (all 0 server errors; short 1 h 10 m window after v1.13.11 deploy):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| File search | 1,071 | 19 ms | 31 ms | ≤ 2 s | PASS |
| Play links | 596 | 1 ms | 1 ms | — | ok |
| Stremio streams | 3 | 617 ms | 2,042 ms | cold p95 ≤ 12 s | PASS |
| Posters & images | 79 | 1 ms | 132 ms | — | ok |
| File previews | 25 | 38 ms | 704 ms | — | ok |
| Pages | 28 | 1 ms | 4 ms | — | ok |
| API | 13 | 4 ms | 3,988 ms | — | ok (small sample) |
| Manifests | 1 | 4 ms | 4 ms | — | ok |

Source health (overall / recent error rate, avg, p95): apibay 5 req 0%/0% 575 ms / 1,168 ms;
archive 3 req 0%/0% 1,498 ms / 1,976 ms; eztv 1 req 0%/0% 257 ms / 257 ms; index 5 req 0%/0%
2 ms / 6 ms; knaben 5 req 0%/0% 402 ms / 606 ms; nyaa 1 req 0%/0% 81 ms / 81 ms; torrentscsv
5 req **40% / 40%** 242 ms / 567 ms (last error 04:48:24Z); yts 3 req 0%/0% 342 ms / 761 ms.
No source fails every request (smoke check passed); torrentscsv's elevated error rate is noted
for follow-up but is not a budget breach.

Index: **137,178 links** (37,715 safe); `updatedAt 1797653095235` (~04:04:55Z, before the 04:36Z
container restart); `/status` showed refreshed 2 h ago, 2 h cadence. Index refresh duration is
**unverified this patrol**: the in-memory last-refresh report was reset by the v1.13.11 restart
and the next 2 h refresh has not run yet; the prior v1.13.10 run measured 115,159 ms (≤ 10 min
budget).

Measured budgets:

- Configure page + assets: **182,020 / 200,000 bytes (91.0%)** PASS — within 20% of budget;
  issue #18 updated.
- PWA `/app`: page weight **229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**;
  player start proxy **979 / 2,500 ms** — all PASS; page weight within 20% → issue #18 updated.
- Warm stream / file search / Configure smoke check: **637 ms** PASS.
- File-search page render check: **476 ms**; `/health` files p95 **31 ms** (≤ 2 s) PASS.
- Stremio streams p95 **2,042 ms** (≤ 12 s) PASS.

Verdict: **all budgets pass, 12/12 deep smoke checks**; asset headroom tracked in issue #18.
Unverified: index refresh duration after the v1.13.11 restart; torrentscsv 40% error rate noted.

## 2026-12-18 — nightly budget patrol

Patrol time: `2026-12-18T15:06Z`. Live version: **1.13.10** (`uptimeSeconds 45660` at health
fetch, 0 server errors on all routes; `PRIVATE_URLS=block` unchanged; adult metadata off,
providers `[]`).

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.10 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (415 ms)
ok    manifest is a valid Stremio manifest (21 ms)
ok    configure page renders with its scripts under a strict CSP (228 ms)
ok    file search, status, privacy and OpenSearch pages render (939 ms)
ok    API endpoints answer and reject bad input (131 ms)
ok    rate limit headers are present (32 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (540 ms)
ok    streams for The Matrix (public sources) (3515 ms)
ok    no public source fails every request (735 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (1264 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (320 ms)
ok    a file preview loads (296 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (all 0 server errors):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| File search | 7,151 | 20 ms | 27 ms | ≤ 2 s | PASS |
| Play links | 10,257 | 0 ms | 1 ms | — | ok |
| Stremio streams | 21 | 1,580 ms | 2,448 ms | cold p95 ≤ 12 s | PASS |
| Stremio catalogs | 178 | 61 ms | 4,761 ms | — | ok |
| Posters & images | 918 | 0 ms | 148 ms | — | ok |
| File previews | 477 | 29 ms | 71 ms | — | ok |
| Pages | 133 | 0 ms | 3 ms | — | ok |
| API | 20 | 8 ms | 945 ms | — | ok |
| Meta | 13 | 27 ms | 220 ms | — | ok |
| Manifests | 27 | 1 ms | 2 ms | — | ok |
| Subtitles | 4 | 0 ms | 0 ms | — | ok |

Source health (overall / recent error rate, avg, p95): apibay 33 req 0%/0% 1,001 ms / 1,955 ms;
archive 26 req 0%/0% 3,922 ms / 8,100 ms; eztv 7 req 0%/0% 498 ms / 1,132 ms; index 33 req
0%/0% 22 ms / 1,126 ms; knaben 33 req **3% / 5%** 954 ms / 1,845 ms (last error 14:13Z);
nyaa 7 req 0%/0% 320 ms / 1,146 ms; torrentscsv 33 req **12.1% / 20%** 12 ms / 61 ms (last
error 14:56Z); yts 26 req 0%/0% 253 ms / 1,115 ms. No source is at the failing threshold
(`no public source fails every request` passed).

Index: **129,741 links** (35,855 safe) · updated `1797601851783`; last refresh added 867 new
links from 25 sources with **0 failing sources**, duration **115,159 ms (1.9 min)** vs ≤ 10 min
budget — PASS; refresh every 2 h (76m ago at patrol).

Measured budgets:

- Configure page + assets: **181,731 / 200,000 bytes (90.9%)** PASS — within 20% of budget;
  issue #18 updated.
- PWA `/app`: page weight **229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**;
  player start proxy **979 / 2,500 ms** — all PASS; page weight within 20% → issue #18 updated.
- Warm stream / file search / Configure smoke check: **1,264 ms** PASS.
- File-search page render check: **939 ms**; `/health` files p95 **27 ms** (≤ 2 s) PASS.
- Stremio streams p95 **2,448 ms** (≤ 12 s) PASS.

Verdict: **all budgets pass, 12/12 deep smoke checks**. Asset headroom remains tracked in
issue #18 (updated with current numbers).

## 2026-12-17 — v1.13.8 UI/UX release verification

Deployed v1.13.8 (`fd795c5`); live health/manifest version **1.13.8**; public GHCR tags
`1.13.8` / `1.13` / `latest` verified; GitHub release published. Android download matches the
built debug APK (150,518 bytes, versionName 1.1.0).

Deep smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.8 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (80 ms)
ok    manifest is a valid Stremio manifest (19 ms)
ok    configure page renders with its scripts under a strict CSP (158 ms)
ok    file search, status, privacy and OpenSearch pages render (905 ms)
ok    API endpoints answer and reject bad input (111 ms)
ok    rate limit headers are present (20 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (279 ms)
ok    streams for The Matrix (public sources) (552 ms)
ok    no public source fails every request (656 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (632 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (122 ms)
ok    a file preview loads (81 ms)
12/12 checks passed against https://qntm.sh
```

Measured budgets:

- Configure page + assets: **181,710 / 200,000 bytes (90.9%)** PASS (+770 B; issue #18).
- PWA `/app`: page weight **229,296 / 250,000 bytes (91.7%)** PASS (+1,131 B; issue #18);
  TTI proxy **979 / 2,000 ms**; player start proxy **979 / 2,500 ms** — all PASS.
- Initial `/health` sample (uptime ~23 s, 0 server errors): files route p95 **549 ms** (≤ 2 s),
  streams route p95 **2,126 ms** (cold p95 ≤ 12 s), all 8 public sources 0% errors.
- Live mobile checks at 390×844: header links all visible (44 px tall), file host/quality chips
  `nowrap` on one row, PWA poster image z-index 1 over fallback z-index 0, year label single
  (`2026`), placeholder shortened, first poster row title clear of the tab bar.

Verdict: **all measured budgets pass, 12/12 deep smoke checks**. Release QA note:
`releases/v1.13.8.md`.

## 2026-12-18 — v1.13.10 live verification (ingestion/tagging/providers + apibay fix)

Deployed v1.13.9 (`59ef414`) then v1.13.10 (`13785aa`); live health/manifest **1.13.10**;
public GHCR `1.13.10` / `1.13` / `latest` verified; release workflow green.

Deep smoke after v1.13.10 (`npm run smoke -- https://qntm.sh --deep`), exact output (run after
the manual live index refresh):

```
> quantum-stremio@1.13.10 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (103 ms)
ok    manifest is a valid Stremio manifest (21 ms)
ok    configure page renders with its scripts under a strict CSP (160 ms)
ok    file search, status, privacy and OpenSearch pages render (946 ms)
ok    API endpoints answer and reject bad input (111 ms)
ok    rate limit headers are present (18 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (269 ms)
ok    streams for The Matrix (public sources) (428 ms)
ok    no public source fails every request (625 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (580 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (121 ms)
ok    a file preview loads (83 ms)
12/12 checks passed against https://qntm.sh
```

First smoke after v1.13.9 had failed 2/12: apibay timed out every request (18,219 ms warm
stream). Cause/fix in `incident-log.md` (issue #25); after v1.13.10 fix `/health` showed apibay
0% errors avg 136 ms p95 643 ms, streams check 428–1,475 ms, 0 server errors on all routes.

Live index verification: manual container index refresh after deploy indexed **118,460 links
(+994 new) from 44 sources**; PornBB XXX Movies 460, HD Videos 690, Model Videos 275, VR 1,289,
Amateur 672, Movie Mega 1,411, Video Mega 557, Webcam 866, Vintage 794 (sections previously at
0 new links); HDEncode preset absent. `/api/files/status`: 118,460 entries, 63 hosts.

Measured budgets: Configure **181,711 / 200,000 bytes (90.9%)**; PWA `/app`
**229,297 / 250,000 bytes (91.7%)**; TTI proxy **979 / 2,000 ms**; player start proxy
**979 / 2,500 ms** — all PASS (issue #18 headroom tracking).

Verdict: **12/12 deep smoke, budgets pass**; release notes `releases/v1.13.9.md`,
`releases/v1.13.10.md`.

## 2026-12-17 — nightly budget patrol

Patrol time: `2026-12-17T05:06Z`. Live version: **1.13.7** (`uptimeSeconds 2593` at health fetch,
0 server errors; `PRIVATE_URLS=block` unchanged; adult metadata off, providers `[]`).

Smoke (`npm run smoke -- https://qntm.sh --deep`), exact output:

```
> quantum-stremio@1.13.7 smoke
> tsx src/scripts/smoke.ts https://qntm.sh --deep

ok    health is ok and reports routes (81 ms)
ok    manifest is a valid Stremio manifest (19 ms)
ok    configure page renders with its scripts under a strict CSP (154 ms)
ok    file search, status, privacy and OpenSearch pages render (582 ms)
ok    API endpoints answer and reject bad input (95 ms)
ok    rate limit headers are present (19 ms)
ok    companion PWA shell, manifest, service worker and local search API answer (263 ms)
ok    streams for The Matrix (public sources) (777 ms)
ok    no public source fails every request (649 ms)
ok    performance budgets (warm stream ≤ 2 s, file search ≤ 2 s, Configure ≤ 200 KB) (608 ms)
ok    PWA budgets (page weight ≤ 250 KB, TTI proxy ≤ 2 s, player start proxy ≤ 2.5 s) (128 ms)
ok    a file preview loads (96 ms)
12/12 checks passed against https://qntm.sh
```

`/health` route stats (all 0 server errors):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| File search | 455 | 15 ms | 23 ms | ≤ 2 s | PASS |
| Play links | 291 | 0 ms | 1 ms | — | ok |
| Posters & images | 46 | 14 ms | 97 ms | — | ok |
| File previews | 42 | 28 ms | 42 ms | — | ok |
| Pages | 15 | 1 ms | 12 ms | — | ok |
| API | 5 | 1 ms | 35 ms | — | ok |
| Stremio streams | 3 | 588 ms | 1,097 ms | cold p95 ≤ 12 s | PASS |
| Manifests | 1 | 1 ms | 1 ms | — | ok |

Source timings (all 0% errors / ok): apibay 3 req avg 528 ms p95 820 ms; archive 2 req avg
851 ms p95 1,064 ms; eztv 1 req p95 177 ms; index 3 req p95 1 ms; knaben 3 req p95 283 ms;
nyaa 1 req p95 59 ms; torrentscsv 3 req p95 52 ms; yts 2 req p95 215 ms.

Measured budgets:

- Cold/warm stream: smoke stream check 777 ms; `/health` Stremio streams p95 1,097 ms (≤12 s) and
  performance-budget check (warm stream ≤2 s, file search ≤2 s, Configure ≤200 KB) 608 ms PASS.
- File search: p95 23 ms (≤2 s) PASS; page render check 582 ms (was ~11.7 s before v1.13.5).
- Configure page + assets: **180,940 / 200,000 bytes (90.5%)** PASS — within 20% of budget →
  issue #18.
- PWA `/app`: page weight **228,165 / 250,000 bytes (91.3%)**; TTI proxy **973 / 2,000 ms**;
  player start proxy **973 / 2,500 ms** — all PASS; page weight within 20% → issue #18.
- Index refresh: last refresh 2 h ago (every 2 h); live index **100,000 entries** (28,641 safe)
  under the new 1,000,000 cap; `/api/files/status` entries 100,000, updatedAt 1797477355118,
  175 sources; refresh duration not logged in this container window (historical ≈100 s, budget
  ≤10 min). No refresh attempt has run since the v1.13.6 cap raise.

Verdict: **all budgets pass, 12/12 smoke checks**. Follow-up tracking for asset headroom: issue
#18. No breach; no regression issue opened.

## 2026-12-17 — v1.13.5 post-fix verification (issue #10 closed)

- Deployed v1.13.5 (`3dd27f3`), live health/manifest v1.13.5; public GHCR `1.13.5`/`1.13`/`latest`.
- `npm run smoke -- https://qntm.sh --deep`: **12/12 passed**; file-search/status/privacy page
  render check **932 ms** (was ~11.7 s cold on v1.13.4).
- `/health` files route immediately after smoke: 6 requests, median **56 ms**, p95 **522 ms**
  (budget ≤ 2 s; issue #10 closed).
- Local live-index copy safe classification **~27 s -> 0.12 s**; cold no-match search 388 ms.
- Release QA notes: `releases/v1.13.4.md`, `releases/v1.13.5.md`.

## 2026-12-17 — v1.13.3 post-fix re-measure (Q1.1 follow-up, issue #10)

- Deployed v1.13.3 (`c4b8f7c`); live health/manifest version 1.13.3; public GHCR tags verified.
- `npm run smoke -- https://qntm.sh --deep`: **12/12 passed**; file-search/status/privacy page
  render check **530 ms** (was ~11.9 s on cold v1.13.2), performance budget check 783 ms,
  PWA budgets 127 ms.
- Local live-index copy benchmark: load 416 ms; cold `searchFileIndex("matrix")` **388 ms**
  (allocation-free within-one-edit fallback) vs fuzzy arrays previously multi-second live.
- `/status` immediately after start: one 11.15 s `/files` request (median 30 ms, 8 requests);
  query/path unknown, issue #10 stays open for a clean observation window.

## 2026-12-17 — v1.13.1 baseline refresh (Q1.1 / Q1.4 / Q6.2)

Environment: v1.13.1 (`611b6c2`), production image Node 25, deployed `ultra`; local checks on macOS
Node 24.22. Test suite: **233 tests, 0 failures** (`npm test`; CI also runs Node 20/22/24 + Docker).

Gates:

- `./.agents/bin/eng verify --profile full` on `611b6c2`: **PASS** (build/typecheck/lint/test +
  gitleaks/semgrep/osv/actionlint).
- `npm run smoke -- https://qntm.sh --deep` with the new Q6.1 PWA checks: **12/12 checks passed**.

Live `/status` route stats at baseline (0 server errors):

| Route | Requests | Median | p95 | Budget | Verdict |
| --- | ---: | ---: | ---: | --- | --- |
| Play links | 372 | 0 ms | 1 ms | — | ok |
| File search | 61 | 20 ms | 11.8 s | ≤ 2 s | **breach outlier** (one cold request; warm re-measure 171 ms) |
| File previews | 46 | 28 ms | 528 ms | — | ok |
| Stremio streams | 5 | 625 ms | 2.0 s | warm ≤ 2 s; p95 ≤ 12 s | ok |
| Pages | 22 | 1 ms | 1 ms | — | ok |
| Posters & images | 13 | 27 ms | 101 ms | — | ok |
| API | 7 | 1.7 s | 11.7 s | — | cold source fan-out (not a budgeted route) |

Fresh smoke measurements (same run):

- Warm stream (`/stream/movie/tt0133093.json` after warm-up): **384 ms** vs ≤ 2 s budget.
- Cold other-title stream (`/stream/movie/tt0111161.json`): **1,286 ms** (32 streams); `/status`
  Stremio streams p95 **2.0 s** vs ≤ 12 s budget.
- File search (`/files?q=matrix` warm): **171 ms**; `/files?q=inception` **189 ms**; `/files`
  **38 ms**; `/files` cold outlier earlier 8.58 s and `/status` p95 11.8 s are recorded as a
  regression candidate (issue #10, see `incident-log.md`).
- Configure page + assets: **180,940 bytes** vs ≤ 200,000 bytes budget.
- PWA `/app` initial weight (HTML + referenced CSS/JS/icons, lazy `hls.min.js` excluded):
  **228,165 bytes** (HTML 5,332 + critical 164,654 + icons 63,511) vs ≤ 250,000 bytes budget.
- PWA first-interactive proxy: **973 ms** (150 ms RTT + 164,654 critical bytes / 200,000 B/s;
  simulated mid-range 1.6 Mbit/s link, no browser JS execution) vs ≤ 2,000 ms budget.
- PWA player start-to-first-frame proxy: **973 ms** (throttled shell + `/api/app/bootstrap` +
  first index search; deep smoke measured 122 ms wall time on the live origin) vs ≤ 2,500 ms budget.
- Index refresh: scheduled every 2 h; last run reported 100,000 entries, 0 new links, 6 failed
  sources (historical run ≈ 100 s ≈ 1 min 40 s, budget ≤ 10 min).

Index benchmark (Q1.4, `npm run benchmark -- --entries=100000`, 100,000 synthetic entries = 1×
current live index size):

```text
index search cold (Lena Paul)                 698.1 ms (30)
index search warm same query                    0.0 ms (30)
index search warm new query                    44.5 ms (30)
index search language filter                  310.8 ms (0)
filtered pool search cold                      21.6 ms (30)
filtered pool search warm                       0.1 ms (30)
merge existing + 5k incoming                  907.2 ms (48750)
normalize 50k titles                           63.2 ms
parseReleaseName 20k titles                   232.5 ms
```

### Q1.4 index-scale watch (1× / 5× / 20× live 100k index cap)

`npm run benchmark -- --entries=100000|500000|2000000` (benchmark clamp raised to 2M so the
20× run is real rather than silently capped at 300k):

| Benchmark line | 100k (1×) | 500k (5×) | 2M (20×) | Growth check |
| --- | ---: | ---: | ---: | --- |
| index search cold (Lena Paul) | 698.1 ms | 1,507.7 ms | 7,010.8 ms | sub-linear (10.0× time for 20× entries) |
| index search warm new query | 44.5 ms | 80.8 ms | 365.0 ms | 8.2× time for 20× entries |
| index search language filter | 310.8 ms | 720.9 ms | 2,999.8 ms | 9.7× time for 20× entries |
| filtered pool search cold | 21.6 ms | 41.7 ms | 210.7 ms | 9.8× time for 20× entries |
| merge existing + 5k incoming | 907.2 ms | 2,153.9 ms | 8,843.0 ms | 9.7× time for 20× entries |
| normalize 50k titles | 63.2 ms | 39.2 ms | 42.5 ms | flat (fixed 50k sample) |
| parseReleaseName 20k titles | 232.5 ms | 129.6 ms | 134.6 ms | flat (fixed 20k sample) |

No super-linear blow-up in the printed lines at 20× the current index cap; cold search time is
the main budget pressure if the index cap grows 5–20× (7 s at 2M entries), so raising the cap
needs a cold-search optimization (precomputed token index) first.

Notes / unverified:

- PWA TTI and player-start numbers are deterministic HTTP/byte proxies implemented in
  `src/scripts/smoke.ts` (Q6.1); real browser paint timing on a mid-range phone is not measured
  yet (would need a headless browser in CI).
- The file-search p95 outlier occurred on a cold request during/after an index refresh; warm
  requests are well under budget. Tracked as a regression candidate rather than ignored.
