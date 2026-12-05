# @hyperttp/transport-undici

> English | [Русский](https://github.com/IT-IF-OR/hyperttp-transport-undici/tree/main/lang/ru)

High-performance Node.js transport for `@hyperttp/core`, built on Undici's low-level Dispatcher API.

## Capabilities

`supports(capability, role?)` checks one capability and defaults to `"client"`.
Undici reports HTTP/1.1 and configurable HTTP/2 for the client role only; it has no
listener and therefore reports no server role. HTTP/3 is not claimed. REST remains its
application protocol.

## Features

- Direct integration with the Undici Dispatcher API.
- Connection pooling with configurable concurrency, pipelining, and keep-alive timeout.
- Support for an externally managed Undici `Dispatcher`.
- Request cancellation through `AbortSignal`.
- Optional response and cookie caches.
- Optional TLS fingerprint, HTTP/2, and request-fragmentation settings.
- REST transport contract for `@hyperttp/core@2` and `@hyperttp/types@^0.5.8`.

## Response trailers

`execute()`, `rawRequest()`, and `fastRequest()` expose `trailers` separately from
response headers for HTTP/1.1 and HTTP/2. Buffered `execute()` responses have complete
trailers when the promise resolves. Streaming responses and `fastRequest()` expose
Undici's live trailer record: read it after successfully consuming the entire body
(or awaiting `arrayBuffer()` for `fastRequest()`). Do not copy the record before the
body finishes if you need the final values. Responses without trailers have an empty
record; cancellation or read errors may leave it incomplete.

HTTP/2 trailer tests use an external Undici Client configured for h2c. Trailer support
alone does not establish gRPC compatibility; this transport still declares only `rest`.

## Performance

### Node.js v26.7.0 — UndiciTransport

#### Environment

- **OS:** Linux 7.1.8-zen1-3-zen
- **CPU:** Intel(R) Core(TM) i5-8600K CPU @ 3.60GHz

#### Benchmark results

| Rank | Client               | RPS Med | RPS Trim | Δ Best | Avg       | p50       | p90       | p99       |
| ---- | -------------------- | ------- | -------- | ------ | --------- | --------- | --------- | --------- |
| 🥇 1 | @hyperttp/core-2.0.0 | 22.38K  | 22.42K   | (ref)  | 44.44 ms  | 44.27 ms  | 47.60 ms  | 58.58 ms  |
| 🥈 2 | undici               | 22.10K  | 22.41K   | -1.3%  | 44.89 ms  | 44.64 ms  | 50.83 ms  | 60.42 ms  |
| 🥉 3 | hyperttp-0.5.0       | 19.93K  | 19.98K   | -11.0% | 50.01 ms  | 49.39 ms  | 52.98 ms  | 71.36 ms  |
| 4    | @hyperttp/core-1.5.6 | 18.55K  | 18.59K   | -17.1% | 53.62 ms  | 54.46 ms  | 61.10 ms  | 69.53 ms  |
| 5    | @hyperttp/core-1.5.5 | 17.93K  | 17.95K   | -19.9% | 55.45 ms  | 56.78 ms  | 63.41 ms  | 73.89 ms  |
| 6    | hyperttp-0.4.16      | 16.06K  | 16.00K   | -28.2% | 61.89 ms  | 63.74 ms  | 69.53 ms  | 80.35 ms  |
| 7    | bun-fetch            | 9.07K   | 9.06K    | -59.5% | 109.69 ms | 112.25 ms | 127.68 ms | 143.30 ms |

These results compare complete client stacks in one local environment; they are not a guarantee of production performance. Run the same benchmark with your workload, concurrency, payload, and network conditions before choosing a client.

## Runtime support and development

Undici 8.14.1 requires Node.js `>=22.19.0`. CI runs the full suite on the latest
Node.js 22, 24 and 26 releases, including real local HTTP requests, streaming,
decompression, cancellation and external-dispatcher tests.

Bun 1.4.5 runs the same full suite, including real local HTTP requests. The transport
imports `undici/index.js` explicitly to use the npm implementation rather than Bun's
incomplete built-in `undici` compatibility module. Use the same explicit import for
custom `Pool`, `Agent` or `MockAgent` instances in Bun. Deno is not validated. This
Node-specific transport is not tested in a browser; Web `ReadableStream` response
tests do not establish browser runtime support.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run format:check
bun run lint
bun run typecheck
bun run build
npm pack . --ignore-scripts --dry-run
bun run test:node
bun run test:bun
bun run test:all
bun run test:consumer
```

`test` aliases `test:node`, which explicitly invokes Node. `test:bun` executes the
same suite in Bun; `test:all` runs both sequentially and stops on failure.
Tests bind local ports 3000 and 3099; keep them
free and do not run suite instances concurrently. No external services are needed
for the runtime suite. After building, `test:consumer` installs the packed package
in an external temporary project, checks public declarations with
`skipLibCheck: false`, and executes loopback requests in Node and Bun. It requires
npm registry access and checks both owned-pool and external-dispatcher lifecycle.

The editor config extends `tsconfig.test.json`, which extends the source-only
`tsconfig.build.json`. Typechecking includes tests and Vitest config; builds emit
only source files. The tracked `bun.lock` fixes CI dependencies.

[CI](https://github.com/IT-IF-OR/hyperttp-transport-undici/blob/main/.github/workflows/ci.yml)
checks quality/build/package contents, the Node matrix and Bun. Only a successful push
to `main`, after all required jobs, may create an absent `v<package.version>` on
the verified commit. Existing remote tags remain unchanged, remote lookup errors
fail the job, and tag pushes never force updates. PRs, manual runs and reusable
workflow calls do not tag or publish packages.

## Installation

```bash
npm install @hyperttp/core @hyperttp/transport-undici
```

```bash
bun add @hyperttp/core @hyperttp/transport-undici
```

## Usage

### With `@hyperttp/core`

```typescript
import { HyperCore } from "@hyperttp/core";
import { UndiciTransport } from "@hyperttp/transport-undici";

const transport = new UndiciTransport({
  baseUrl: "https://api.example.com",
  network: {
    maxConcurrent: 500,
    pipelining: 8,
    keepAliveTimeout: 30_000,
  },
});

const core = new HyperCore({
  customTransport: transport,
});

const response = await core.rest.get("/v1/users");
console.log(response.status, response.data);

await core.destroy();
```

Retry, redirect, parsing, and other request policies belong to the core or its plugins rather than the transport configuration.

### External dispatcher

Use an external dispatcher when your application already owns an Undici `Agent`, `Pool`, proxy dispatcher, or another compatible implementation:

```typescript
import { Pool } from "undici/index.js";
import { UndiciTransport } from "@hyperttp/transport-undici";

const pool = new Pool("https://api.example.com", {
  connections: 100,
});

const transport = new UndiciTransport({
  baseUrl: "https://api.example.com",
  dispatcher: pool,
});
```

When `dispatcher` is supplied, `transport.close()` and `transport.destroy()` do not close it. The application that created the dispatcher remains responsible for its lifecycle:

```typescript
await pool.close();
```

## Configuration

| Option                       | Description                                      |
| ---------------------------- | ------------------------------------------------ |
| `baseUrl`                    | Base URL used to resolve relative request URLs.  |
| `dispatcher`                 | Externally managed Undici dispatcher.            |
| `network.maxConcurrent`      | Maximum connections per generated pool.          |
| `network.pipelining`         | Undici pipelining depth.                         |
| `network.keepAliveTimeout`   | Keep-alive timeout in milliseconds.              |
| `network.rejectUnauthorized` | Enables or disables TLS certificate validation.  |
| `network.cache`              | Optional response-cache settings.                |
| `network.cookieCache`        | Optional cookie-cache settings.                  |
| `stealth`                    | TLS profile, HTTP/2, and fragmentation settings. |

## License

MIT © dirold2
