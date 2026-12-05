# Response trailer regression measurements

Recorded 2026-12-05 on Linux. See README.md for reproduction and limitations.
Synthetic baseline removes only trailer plumbing from current source; this is
not an older release. Sequential loopback, 256-byte bodies, server and full body
reading included. No allocation profiling. No production source was changed.

Primary run: 1,500 warmup requests per variant/case, 7 rounds of 3,000 requests.
First run: 500 warmup requests, 5 rounds of 2,000 requests.
Runs executed sequentially. Throughput deltas compare medians, not paired
confidence intervals; they do not establish statistical significance.

## BunTransport / Bun 1.4.5

| Scenario | Baseline ops/s | Current ops/s | Delta | First-run delta | Baseline p50 µs | Current p50 µs | Baseline p95 µs | Current p95 µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| http1 / stream / no trailers | 16607 | 16560 | -0.28% | -6.72% | 53.11 | 53.49 | 102.15 | 104.02 |
| http1 / signal / no trailers | 16158 | 16363 | 1.27% | -0.18% | 54.36 | 54.21 | 107.77 | 106.12 |
| h2c / stream / no trailers | 12462 | 12577 | 0.92% | -4.73% | 75.63 | 76.11 | 96.81 | 89.58 |
| h2c / signal / no trailers | 11651 | 11667 | 0.13% | 0.6% | 82.02 | 81.85 | 96.54 | 96.36 |
| h2c / stream / trailers | 11890 | 11805 | -0.72% | -2.03% | 80.5 | 81.14 | 95.12 | 95.28 |
| h2c / signal / trailers | 11340 | 11138 | -1.78% | -4.96% | 84.51 | 85.94 | 98.76 | 100 |

## UndiciTransport / Bun 1.4.5

| Scenario | Baseline ops/s | Current ops/s | Delta | First-run delta | Baseline p50 µs | Current p50 µs | Baseline p95 µs | Current p95 µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| http1 / buffered / no trailers | 16130 | 15549 | -3.6% | -2.57% | 59.18 | 60.66 | 71.26 | 70.85 |
| http1 / stream / no trailers | 13725 | 13824 | 0.72% | -5.43% | 69.6 | 69.18 | 82.39 | 80.02 |
| http1 / signal / no trailers | 12503 | 12401 | -0.82% | -4.84% | 76.62 | 76.53 | 90.37 | 90.59 |
| http1 / raw / no trailers | 13096 | 13041 | -0.42% | -1.14% | 71.17 | 72.46 | 87.71 | 91.34 |
| http1 / fast / no trailers | 15490 | 15340 | -0.96% | -1.96% | 60.97 | 60.85 | 73.4 | 75.98 |
| h2c / buffered / no trailers | 13540 | 13299 | -1.78% | -0.09% | 71.2 | 70.72 | 80.72 | 81.99 |
| h2c / stream / no trailers | 11939 | 12091 | 1.28% | 1.21% | 80.6 | 80.01 | 92.93 | 90.25 |
| h2c / signal / no trailers | 11367 | 11100 | -2.35% | 0.5% | 84.41 | 85.66 | 96.78 | 100.96 |
| h2c / raw / no trailers | 12220 | 12042 | -1.46% | -0.92% | 79.07 | 79.91 | 92.39 | 92.94 |
| h2c / fast / no trailers | 13573 | 13718 | 1.07% | -1.99% | 70.71 | 70.62 | 81.3 | 78.65 |
| h2c / buffered / trailers | 12720 | 12315 | -3.19% | 0.39% | 76.15 | 76.3 | 88.56 | 98.14 |
| h2c / stream / trailers | 11245 | 11349 | 0.92% | 0.65% | 85.71 | 85.16 | 97.24 | 97.05 |
| h2c / signal / trailers | 10625 | 10670 | 0.42% | -0.62% | 90.99 | 90.97 | 102.09 | 101.52 |
| h2c / raw / trailers | 11391 | 11401 | 0.09% | -1.05% | 84.95 | 84.86 | 97.25 | 97.29 |
| h2c / fast / trailers | 12812 | 12772 | -0.31% | -0.36% | 75.32 | 75.95 | 83.25 | 86.84 |

## UndiciTransport / Node 26.13.1

| Scenario | Baseline ops/s | Current ops/s | Delta | First-run delta | Baseline p50 µs | Current p50 µs | Baseline p95 µs | Current p95 µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| http1 / buffered / no trailers | 13909 | 14145 | 1.7% | 5.31% | 65.98 | 66.56 | 78.29 | 73.43 |
| http1 / stream / no trailers | 11644 | 11720 | 0.65% | 2.67% | 82.43 | 81.16 | 94.52 | 90.54 |
| http1 / signal / no trailers | 10928 | 11242 | 2.87% | -1.18% | 86.7 | 86.69 | 96.89 | 95.34 |
| http1 / raw / no trailers | 11928 | 11959 | 0.25% | -1.15% | 80.82 | 80.7 | 91.92 | 88.42 |
| http1 / fast / no trailers | 14707 | 14646 | -0.41% | 1.05% | 65.83 | 66.5 | 72.55 | 73.52 |
| h2c / buffered / no trailers | 8588 | 8644 | 0.66% | 0.48% | 112.11 | 111.17 | 120.58 | 119.13 |
| h2c / stream / no trailers | 7393 | 7614 | 2.98% | 1.42% | 128.38 | 126.81 | 137.84 | 140.01 |
| h2c / signal / no trailers | 7244 | 7103 | -1.95% | 1.31% | 131.17 | 133.91 | 145.71 | 145.19 |
| h2c / raw / no trailers | 7437 | 7475 | 0.51% | -0.7% | 129.79 | 127.83 | 139.52 | 137.61 |
| h2c / fast / no trailers | 8643 | 8729 | 0.99% | -1.86% | 108.99 | 111.26 | 118.31 | 120.2 |
| h2c / buffered / trailers | 6630 | 6561 | -1.05% | -0.11% | 146.31 | 144.83 | 155.59 | 157.68 |
| h2c / stream / trailers | 5747 | 5683 | -1.11% | -1.85% | 168.56 | 169.44 | 179.2 | 187.47 |
| h2c / signal / trailers | 5475 | 5363 | -2.04% | 2.8% | 176.28 | 176.47 | 193.62 | 198.63 |
| h2c / raw / trailers | 5810 | 5749 | -1.05% | -2.46% | 165.14 | 168.78 | 175.31 | 183.04 |
| h2c / fast / trailers | 6559 | 6720 | 2.45% | -2.25% | 144.53 | 143.75 | 157.8 | 152.97 |

## Interpretation

- Bun initial 5–7% slowdowns did not reproduce at that magnitude. Primary deltas
  span -1.78% to +1.27%; HTTP/2 with actual trailers remains slightly slower.
- Undici on Node primary deltas span -2.04% to +2.98%, without a broad slowdown.
- Undici on Bun buffered HTTP/1.1 is slower in both mixed-scenario runs (-2.57%,
  then -3.60%). The isolated follow-up below did not reproduce a consistent
  slowdown, so these measurements do not justify a production change.
- No claim is made about allocated bytes, TLS/ALPN, saturation, cancellation,
  large responses, or network gRPC interoperability.

## Isolated Undici/Bun HTTP/1.1 buffered follow-up

Bun 1.4.5, Linux, 256-byte responses. Six separate sequential processes; each
warms up both variants for 5,000 requests, then measures 12 rounds of 5,000
requests per variant. A/B compares current source with trailer plumbing removed;
A/A compares two independently bundled copies of identical current source.
Compilation, construction, and warmup follow the selected starting order;
measurement order alternates every round. Even-length medians average both
central values. Total: 780,024 requests, including validation and warmup.

| Run | First variant | Baseline ops/s | Current ops/s | Delta | Baseline p50 µs | Current p50 µs | Baseline p95 µs | Current p95 µs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A/B 1 | baseline | 17026 | 16969 | -0.33% | 54.38 | 54.60 | 66.26 | 67.48 |
| A/B 2 | current | 16718 | 17047 | +1.97% | 55.69 | 55.63 | 73.53 | 68.13 |
| A/A 1 | baseline | 17325 | 17323 | -0.01% | 54.31 | 54.16 | 66.84 | 68.36 |
| A/A 2 | current | 17232 | 16994 | -1.38% | 54.40 | 54.01 | 67.70 | 78.10 |
| A/B 3 | current | 16891 | 17371 | +2.84% | 55.09 | 54.56 | 67.30 | 68.51 |
| A/B 4 | baseline | 17004 | 17023 | +0.11% | 54.95 | 54.43 | 69.02 | 64.84 |

The prior 3–4% slowdown did not reproduce in the isolated scenario. Differences
also occur with identical code, so small throughput deltas cannot establish a
trailer-related regression or improvement. Absolute rates are not comparable
to the mixed-scenario run as if only trailer handling had changed: JIT, server,
GC, and case interference are part of these in-process loopback measurements.
No production source was changed; allocations and GC were not profiled.
