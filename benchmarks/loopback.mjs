import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { UndiciTransport } from "../dist/index.js";

// Run after `bun run build`, separately in Node and Bun. Loopback HTTP/1.1,
// sequential requests, reused connections, buffered 256-byte responses.
// Server work and response reading are included; connection setup is excluded.
const iterations = Number(process.env.BENCH_ITERATIONS ?? 5000);
const rounds = Number(process.env.BENCH_ROUNDS ?? 5);
assert(Number.isSafeInteger(iterations) && iterations > 0);
assert(Number.isSafeInteger(rounds) && rounds > 0);
const payload = Buffer.alloc(256, 42);
const server = createServer((_, response) => {
  response.writeHead(200, { "content-type": "application/octet-stream" });
  response.end(payload);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const fixtures = [];
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

try {
  for (const specifier of ["undici", "undici/index.js"]) {
    const { Pool } = await import(specifier);
    const pool = new Pool(origin, { connections: 1, pipelining: 1 });
    const options = { path: "/bench", method: "GET" };
    let checked;
    try {
      const pending = pool.request(options);
      if (!pending || typeof pending.then !== "function") {
        console.log(
          JSON.stringify({
            scenario: specifier,
            supported: false,
            reason: "Pool.request did not return a Promise",
          }),
        );
        await pool.destroy?.();
        continue;
      }
      const response = await pending;
      assert.equal(response.statusCode, 200);
      checked = Buffer.from(await response.body.arrayBuffer());
      assert.deepEqual(checked, payload);
    } catch (error) {
      await pool.destroy?.();
      throw error;
    }
    fixtures.push({
      name: specifier,
      async run() {
        const response = await pool.request(options);
        return response.body.arrayBuffer();
      },
      close: () => pool.destroy(),
    });
  }
  const transport = new UndiciTransport({ baseUrl: origin });
  const request = { protocol: "rest", method: "GET", url: "/bench", headers: {} };
  fixtures.push({
    name: "UndiciTransport / explicit npm entry",
    async run() {
      return (await transport.execute(request)).body;
    },
    close: () => transport.destroy(),
  });
  console.log(
    JSON.stringify({
      node: process.version,
      bun: process.versions.bun,
      iterations,
      rounds,
      scope: "loopback HTTP/1.1, sequential, buffered 256 B, server included",
    }),
  );
  for (const fixture of fixtures) {
    assert.deepEqual(Buffer.from(await fixture.run()), payload);
    for (let i = 0; i < 1000; i++) await fixture.run();
    fixture.rates = [];
    fixture.latencies = [];
  }
  // Rotate case order to reduce systematic warmup/order bias.
  for (let round = 0; round < rounds; round++) {
    for (let offset = 0; offset < fixtures.length; offset++) {
      const fixture = fixtures[(round + offset) % fixtures.length];
      const latencies = new Float64Array(iterations);
      const start = performance.now();
      for (let i = 0; i < iterations; i++) {
        const before = performance.now();
        await fixture.run();
        latencies[i] = (performance.now() - before) * 1000;
      }
      fixture.rates.push((iterations * 1000) / (performance.now() - start));
      latencies.sort();
      fixture.latencies.push({
        p50: latencies[Math.ceil(iterations * 0.5) - 1],
        p95: latencies[Math.ceil(iterations * 0.95) - 1],
      });
    }
  }
  for (const fixture of fixtures) {
    assert.deepEqual(Buffer.from(await fixture.run()), payload);
    console.log(
      JSON.stringify({
        scenario: fixture.name,
        medianOpsPerSecond: Math.round(median(fixture.rates)),
        medianP50Us: median(fixture.latencies.map((v) => v.p50)),
        medianP95Us: median(fixture.latencies.map((v) => v.p95)),
        roundsOpsPerSecond: fixture.rates.map(Math.round),
      }),
    );
  }
} finally {
  try {
    for (const fixture of fixtures) await fixture.close();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
