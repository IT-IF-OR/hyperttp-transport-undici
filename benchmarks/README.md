# Loopback benchmark

Build first, then run each runtime separately (not concurrently):

```sh
bun run build
node benchmarks/loopback.mjs
bun benchmarks/loopback.mjs
```

Optional settings: `BENCH_ITERATIONS=5000`, `BENCH_ROUNDS=5`.

The benchmark compares bare `undici`, the explicit npm entry `undici/index.js`,
and the built `UndiciTransport`. It uses sequential HTTP/1.1 requests to a local
server with buffered 256-byte responses. Each case is warmed up with 1,000
requests; round order rotates. Connection setup is excluded. Server work,
response reading, and latency measurement are included. Response status is
checked when probing each Pool; payloads are validated outside timed regions.

Output contains median throughput, median round p50/p95 latency in microseconds,
and individual round throughput. These are local combined client/server results,
not remote-service capacity or production latency. No allocation measurement is
performed by this harness. Cases have different wrapper/body conversion costs;
small differences should not be interpreted as a transport speedup.

Under Bun 1.4.5, bare `undici` resolves to an incomplete compatibility module:
`Pool.request()` returns no Promise. The harness reports this case as unsupported,
not as zero throughput or an infinite speedup. The explicit npm entry remains a
measurable case.


## Response trailer regression benchmark

From this package, with dependencies installed in both sibling packages:

```sh
node benchmarks/trailers-regression.mjs undici
bun benchmarks/trailers-regression.mjs undici
bun benchmarks/trailers-regression.mjs bun
```

Run sequentially. This harness bundles the current source into temporary modules
inside the target package and removes them on exit. It does not modify source or
`dist`. A synthetic baseline removes **only** response trailer plumbing; it is
not a comparison against HEAD or an older published version. Exact-match guards
reject stale baseline patches instead of silently comparing identical code.
The Bun target requires the sibling `hyperttp-transport-bun` checkout.

Defaults: `BENCH_ITERATIONS=2000`, `BENCH_ROUNDS=5`, `BENCH_WARMUP=500`.
For a longer repeat:

```sh
BENCH_ITERATIONS=3000 BENCH_ROUNDS=7 BENCH_WARMUP=1500 bun benchmarks/trailers-regression.mjs bun
```

For an isolated Undici/Bun buffered HTTP/1.1 follow-up:

```sh
BENCH_FILTER='http1 / buffered' BENCH_ITERATIONS=5000 BENCH_ROUNDS=12 BENCH_WARMUP=5000 bun benchmarks/trailers-regression.mjs undici
```

`BENCH_FILTER` selects scenario names by substring and rejects zero matches.
`BENCH_FIRST=current` reverses compilation, construction, warmup, and initial
measurement order; rounds still alternate variant order. `BENCH_CONTROL=1`
builds both variants from identical current source (an A/A noise control), while
retaining separate module instances and connections. Use separate sequential
processes to repeat runs with both starting orders. Output also includes paired
per-round throughput deltas. For even round counts, medians average the two
central values.

Both variants use sequential HTTP/1.1 and cleartext HTTP/2 (h2c), reused
connections, and 256-byte responses. HTTP/2 cases run with and without actual
trailers. Undici uses an external npm `Client`, including `h2Options.useH2c` for
HTTP/2, and covers buffered/streaming `execute`, a fresh non-aborted signal,
`rawRequest`, and `fastRequest`. Bun covers streaming `execute` with and without
a fresh signal. The loopback server runs in the measured process/runtime.
Caching, transport timeouts, construction, bundling, and initial connection
setup are excluded; body consumption and latency instrumentation are included.
Case order rotates and baseline/current order alternates between rounds.

Status, payload, final trailer values, and request counts are asserted outside
timed regions. Output includes per-round throughput and median throughput and
p50/p95 latency. No allocation or GC profiling, TLS/ALPN, concurrent saturation,
cancellation, or end-to-end gRPC interoperability is measured. The two variants
share a process, so GC/JIT and server costs can affect both; small deltas are not
proof of a regression or speedup. See `trailers-results.md` for the recorded run.
