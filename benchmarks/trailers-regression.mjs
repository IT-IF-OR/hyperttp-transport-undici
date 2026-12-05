import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as createHttp2Server } from "node:http2";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Client } from "undici/index.js";

// Compare only trailer plumbing, not HEAD or published versions containing other changes.
const target = process.argv[2];
assert(["bun", "undici"].includes(target), "Pass bun or undici");
if (target === "bun") assert(process.versions.bun, "BunTransport requires Bun");
const root = new URL(`../../hyperttp-transport-${target}/`, import.meta.url);
const iterations = Number(process.env.BENCH_ITERATIONS ?? 2000);
const rounds = Number(process.env.BENCH_ROUNDS ?? 5);
const warmup = Number(process.env.BENCH_WARMUP ?? 500);
const filter = process.env.BENCH_FILTER;
const first = process.env.BENCH_FIRST ?? "baseline";
assert(["baseline", "current"].includes(first), "BENCH_FIRST must be baseline or current");
const variants = first === "baseline" ? ["baseline", "current"] : ["current", "baseline"];
const control = process.env.BENCH_CONTROL === "1";
for (const value of [iterations, rounds, warmup]) assert(Number.isSafeInteger(value) && value > 0);
const temporary = await mkdtemp(new URL("benchmarks/.trailers-ab-", root));
const payload = new Uint8Array(256).fill(42);
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const servers = [];
const fixtures = [];
let calls = 0;

function replaceOnce(source, from, to) {
  assert.equal(source.split(from).length, 2, `Baseline patch must match exactly once: ${from}`);
  return source.replace(from, to);
}

function withoutTrailers(source) {
  if (target === "undici") {
    assert.equal(source.match(/\s+trailers: response\.trailers,/g)?.length, 5);
    return source.replace(/^[ \t]*trailers: response\.trailers,\n/gm, "");
  }
  source = replaceOnce(
    source,
    "    const trailers: Record<string, string | string[]> = Object.create(null);\n" +
      "    const onTrailers = (headers: IncomingHttpHeaders): void => {\n" +
      "      for (const name in headers) {\n" +
      "        const value = headers[name];\n" +
      '        if (!name.startsWith(":") && value !== undefined) {\n' +
      "          trailers[name] = Array.isArray(value) ? value.slice() : String(value);\n" +
      "        }\n" +
      "      }\n" +
      "    };\n" +
      '    stream.once("trailers", onTrailers);\n' +
      '    stream.once("close", () => stream.off("trailers", onTrailers));\n',
    "",
  );
  source = replaceOnce(
    source,
    "Promise<{ response: Response; trailers: Record<string, string | string[]> }>",
    "Promise<Response>",
  );
  source = replaceOnce(source, "    return { response, trailers };", "    return response;");
  source = replaceOnce(
    source,
    "      const http2Result = this.isHttp2Enabled()\n" +
      "        ? await this.executeHttp2(fullUrl, req.method, headers, req.body, signal, requestTlsConfig)\n" +
      "        : undefined;\n" +
      "      const nativeRes = http2Result ? http2Result.response : await fetch(fullUrl, init);",
    "      const nativeRes = this.isHttp2Enabled()\n" +
      "        ? await this.executeHttp2(fullUrl, req.method, headers, req.body, signal, requestTlsConfig)\n" +
      "        : await fetch(fullUrl, init);",
  );
  return replaceOnce(source, "        trailers: http2Result?.trailers,\n", "");
}

async function compile(variant) {
  const outfile = `${temporary}/${variant}.mjs`;
  await build({
    entryPoints: [fileURLToPath(new URL("src/index.ts", root))],
    outfile,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "es2022",
    plugins:
      variant === "baseline" && !control
        ? [
            {
              name: "remove-only-response-trailers",
              setup(builder) {
                builder.onLoad({ filter: /src\/(bun|undici)\.ts$/ }, async ({ path }) => ({
                  contents: withoutTrailers(await readFile(path, "utf8")),
                  loader: "ts",
                  resolveDir: fileURLToPath(new URL("src/", root)),
                }));
              },
            },
          ]
        : [],
  });
  return (await import(outfile))[target === "bun" ? "BunTransport" : "UndiciTransport"];
}

async function read(response) {
  const bytes = response.arrayBuffer
    ? new Uint8Array(await response.arrayBuffer())
    : response.body instanceof Uint8Array
      ? response.body
      : new Uint8Array(await new Response(response.body).arrayBuffer());
  return { status: response.status, bytes, trailers: response.trailers };
}

async function validate(fixture, variant) {
  const result = await read(await fixture[variant].run());
  assert.equal(result.status, 200);
  assert.deepEqual(result.bytes, payload);
  if ((variant === "current" || control) && (fixture.http2 || target === "undici")) {
    assert(result.trailers);
    assert.equal(result.trailers["grpc-status"], fixture.trailers ? "0" : undefined);
    assert.equal(result.trailers["x-checksum"], fixture.trailers ? "verified" : undefined);
  } else {
    assert.equal(result.trailers, undefined);
  }
}

try {
  const constructors = {};
  for (const variant of variants) constructors[variant] = await compile(variant);
  for (const http2 of [false, true]) {
    const server = http2 ? createHttp2Server() : createServer();
    if (http2) {
      server.on("stream", (stream, headers) => {
        calls++;
        const trailers = headers[":path"] === "/trailers";
        stream.respond(
          { ":status": 200, "content-type": "application/octet-stream" },
          { waitForTrailers: trailers },
        );
        if (trailers)
          stream.once("wantTrailers", () =>
            stream.sendTrailers({ "grpc-status": "0", "x-checksum": "verified" }),
          );
        stream.end(payload);
      });
    } else {
      server.on("request", (_, response) => {
        calls++;
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(payload);
      });
    }
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const transports = {};
    for (const [variant, Transport] of Object.entries(constructors)) {
      const dispatcher =
        target === "undici"
          ? new Client(origin, http2 ? { allowH2: true, h2Options: { useH2c: true } } : {})
          : undefined;
      const transport = new Transport({
        baseUrl: origin,
        dispatcher,
        http2,
        network: { http2, cache: { enabled: false }, timeout: 0, maxConcurrent: 0 },
      });
      transports[variant] = { transport, dispatcher };
    }
    fixtures.push({
      cleanup: async () => {
        for (const { transport, dispatcher } of Object.values(transports)) {
          if (target === "bun") await transport.close();
          else await transport.destroy();
          if (dispatcher) await dispatcher.destroy();
        }
      },
    });
    const methods =
      target === "bun" ? ["stream", "signal"] : ["buffered", "stream", "signal", "raw", "fast"];
    for (const trailers of http2 ? [false, true] : [false]) {
      for (const method of methods) {
        const url = `${origin}/${trailers ? "trailers" : "empty"}`;
        const fixture = {
          name: `${http2 ? "h2c" : "http1"} / ${method} / ${trailers ? "trailers" : "no trailers"}`,
          http2,
          trailers,
        };
        for (const [variant, { transport }] of Object.entries(transports)) {
          const request = {
            protocol: "rest",
            method: "GET",
            url,
            headers: {},
            stream: method !== "buffered",
          };
          fixture[variant] = {
            rates: [],
            p50: [],
            p95: [],
            run: () =>
              method === "raw"
                ? transport.rawRequest(url, "GET")
                : method === "fast"
                  ? transport.fastRequest(url, "GET")
                  : transport.execute(
                      method === "signal"
                        ? { ...request, signal: new AbortController().signal }
                        : request,
                    ),
          };
        }
        fixtures.push(fixture);
      }
    }
  }
  const cases = fixtures.filter(
    (fixture) => !fixture.cleanup && (!filter || fixture.name.includes(filter)),
  );
  assert(cases.length > 0, "BENCH_FILTER must match at least one scenario");
  console.log(
    JSON.stringify({
      target,
      runtime: process.versions.bun ? `Bun ${process.versions.bun}` : process.version,
      iterations,
      rounds,
      warmup,
      filter,
      first,
      control,
      payloadBytes: payload.length,
      scope: control
        ? "A/A control: identical current source; sequential loopback; reused sessions; full read and server included; no allocation profiling"
        : "sequential loopback HTTP/1.1 and h2c; reused sessions; full read and server included; no allocation profiling; synthetic baseline removes only trailer plumbing; not a published-version comparison",
    }),
  );
  for (const fixture of cases) {
    for (const variant of variants) {
      await validate(fixture, variant);
      for (let i = 0; i < warmup; i++) await read(await fixture[variant].run());
    }
  }
  for (let round = 0; round < rounds; round++) {
    for (let offset = 0; offset < cases.length; offset++) {
      const fixture = cases[(offset + round) % cases.length];
      for (const variant of round % 2 ? [...variants].reverse() : variants) {
        const result = fixture[variant];
        const samples = new Float64Array(iterations);
        const start = performance.now();
        for (let i = 0; i < iterations; i++) {
          const before = performance.now();
          await read(await result.run());
          samples[i] = (performance.now() - before) * 1000;
        }
        result.rates.push((iterations * 1000) / (performance.now() - start));
        samples.sort();
        result.p50.push(samples[Math.ceil(iterations * 0.5) - 1]);
        result.p95.push(samples[Math.ceil(iterations * 0.95) - 1]);
      }
    }
  }
  for (const fixture of cases) {
    for (const variant of ["baseline", "current"]) await validate(fixture, variant);
    const summarize = (result) => ({
      ops: Math.round(median(result.rates)),
      p50Us: +median(result.p50).toFixed(2),
      p95Us: +median(result.p95).toFixed(2),
      rounds: result.rates.map(Math.round),
    });
    console.log(
      JSON.stringify({
        scenario: fixture.name,
        baseline: summarize(fixture.baseline),
        current: summarize(fixture.current),
        pairedDeltasPercent: fixture.current.rates.map(
          (rate, index) => +(100 * (rate / fixture.baseline.rates[index] - 1)).toFixed(2),
        ),
        deltaPercent: +(
          100 *
          (median(fixture.current.rates) / median(fixture.baseline.rates) - 1)
        ).toFixed(2),
      }),
    );
  }
  assert.equal(calls, cases.length * 2 * (warmup + rounds * iterations + 2));
} finally {
  try {
    for (const fixture of fixtures) if (fixture.cleanup) await fixture.cleanup();
    for (const server of servers) {
      server.closeAllConnections?.();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
