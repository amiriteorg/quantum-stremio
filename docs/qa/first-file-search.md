# First file search after restart, 2027-01-01

Issues #31 and #32. Run `npm run benchmark -- --stremio --first-page --entries=267000`
with the same benchmark script on 734060d and the candidate. For the production runtime,
use `npm run build` then `node dist/scripts/benchmark.js --stremio --first-page --entries=267000`
in a fresh process for each sample. The deterministic fixture has 89,000 mainstream and
178,000 opt-in titles. Each sample waits for the validated snapshot, then uses Fastify
injection for four safe-mode HTML searches. The first request includes rendering and
archive filtering. The timing excludes fixture generation and network I/O.

Local machine contention made comparisons unreliable (one index load took 57 s).
The paired runs below used Node 25.9.0 on Linux x86_64, Ryzen 9 9950X, in the same
network-isolated Docker container with a two-CPU quota and 3 GiB of RAM. Both versions
used the dependencies from the deployed image and the same compiled benchmark. No live
index, user data or account keys were mounted. Five adjacent pairs alternate order.
All responses were HTTP 200 and lengths matched across revisions.

| Stage | Before median / p95 (ms) | After median / p95 (ms) |
| --- | ---: | ---: |
| Load and prepare | 1,861.0 / 2,025.0 | 2,435.0 / 3,750.0 |
| First page | 3,287.2 / 3,806.9 | 221.9 / 339.5 |
| Repeat | 8.9 / 18.9 | 6.6 / 7.8 |
| Safe search with hidden results | 482.3 / 816.5 | 211.0 / 477.4 |
| Typo fallback | 594.0 / 844.4 | 294.4 / 502.7 |
| Peak RSS (KiB) | 744,264.0 / 759,412.0 | 613,936.0 / 643,640.0 |
| Load plus first page | 5,179.1 / 5,759.9 | 2,644.9 / 4,049.2 |

The median paired reduction for the first page was 2,947.7 ms
(approximate 95% bootstrap interval 1,852.8–3,605.0 ms, enumerating all
3,125 resamples of the five pairs). The nearest-rank p95 is the maximum. These small
samples describe this fixture only. They are insufficient to estimate production tails.

Preparing search text and visibility partitions increases snapshot loading time. Startup
begins this work in the background. Readers arriving during a load or replacement wait
for it, so the two-second file budget can still be exceeded during that window.
The combined row measures this trade-off per process. Unrelated requests can run between
preparation batches. The persisted index format and opt-in rules are unchanged.

## Raw runs

Columns are revision, load, Quiet Harbor, immediate repeat, Studio Scene, Harrbor and
peak process RSS (KiB). Durations are milliseconds.

```text
before 1953 3806.9 18.9 816.5 844.4 742004
after 2443 201.9 6.0 205.5 280.0 641928
after 2313 221.9 6.7 209.3 294.4 610352
before 1307 2074.7 5.4 280.9 365.6 758800
before 1271 2167.5 5.8 280.3 344.1 759412
after 2311 219.7 6.2 211.0 291.3 643640
after 2435 339.5 6.6 285.8 379.7 613936
before 2025 3287.2 8.9 552.1 594.0 743372
before 1861 3318.1 9.7 482.3 778.2 744264
after 3750 299.2 7.8 477.4 502.7 608144
```
