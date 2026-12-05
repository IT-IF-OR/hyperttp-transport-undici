# Changelog

## [0.4.5] - 2026-12-04

### Added

- Expose `bodySignal` from `execute()` for binary streaming responses with a request signal, allowing compatible protocols to avoid redundant body wrappers. Buffered, raw, and fast response paths do not declare it.
- Expose response trailers from `execute()`, `rawRequest()`, and `fastRequest()` without copying Undici's live record. Buffered responses provide complete trailers on resolution; streaming callers must consume the body successfully before reading final trailer values. gRPC capability remains unclaimed.

- Register HTTP/1.1 and HTTP/2 capability names through `TransportCapabilityMap` module augmentation; runtime support remains role- and configuration-dependent.
- Add role-aware `supports(capability, role?)` checks. The client reports HTTP/1.1 and configurable HTTP/2; the transport has no listener, so server capabilities and HTTP/3 are not claimed. REST support is unchanged.

### Changed

- Update the `@hyperttp/types` dependency requirement to `^0.5.8`.
- Return Web `ReadableStream` bodies from streaming response paths and share the Node-to-Web stream adapter.
- Avoid an unnecessary async response continuation for streaming responses.
- Update `hcacher` to `^0.3.2`, Undici to `^8.14.1`, and development tooling.

### Fixed

- Preserve the exact post-headers abort reason in binary Web response streams and propagate cancellation and errors through the response source and decompression transforms. Release listeners on termination and guard against late Node stream errors.
- Import the npm Undici entry explicitly (`undici/index.js`), avoiding Bun's incomplete built-in compatibility module for pools and dispatchers.
- Remove stale `content-encoding` and `content-length` headers after decompression.
- Use the connector hostname for socket connections, configure ALPN from HTTP/2 settings, and omit TLS SNI for IP addresses.

### Tests


- Cover body-signal identity, exact abort reasons, plain/gzip/double-gzip teardown, transform errors, and late stream termination; add a bounded Node-to-Web adapter comparison benchmark with separate latency, throughput, and sampled-allocation passes.
- Cover real HTTP/1.1 and HTTP/2 (external h2c Client) trailers across buffered, streamed, gzip-decoded, raw, and fast response paths, including absent trailers and aborted body reads.
- Extend transport regression coverage for streaming and decompression.
- Add an isolated packed-package consumer with strict public declaration checks (`skipLibCheck: false`), real Node/Bun loopback requests, and owned-pool/external-dispatcher lifecycle assertions.

### Tooling

- Use an ESM-native Vitest source alias instead of `__dirname`, avoiding the Vite native-config compatibility warning.
- Add pinned-action CI with frozen Bun installs, quality/build/package checks, Node.js 22/24/26 and Bun tests, and non-overwriting version tags only after all required jobs pass on main pushes.
- Track `bun.lock`, separate editor/test and source-only build TypeScript configs, and add explicit runtime test scripts with a sequential `test:all`.
- Document the Undici Node.js >=22.19.0 requirement, the explicit npm import needed in Bun, and unvalidated browser/Deno runtimes in English and Russian.
- Add root-level `tsconfig.test.json`, include tests in `typecheck`, and use an explicit `.js` test setup import for NodeNext module resolution.

## [0.4.3] — 2026-11-24

### Changed

- `http2: true` now selects `UndiciTransport` for REST traffic, using its existing `allowH2` pool support. gRPC remains unsupported.

## [0.4.0] — 2026-10-14

### Changed

- **Breaking:** `execute()` now buffers non-streaming response bodies and returns them as `Uint8Array`; set `stream: true` to receive a `ReadableStream<Uint8Array>`.
- Switched streaming response decompression to native Node.js `Readable` transforms, avoiding Web/Node stream conversion overhead.
- Send request headers to Undici as flat header arrays, preserving normalized header values.
- Improved `close()` and `destroy()` lifecycle handling for dispatchers and pooled connections.
- Updated peer dependencies to `@hyperttp/types@^0.4.2` and `undici@^8.12.1`.
- Updated development tooling: `oxfmt@^0.73.0` and `oxlint@^1.88.0`.

### Fixed

- Removed `content-encoding` from response headers after a compressed response is decoded in both buffered and streaming modes.
- Prevented connector error and success handlers from invoking their callback more than once.

## [0.3.2] - 2026-08-27

### Changed

- Updated peer dependencies to`hcacher@^0.3.0`.

## [0.3.1] - 2026-08-24

### Fixed

- Normalized uncompressed Undici response bodies from Node.js `Readable` to Web `ReadableStream<Uint8Array>` in `execute()` and `rawRequest()`, so `stream: true` requests preserve streaming for `@hyperttp/core` clients.

## [0.3.0] - 2026-08-23

### Added

- Added the `rest` protocol declaration and `supports()` capability check required by the `@hyperttp/core@2` transport contract.
- Added package-owned types for stealth settings, cache options, and raw response payloads.

### Changed

- **Breaking:** aligned the transport with `@hyperttp/types@^0.3.0`; `execute()` now returns the raw response body stream instead of transport-level `json()` and `text()` helpers.
- **Breaking:** moved retry, redirect, timeout, and response parsing policies out of the transport and into `@hyperttp/core` or its plugins.
- Requests sent through an external Undici `Dispatcher` now include the target origin, allowing dispatchers that are not bound to a single origin.
- Replaced the URL `CacheManager` with a bounded in-memory fast-path cache.
- Updated peer dependencies to `@hyperttp/types@^0.3.0`, `hcacher@^0.2.0`, and `undici@^8.10.0`.
- Reworked the English and Russian documentation for the `@hyperttp/core@2` API and refreshed benchmark results.

### Fixed

- Pre-aborted requests now return a rejected promise instead of throwing synchronously.
- Decompressed responses no longer mutate Undici's original headers object when removing `content-encoding`.
- Improved header normalization for flat header arrays, cookies, and multiple `set-cookie` values.

### Removed

- Removed the internal `_raw` response extension and transport-level parsed-body helpers.

## [0.2.5] - 2026-07-18

### Added

- Integrated `hcacher` as peer dependency for in-memory caching with TTL and LRU eviction.
- Added `cookieStore`, `cookieStringCache`, and `responseCache` instances using `CacheManager`.
- Added `cache` and `cookieCache` config options to `UndiciTransportConfig.network`.

### Changed

- Replaced manual `urlCache` (Map) with `CacheManager` from `hcacher`.
- Simplified `parseUrlCached()` — eviction now handled automatically by `CacheManager`.

## [0.2.4] - 2026-07-18

### Fixed

- Fix TypeScript type incompatibility in `Readable.fromWeb()` call for Node.js stream interop in decompress util.

## [0.2.3] - 2026

### Changed

- Refactored type definitions for broader compatibility.
- Extended `TransportRequest` / `TransportResponse` types with additional fields.
- Expanded and improved `helpers.ts` utility functions.

## [0.2.1] - 2026

### Added

- Added `decompress.ts` with streaming decompression support (gzip, deflate, brotli) via `DecompressionStream` API and Node.js fallback.
- Added oxlint and oxfmt configuration files.

### Changed

- Reworked undici transport core — expanded request/response handling.
- Improved `helpers.ts` with additional utility functions.
- Updated build tooling and peer dependency versions.

## [0.2.0] - 2026

### Changed

- Major refactor: extracted helpers into dedicated `helpers.ts` module.
- Removed `decompress.ts` (buffer-based) and `helper.ts`; replaced with cleaner `helpers.ts`.
- Updated type definitions and tsconfig for stricter compilation.
- Switched linting/formatting to oxlint + oxfmt.

## [0.1.7] - 2026

### Changed

- Simplified undici transport by removing internal helper utilities and decompress logic.
- Cleaned up types and renamed internal structures.

## [0.1.6] - 2026

### Added

- Introduced `decompress.ts` for content-encoding response body decoding (gzip, deflate, brotli).

### Changed

- Expanded decompression and response handling in undici transport.

## [0.1.5] - 2026

### Changed

- Major expansion of the undici transport implementation.
- Added redirect handling with identity/auth header filtering (`IDENTITY_HEADERS_TO_DROP_ON_BODYLESS_REDIRECT`, `AUTH_HEADERS_TO_DROP_ON_CROSS_ORIGIN_REDIRECT`).
- Added `normalizeHeaders` improvements (set-cookie join, append logic).
- Added `toOrigin` and `normalizeMethod` helpers.

## [0.1.0] - 2026

### Added

- Initial release of `@hyperttp/transport-undici`.
- Core HTTP transport implementation using Undici `Pool`.
- Retry logic with exponential backoff for retryable errors.
- TypeScript types via `@hyperttp/types` integration.
- Benchmark server and test suites (unit, integration, real-world).
- Decompression utilities (gzip, deflate, brotli).
