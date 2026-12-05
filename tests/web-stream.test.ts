import { describe, expect, it } from "vitest";
import { PassThrough, Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { toWebStream } from "../src/utils/decompress.js";

describe("transport Web stream adapter", () => {
  it("preserves bytes and isolates Node buffers", async () => {
    const body = new PassThrough();
    const reader = toWebStream(body).getReader();
    const buffer = Buffer.from("hello");
    body.end(buffer);
    const first = await reader.read();
    expect(first.value).toEqual(new Uint8Array(buffer));
    buffer.fill(0);
    expect(new TextDecoder().decode(first.value)).toBe("hello");
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(body.listenerCount("data")).toBe(0);
    expect(body.listenerCount("end")).toBe(0);
  });

  it("bounds eager reads and resumes after backpressure", async () => {
    let produced = 0;
    const body = new Readable({
      highWaterMark: 8,
      read() {
        if (produced === 100) this.push(null);
        else {
          produced++;
          this.push(Buffer.alloc(8, produced));
        }
      },
    });
    const stream = toWebStream(body);
    await setImmediate();
    expect(produced).toBeLessThanOrEqual(3);
    expect(body.isPaused()).toBe(true);
    let count = 0;
    for await (const chunk of stream) {
      expect(chunk.byteLength).toBe(8);
      count++;
    }
    expect(count).toBe(100);
  });

  it("destroys the source on cancellation and removes listeners", async () => {
    const body = new PassThrough();
    const stream = toWebStream(body);
    await stream.cancel(new Error("cancelled"));
    await setImmediate();
    expect(body.destroyed).toBe(true);
    expect(body.listenerCount("data")).toBe(0);
    expect(body.listenerCount("end")).toBe(0);
  });

  it("propagates source errors", async () => {
    const body = new PassThrough();
    const reader = toWebStream(body).getReader();
    const pending = reader.read();
    const failure = new Error("source failed");
    body.destroy(failure);
    await expect(pending).rejects.toBe(failure);
  });

  it("rejects premature close rather than silently truncating", async () => {
    const body = new PassThrough();
    const reader = toWebStream(body).getReader();
    const pending = reader.read();
    body.destroy();
    await expect(pending).rejects.toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
  });

  it("closes an empty stream", async () => {
    const body = new PassThrough();
    const reader = toWebStream(body).getReader();
    body.end();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
  });

  it("preserves string cancellation reasons on the source", async () => {
    const body = new PassThrough();
    await toWebStream(body).cancel("stop");
    await setImmediate();
    expect(body.errored).toBe("stop");
  });

  it("retains encoded and object-mode stream semantics", async () => {
    const encoded = new PassThrough();
    encoded.setEncoding("utf8");
    const reader = toWebStream(encoded).getReader();
    encoded.end("hello");
    expect((await reader.read()).value).toBe("hello");
    expect((await reader.read()).done).toBe(true);
    const value = { ok: true };
    const objectReader = toWebStream(Readable.from([value])).getReader();
    expect((await objectReader.read()).value).toBe(value);
    expect((await objectReader.read()).done).toBe(true);
  });

  it("tolerates a late source error after completion", async () => {
    const body = new PassThrough();
    const reader = toWebStream(body).getReader();
    body.end();
    await reader.read();
    expect(() => body.emit("error", new Error("late"))).not.toThrow();
  });

  for (const withSignal of [false, true]) {
    for (const beforeAdapter of [false, true]) {
      for (const ending of ["complete", "error"] as const) {
        it.each(["stop", undefined])(
          `handles cancel(%s) after ${ending}, signal=${withSignal}, already terminal=${beforeAdapter}`,
          async (reason) => {
            const body = new PassThrough();
            const controller = new AbortController();
            const failure = new Error("source failed");
            // A pre-adapter error needs an owner until the adapter takes over.
            const guard = (): void => {};
            body.on("error", guard);
            const finish = async (): Promise<void> => {
              if (ending === "error") body.destroy(failure);
              else {
                body.resume();
                body.end();
              }
              await setImmediate();
            };
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
            try {
              if (beforeAdapter) await finish();
              reader = toWebStream(body, withSignal ? controller.signal : undefined).getReader();
              if (!beforeAdapter) await finish();
              if (ending === "error") {
                await expect(reader.read()).rejects.toBe(failure);
                await expect(reader.cancel(reason)).rejects.toBe(failure);
              } else {
                expect((await reader.read()).done).toBe(true);
                await reader.cancel(reason);
              }
              controller.abort("late abort");
              await setImmediate();
              body.removeListener("error", guard);
              const errorListeners = body.listenerCount("error");
              for (const late of [new Error("late"), "late string", undefined]) {
                expect(() => body.emit("error", late)).not.toThrow();
                await setImmediate();
                expect(body.listenerCount("error")).toBe(errorListeners);
              }
              expect(body.listenerCount("data")).toBe(0);
              expect(body.listenerCount("end")).toBe(0);
            } finally {
              reader?.releaseLock();
              body.destroy();
              body.removeListener("error", guard);
            }
          },
          3000,
        );
      }
    }
  }

  it("does not accumulate late-error guards when adapting the same completed source", async () => {
    const body = new PassThrough();
    body.resume();
    body.end();
    await setImmediate();
    let count: number | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      const reader = toWebStream(body).getReader();
      try {
        expect((await reader.read()).done).toBe(true);
        await reader.cancel(attempt % 2 ? "stop" : undefined);
      } finally {
        reader.releaseLock();
      }
      await setImmediate();
      count ??= body.listenerCount("error");
      expect(body.listenerCount("error")).toBe(count);
      expect(() => body.emit("error", new Error("late"))).not.toThrow();
      expect(body.listenerCount("error")).toBe(count);
    }
  }, 3000);

  it("retains the dump extension", async () => {
    const body = new PassThrough();
    await toWebStream(body).dump!();
    expect(body.destroyed).toBe(true);
  });
});
