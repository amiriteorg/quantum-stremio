# Stremio index benchmark, 2027-01-01

Issues #31 and #32 cover stream and file search latency. Run
`npm run benchmark -- --stremio --entries=100000` with Node 24.22.3 and the locked dependencies.
For the baseline use c919933 with only the two benchmark scripts from this change.
Both runs used tsx on the same Apple M5 Pro, macOS arm64, Darwin 27.2.

The fixture writes 100,000 synthetic entries to a temporary file. Each sample runs a safe stream
lookup, an opt-in stream lookup and an adult-only catalog lookup in that order. Each must return
30 results. After the first pass, the benchmark advances the wall clock 61 seconds before each
recheck, then immediately repeats the queries. Durations use the monotonic clock. No live queries,
customer data, network calls or provider credentials are needed.

The goal is to avoid repeated parsing and classification for an unchanged index. End-to-end
budgets are 12 s cold stream p95, 2 s warm stream and 2 s file search. These timings cover just
the index portion. They cannot establish compliance for the whole service.

| Recheck, 10 samples | Baseline median / p95 (ms) | Updated median / p95 (ms) |
| --- | ---: | ---: |
| Safe stream | 523.85 / 668.29 | 1.16 / 3.39 |
| Opt-in stream | 335.69 / 519.58 | 1.02 / 1.23 |
| Adult-only catalog | 687.51 / 1267.92 | 0.39 / 0.50 |

The p95 is the nearest rank, here the maximum. These are consecutive runs of the baseline
and final candidate. Earlier runs had heavy CPU contention, so both were repeated after the
load eased. The host was shared and the single cold sample is illustrative only.
Peak process RSS was 1,670,128 KiB before and 510,896 KiB after.

The previous readers reloaded JSON every minute and built new filtered arrays on every call.
The shared reader checks the file identity and timestamps after 30 seconds. Local saves invalidate
immediately. A replacement discards derived views and the ranked-result cache. Mode and playable
host filters apply before slicing. Concurrent readers share one load. Tests also cover external
replacement, deletion, disabled sources and isolation of mutable results.

## Raw samples in milliseconds

Each row lists safe, opt-in and catalog rechecks, then the three immediate repeats.

```text
baseline cold 734.651 974.596 879.2
668.293 519.577 692.519 23.222 73.503 118.283
527.949 332.101 682.505 284.615 67.741 114.449
581.960 309.388 592.361 20.524 55.406 93.906
461.734 281.981 578.570 19.780 58.808 104.574
481.314 339.866 1267.923 23.801 66.755 111.530
519.760 315.128 614.337 22.589 60.538 110.316
468.540 339.283 603.886 21.557 58.191 99.185
460.920 309.938 1183.230 29.409 65.194 122.836
560.278 372.176 712.680 23.421 60.489 108.772
597.994 393.164 744.316 26.539 79.225 132.878

updated cold 669.73 344.748 27.471
3.391 1.227 0.434 1.011 0.972 0.370
1.156 1.015 0.381 1.023 0.969 0.365
1.143 1.016 0.392 0.937 0.914 0.378
1.131 1.163 0.397 0.976 1.362 0.433
0.974 0.845 0.335 0.842 0.825 0.369
1.071 0.839 0.336 0.819 0.833 0.338
2.543 0.871 0.406 0.878 0.856 0.323
1.320 1.031 0.338 0.863 0.900 0.595
1.168 1.156 0.499 0.960 1.323 0.365
1.318 0.968 0.373 0.904 0.877 0.344
```
