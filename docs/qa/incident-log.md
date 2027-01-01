# Incident / regression log

Append entries at the top. Every entry records the observable symptom, measurement, cause, fix
and current status.

## 2027-01-01 — TorBox playback and Usenet submissions (#31)

- At 06:58 UTC, 8945291 reported 93 server errors across 146 play requests.
  All 93 resolution failures were NZBs. TorBox returned 43 HTTP 403 responses and
  48 HTTP 429 responses. These counts are server-wide and cannot identify an account.
- Two open movie samples on cached torrents returned byte ranges from the beginning,
  middle and end. FFmpeg decoded five frames from each. The independent NZB test
  reproduced a premature failure when TorBox reported finished while still processing,
  with the file absent and an empty file list. This does not explain the 403/429 counts.
  The NZB was still extracting at 302 seconds and ready at 340 seconds. Replaying the
  existing job ID in the adapter (no duplicate submission) returned HTTP 206 for three
  ranges of the 276,168,655-byte video and FFmpeg decoded five frames.
- Require ready files, reuse the job per account and source, and keep signed URLs
  scoped to a client. Pause new submissions on a quota response and preserve alternative
  providers. An unfinished job can be retried after the player deadline.
- The General (1926) also matched TV episodes and a 1998 remake. Movie searches with an
  IMDb ID now reject those mismatches before ranking or background submissions.
- Regression command on the fix, using the original baseline
  `./.agents/bin/eng redgreen --base 8945291 --test "npm ci && npx tsx --test --test-name-pattern='TorBox waits|TorBox NZB limits|movie search rejects|Usenet throttling' tests/server.test.ts tests/core.test.ts tests/debrid-failures.test.ts"`.

## 2027-01-01 — missing card artwork and interrupted playback (#31, #32)

- At 05:03 UTC on e9a7291 the first adult page used the same generic image for
  54 of 60 cards. All 60 Tube cards used it. The flat listing lacked thumbnails,
  and the main adult row skipped the file preview path. The file catalogue also
  offered collections and stills as videos. The index retains the original links.
- The proxy's 60-second connection timer stayed attached to the response body.
  HLS segments shared the budget for stream starts, and redirects left relative
  segments pointing at the old directory. None of these require a play-route 5xx.
  No individual customer's failing link was recorded.
- Use matching listing artwork, host thumbnails and a stable window prioritising
  distinct post images. Stop the connect timer on response and limit idle time
  instead. Use the final playlist URL and strip private headers across origins.
- In an isolated container a synthetic 64-second transfer delivered all 64 bytes.
  Every fifth poster from the first 60 cards returned real image data on 12 of 12
  Tube, 11 of 12 Adult and 12 of 12 mixed Files requests. Artwork and availability
  still depend on upstream hosts. No paid downloads were started.
- Regression command on the fix, using the original baseline
  `./.agents/bin/eng redgreen --base e9a7291 --test "npm ci && npx tsx --test --test-name-pattern='media continues|HLS segments|Tube uses|main adult rows' tests/server.test.ts tests/adult.test.ts"`.

## 2027-01-01 — playback failures after selecting a result (#31)

- At 02:40 UTC, revision 8599cee reported 13 server errors in 92 play requests and
  none in 312 stream listings. Resolution logs showed TorBox HTTP 401 responses,
  FileJoker login CAPTCHA, an upstream 404 and unavailable backup providers.
  Request counters and log lines count different events. No customer titles or URLs
  were collected in this note.
- Reproduction with fixtures also found TorBox video ID 0 rejected on three paths,
  an NZB card opening a hashless torrent before its real NZB, duplicate provider
  requests from overlapping player probes, and proxied requests using the player's IP.
  The fixtures establish those bugs independently of the production account failures.
- Accept zero IDs, reuse the authenticated NZB search, respect the cache filter, and
  share pending resolutions only across identical play tokens, modes, origins and IPs.
  A two-minute pause after confirmed credential failure is scoped to the credential.
  A rejected key never enables peer-to-peer playback. Affected links return 403 with
  remediation, while unresolved upstream errors still return 502. Player errors omit
  remote details. The operator must replace a rejected key in the installed addon.
- Regression command on the fix, using the original baseline
  `./.agents/bin/eng redgreen --base 8599cee --test "npm ci && npx tsx --test tests/debrid-failures.test.ts tests/server.test.ts"`.
  Live account playback and other upstream availability depend on current provider access.

## 2026-12-18 — apibay year-token queries stalled cold stream searches (fixed v1.13.10, issue #25)

- **Observed:** first deep smoke after the v1.13.9 deploy failed 2/12: `no public source fails
  every request: failing: apibay` and warm stream budget failure at 18,219 ms. `/health` showed
  apibay 6 requests, 100% errors, avg 18,181 ms.
- **Cause:** apibay.org hangs when the query contains a common year token (`The Matrix 1999`,
  `1999`), while `The Matrix` answers in <0.25 s; the default GET retry doubled the 9 s source
  timeout to 18 s inside stream searches.
- **Fix:** PR #26 / v1.13.10 — search apibay movies by title only (series keep `SxxExx`) and use
  one 6 s attempt with `retries: 0`; regression test covers query and timeout settings.
- **Verification:** live deep smoke 12/12 before and after manual index refresh; apibay 0%
  errors avg 136 ms p95 643 ms; streams check 428–1,475 ms. Status: resolved.

## 2026-12-17 — File search cold-request p95 above 2 s budget (resolved v1.13.5, issue #10)

- **Observed:** live `/status` showed File search median 20 ms, **p95 11.8 s** (61 requests);
  one direct cold `GET /files?q=matrix` took 8.58 s while subsequent requests took 0.17–0.23 s;
  the deep-smoke page-render check took 11.86 s on one run. Budget: file search ≤ 2 s.
- **Likely cause:** cold live-source fan-out / request during the 100k-entry file-index refresh
  competing for CPU; warm index searches are far below budget. Not a confirmed root cause yet.
- **Update (v1.13.2/v1.13.3):** two code fixes landed: (1) mtime-aware file-index state so 100k
  entry objects/doc caches are reused until the index file changes; (2) allocation-free
  within-one-edit typo fallback. Post-deploy smoke page-render check dropped from ~11.9 s to
  530 ms; local live-index cold no-match search 388 ms. One unexplained 11.15 s `/files` request
  still appeared in the first seconds after container start (median 30 ms, 8 requests), so issue
  #10 remains open for a clean deployed observation window.
- **Status:** open regression candidate (issue #10); profile any remaining slow `/files` query.

**Resolution (v1.13.5):** root cause was catastrophic backtracking in the safe-mode
`MAINSTREAM` classifier regex (ambiguous nested quantifiers on long titles), costing 27 s to
classify a local live-index copy and ~11 s per cold `/files` page. Rewrote with disjoint
token/separator classes and bounded repeats (safety classification ~0.12 s), released v1.13.5
(`3dd27f3`) and verified live: deep smoke 12/12, `/health` files p95 522 ms, page render 932 ms.
Issue #10 closed.

## 2026-12-17 — TorBox integration contract gaps (fixed v1.13.1, PR #7)

- **Symptom:** cached TorBox releases could be missed on 429/503; cached-only add retried as a
  duplicate normal add on auth errors; web-download create sent multipart instead of documented
  form-urlencoded; readiness relied on the unreliable `completed` state.
- **Fix:** shared request retry path for cache checks, only fall back on 404/`DOWNLOAD_NOT_CACHED`,
  urlencoded webdl form, lower-case hash keys, presence/finished readiness flags + tests.
- **Evidence:** PR #7 merged `efd7588`; local full verify + CI/agent-verify/Alchemi green.

## 2026-12-17 — FileJoker login / API-key confusion (fixed v1.13.1, PR #8)

- **Symptom:** FileJoker website accounts have no API key; "Check my keys" silently skipped a
  reseller-key-only config; AJAX login did not send `X-Requested-With` and did not recognise
  `data-status="ok"`/captcha responses.
- **Fix:** shared `filejokerLogin` helper with AJAX form/header/cookie/captcha handling; check
  keys explains missing API key and uses the helper; tests added.
- **Evidence:** PR #8 merged `df18b38`; local full verify + CI/agent-verify/Alchemi green.

## 2026-12-17 — GHCR package visibility locked by org policy (fixed)

- **Symptom:** release workflow could not push to the legacy personal namespace; copied org
  package stayed private and GitHub UI showed "Setting is disabled by organization
  administrators".
- **Fix:** published image to `ghcr.io/amiriteorg/quantum-stremio`; enabled org Packages → Package
  creation → Public and set package visibility public; anonymous pull verified. Workflow cleanup
  in `b754899`; release v1.13.1 published publicly.
