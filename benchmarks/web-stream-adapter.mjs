import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { Session } from "node:inspector";
import { performance } from "node:perf_hooks";
import { Readable, addAbortSignal } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Run manually, alone: node --expose-gc benchmarks/web-stream-adapter.mjs
// No HTTP, decompression, dependencies, production patches or published baseline.
const integer = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback);
  assert(Number.isSafeInteger(value) && value > 0, `${name} must be a positive integer`);
  return value;
};
const iterations = integer("BENCH_ITERATIONS", 2000);
const rounds = integer("BENCH_ROUNDS", 5);
const warmup = integer("BENCH_WARMUP", 300);
const chunkBytes = integer("BENCH_CHUNK_BYTES", 1024);
const timeoutMs = integer("BENCH_TIMEOUT_MS", 30000);
const samplingInterval = integer("BENCH_SAMPLING_INTERVAL", 32768);
const first = process.env.BENCH_FIRST ?? "standard";
assert(["standard", "current"].includes(first), "BENCH_FIRST must be standard or current");
assert(!process.versions.bun, "Run this comparison under Node, not Bun");
const variants = first === "standard" ? ["standard", "current"] : ["current", "standard"];
const temporary = await mkdtemp(new URL(".web-stream-adapter-", import.meta.url));
const ignoreCancelError = () => {};
function dumpTransportStream() {
  return this.cancel().catch(ignoreCancelError);
}

/**
 * @ru Стандартный адаптер с тем же dump и Node-отменой, но без exact-reason гарантии.
 * @en Standard adapter with the same dump extension and Node cancellation, not an exact-reason guarantee.
 * @param source - Fresh binary Node source.
 * @param signal - Optional live signal; benchmark does not abort it.
 * @returns Standard Web stream with dump support.
 */
function standard(source, signal) {
  if (signal) addAbortSignal(signal, source);
  const stream = Readable.toWeb(source);
  stream.dump = dumpTransportStream;
  return stream;
}

const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
};
const median = (values) => percentile(values, 0.5);
const post = (session, method, params = {}) =>
  new Promise((resolve, reject) => {
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result)));
  });

/**
 * @ru Суммирует V8 sampled bytes, включая собранные GC объекты, а не retained heap.
 * @en Sums V8 sampled bytes, including collected objects, not retained heap.
 * @param node - Allocation profile tree node.
 * @returns Statistical allocation-size estimate for the entire measured batch.
 */
function sampledBytes(node) {
  return node.selfSize + node.children.reduce((sum, child) => sum + sampledBytes(child), 0);
}

try {
  // Build the current exported helper directly; do not invoke release/build tooling.
  const outfile = fileURLToPath(new URL("adapter.mjs", `file://${temporary}/`));
  await build({
    entryPoints: [fileURLToPath(new URL("../src/utils/decompress.ts", import.meta.url))],
    outfile,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "es2022",
  });
  const { toWebStream } = await import(`file://${outfile}`);
  const adapters = { standard, current: toWebStream };
  const cases = [];
  for (const chunks of [1, 32]) {
    const payload = Array.from({ length: chunks }, (_, index) =>
      Buffer.alloc(chunkBytes, index + 1),
    );
    for (const signal of [false, true]) {
      for (const variant of variants) {
        cases.push({
          key: `${variant}/${chunks}chunks/signal=${signal}`,
          variant,
          chunks,
          signal,
          payload,
          latency: [],
          throughput: [],
          allocation: [],
        });
      }
    }
  }

  /**
   * @ru Выполняет только последовательные операции с дедлайном и очисткой каждого источника.
   * @en Runs sequential operations only, with a deadline and per-source cleanup.
   * @param scenario - Adapter, payload and signal configuration.
   * @param count - Number of fully drained fresh streams.
   * @param mode - Validation, latency, throughput, warmup or allocation pass.
   * @returns Batch throughput and optional per-operation latency samples.
   */
  async function batch(scenario, count, mode) {
    const times = mode === "latency" ? new Float64Array(count) : undefined;
    const expected = mode === "validate" ? Buffer.concat(scenario.payload) : undefined;
    let active;
    let reader;
    let expired = false;
    const deadline = performance.now() + timeoutMs;
    const timeout = new Error(`Batch timeout: ${scenario.key}/${mode}`);
    const timer = setTimeout(() => {
      expired = true;
      // Destroying wakes a pending read; both adapters own its error handling.
      active?.destroy(timeout);
    }, timeoutMs);
    const started = performance.now();
    try {
      for (let operation = 0; operation < count; operation++) {
        if (expired || performance.now() > deadline) throw timeout;
        const before = times ? performance.now() : 0;
        const controller = scenario.signal ? new AbortController() : undefined;
        active = Readable.from(scenario.payload, { objectMode: false, highWaterMark: 16384 });
        const stream = adapters[scenario.variant](active, controller?.signal);
        reader = stream.getReader();
        const received = expected ? [] : undefined;
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            if (received) received.push(next.value);
          }
        } finally {
          reader.releaseLock();
          reader = undefined;
          active.destroy();
          active = undefined;
        }
        if (times) times[operation] = (performance.now() - before) * 1000;
        if (expected) assert.deepEqual(Buffer.concat(received), expected);
        // Equal bounded scheduling checkpoints let close/nextTick cleanup finish.
        if ((operation + 1) % 64 === 0) await setImmediate();
      }
      await setImmediate();
      if (expired || performance.now() > deadline) throw timeout;
      return { ops: (count * 1000) / (performance.now() - started), times };
    } finally {
      clearTimeout(timer);
      if (reader) {
        await reader.cancel().catch(ignoreCancelError);
        reader.releaseLock();
      }
      active?.destroy();
    }
  }

  console.log(
    JSON.stringify(
      {
        node: process.version,
        v8: process.versions.v8,
        iterations,
        rounds,
        warmup,
        chunkBytes,
        timeoutMs,
        samplingInterval,
        first,
        source: "fresh Readable.from(preallocated Buffers), objectMode=false, HWM=16384",
        scope:
          "construction + optional AbortController + adapter + reader drain + source cleanup; payload setup excluded",
        standardSignal: "addAbortSignal(signal, source); no abort is timed or claimed equivalent",
        measurement:
          "separate latency / throughput / allocation passes; no concurrent operations; rotate cases each round",
        allocation:
          "V8 sampling incl collected objects; batch/harness allocations included; statistical B/op, not retained heap or exact budget",
        gc: typeof global.gc === "function",
      },
      null,
      2,
    ),
  );

  for (const scenario of cases) {
    await batch(scenario, 1, "validate");
    await batch(scenario, warmup, "warmup");
  }
  for (const mode of ["latency", "throughput", "allocation"]) {
    if (mode === "allocation" && typeof global.gc !== "function") {
      console.log("Allocation pass skipped: use node --expose-gc for comparable rounds.");
      continue;
    }
    for (let round = 0; round < rounds; round++) {
      const ordered = [
        ...cases.slice(round % cases.length),
        ...cases.slice(0, round % cases.length),
      ];
      for (const scenario of ordered) {
        global.gc?.();
        if (mode === "allocation") {
          const session = new Session();
          session.connect();
          let sampling = false;
          try {
            await post(session, "HeapProfiler.startSampling", {
              samplingInterval,
              includeObjectsCollectedByMajorGC: true,
              includeObjectsCollectedByMinorGC: true,
            });
            sampling = true;
            await batch(scenario, iterations, mode);
            const { profile } = await post(session, "HeapProfiler.stopSampling");
            sampling = false;
            scenario.allocation.push(sampledBytes(profile.head) / iterations);
          } finally {
            if (sampling) await post(session, "HeapProfiler.stopSampling");
            session.disconnect();
          }
        } else {
          const result = await batch(scenario, iterations, mode);
          if (mode === "latency") {
            scenario.latency.push({
              p50: percentile(result.times, 0.5),
              p95: percentile(result.times, 0.95),
            });
          } else scenario.throughput.push(result.ops);
        }
      }
    }
  }
  for (const scenario of cases) {
    console.log(
      JSON.stringify({
        case: scenario.key,
        medianOpsPerSecond: median(scenario.throughput),
        medianRoundP50Us: median(scenario.latency.map((value) => value.p50)),
        medianRoundP95Us: median(scenario.latency.map((value) => value.p95)),
        medianSampledBytesPerOp: scenario.allocation.length ? median(scenario.allocation) : null,
        rawRounds: {
          latency: scenario.latency,
          throughput: scenario.throughput,
          sampledBytesPerOp: scenario.allocation,
        },
      }),
    );
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
