import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import { gzipSync, createGunzip } from "node:zlib";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { toWebStream } from "../src/utils/decompress.js";
import { UndiciTransport } from "../src/index.js";

/**
 * @ru Ограничивает ожидание отдельного шага и всегда освобождает таймер.
 * @en Bounds an individual asynchronous step and always releases its timer.
 * @param promise - Operation to await.
 * @returns The operation result, or a timeout rejection.
 */
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Loopback step timed out")), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

for (const encoding of ["identity", "gzip", "gzip, gzip"] as const) {
  describe(`streaming body lifecycle: ${encoding}`, { concurrent: false }, () => {
    let server: Server;
    let transport: UndiciTransport;
    let peer: ServerResponse;
    let peerClosed: Promise<unknown>;
    const sockets = new Set<Socket>();

    const encode = (text: string): Uint8Array => {
      const bytes = Buffer.from(text);
      return encoding === "identity"
        ? bytes
        : encoding === "gzip"
          ? gzipSync(bytes)
          : gzipSync(gzipSync(bytes));
    };

    beforeEach(async () => {
      server = createServer((_, response) => {
        peer = response;
        peerClosed = new Promise<void>((resolve) => response.once("close", resolve));
        response.writeHead(200, encoding === "identity" ? {} : { "content-encoding": encoding });
        response.flushHeaders();
      });
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      server.listen(0, "127.0.0.1");
      await bounded(once(server, "listening"));
      transport = new UndiciTransport({
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      });
    });

    afterEach(async () => {
      // Force cleanup even when a contract assertion or a read times out.
      for (const socket of sockets) socket.destroy();
      const closing = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      try {
        await bounded(transport.destroy());
      } finally {
        try {
          await bounded(closing);
        } finally {
          vi.restoreAllMocks();
        }
      }
    });

    /**
     * @ru Открывает реальное потоковое тело после получения заголовков.
     * @en Opens a real streaming body after response headers arrive.
     * @param signal - Optional request and body cancellation signal.
     * @returns Response metadata and its locked body reader.
     */
    async function open(signal?: AbortSignal) {
      const response = await bounded(
        transport.execute({
          protocol: "rest",
          method: "GET",
          url: "/",
          headers: {},
          stream: true,
          signal,
        }),
      );
      return { response, reader: (response.body as ReadableStream<Uint8Array>).getReader() };
    }

    it.each(["Error", "string", "default"] as const)(
      "preserves the exact %s abort reason for pending and subsequent reads",
      async (kind) => {
        const controller = new AbortController();
        const { response, reader } = await open(controller.signal);
        peer.write(encode("first"));
        expect(new TextDecoder().decode((await bounded(reader.read())).value)).toBe("first");
        const pending = bounded(reader.read());
        const reason =
          kind === "Error" ? new Error("stop body") : kind === "string" ? "stop body" : undefined;
        const rejected = pending.catch((error: unknown) => error);
        controller.abort(reason);
        await expect(rejected).resolves.toBe(controller.signal.reason);
        await expect(bounded(reader.read())).rejects.toBe(controller.signal.reason);
        expect(response.bodySignal).toBe(controller.signal);
        await bounded(peerClosed);
        reader.releaseLock();
      },
    );

    it("rejects reads started after abort and discards queued bytes", async () => {
      const controller = new AbortController();
      const { response, reader } = await open(controller.signal);
      peer.write(encode("queued"));
      controller.abort("without pending read");
      await expect(bounded(reader.read())).rejects.toBe(controller.signal.reason);
      await expect(bounded(reader.read())).rejects.toBe(controller.signal.reason);
      expect(response.bodySignal).toBe(controller.signal);
      await bounded(peerClosed);
      reader.releaseLock();
    });

    it.each([new Error("consumer cancel"), "consumer cancel", undefined])(
      "cancels source I/O with consumer reason %s",
      async (reason) => {
        const { response, reader } = await open();
        expect(response.bodySignal).toBeUndefined();
        peer.write(encode("first"));
        await bounded(reader.read());
        await bounded(reader.cancel(reason));
        await bounded(peerClosed);
        expect(await bounded(reader.read())).toEqual({ done: true, value: undefined });
        reader.releaseLock();
      },
    );

    it("propagates a premature source close to pending and subsequent reads", async () => {
      const { reader } = await open();
      peer.write(encode("first"));
      await bounded(reader.read());
      const rejected = expect(bounded(reader.read())).rejects.toMatchObject({
        code: "UND_ERR_SOCKET",
      });
      peer.destroy();
      await rejected;
      await expect(bounded(reader.read())).rejects.toMatchObject({ code: "UND_ERR_SOCKET" });
      reader.releaseLock();
    });

    it("completes successfully and detaches the body abort listener", async () => {
      const controller = new AbortController();
      const added = vi.spyOn(controller.signal, "addEventListener");
      const removed = vi.spyOn(controller.signal, "removeEventListener");
      const { response, reader } = await open(controller.signal);
      peer.end(encode("complete"));
      const chunks: Uint8Array[] = [];
      for (;;) {
        const next = await bounded(reader.read());
        if (next.done) break;
        chunks.push(next.value);
      }
      expect(Buffer.concat(chunks).toString()).toBe("complete");
      expect(response.bodySignal).toBe(controller.signal);
      for (const [event, listener] of added.mock.calls) {
        if (event === "abort") {
          expect(
            removed.mock.calls.some(([name, callback]) => name === event && callback === listener),
          ).toBe(true);
        }
      }
      controller.abort("too late");
      expect(await bounded(reader.read())).toEqual({ done: true, value: undefined });
      reader.releaseLock();
    });

    it("does not assert bodySignal for a buffered response", async () => {
      const controller = new AbortController();
      const incoming = once(server, "request");
      const pending = transport.execute({
        protocol: "rest",
        method: "GET",
        url: "/",
        headers: {},
        signal: controller.signal,
      });
      await bounded(incoming);
      peer.end(encode("buffered"));
      const response = await bounded(pending);
      expect(response.bodySignal).toBeUndefined();
      expect(new TextDecoder().decode(response.body as Uint8Array)).toBe("buffered");
    });

    if (encoding !== "identity") {
      it("propagates decompressor errors and closes the still-active source", async () => {
        const { reader } = await open();
        const rejected = expect(bounded(reader.read())).rejects.toMatchObject({
          code: "Z_DATA_ERROR",
        });
        peer.write(Buffer.from("not a gzip stream"));
        await rejected;
        await bounded(peerClosed);
        await expect(bounded(reader.read())).rejects.toMatchObject({ code: "Z_DATA_ERROR" });
        reader.releaseLock();
      });
    }
  });
}

describe("body-owned resource cleanup", { concurrent: false }, () => {
  it.each(["complete", "source error", "transform error", "cancel", "abort"] as const)(
    "releases source, transforms and listeners after %s",
    async (ending) => {
      const source = new PassThrough();
      const first = createGunzip();
      const last = createGunzip();
      const controller = new AbortController();
      const added = vi.spyOn(controller.signal, "addEventListener");
      const removed = vi.spyOn(controller.signal, "removeEventListener");
      source.pipe(first).pipe(last);
      const reader = toWebStream(last, controller.signal, [source, first]).getReader();
      try {
        if (ending === "complete") {
          source.end(gzipSync(gzipSync("complete")));
          expect(new TextDecoder().decode((await bounded(reader.read())).value)).toBe("complete");
          expect((await bounded(reader.read())).done).toBe(true);
        } else if (ending === "cancel") {
          await bounded(reader.cancel("cancel"));
        } else {
          const pending = bounded(reader.read());
          const failed = pending.catch((error: unknown) => error);
          const reason = new Error(ending);
          if (ending === "abort") controller.abort(reason);
          else if (ending === "source error") source.destroy(reason);
          else first.destroy(reason);
          await expect(failed).resolves.toBe(reason);
          await expect(bounded(reader.read())).rejects.toBe(reason);
        }
        // Destruction and finished() listener removal complete on the next tick.
        await setImmediate();
        for (const stage of [source, first, last]) {
          expect(stage.destroyed).toBe(true);
          for (const event of ["data", "end", "finish", "close"]) {
            expect(stage.listenerCount(event), `${ending}: ${event}`).toBe(0);
          }
          // Only the same static late-error guard remains, never a controller closure.
          expect(stage.listeners("error")).toEqual(last.listeners("error"));
        }
        expect(last.listenerCount("error")).toBe(1);
        for (const [event, listener] of added.mock.calls) {
          expect(
            removed.mock.calls.some(([name, callback]) => name === event && callback === listener),
          ).toBe(true);
        }
      } finally {
        for (const stage of [source, first, last]) stage.destroy();
        reader.releaseLock();
        vi.restoreAllMocks();
      }
    },
  );

  it("errors a prefetched byte queue with the exact abort reason", async () => {
    const source = new PassThrough();
    const controller = new AbortController();
    const reader = toWebStream(source, controller.signal).getReader();
    try {
      source.write("queued bytes");
      await setImmediate();
      expect(source.readableLength).toBe(0);
      controller.abort("discard queue");
      await expect(bounded(reader.read())).rejects.toBe(controller.signal.reason);
      await expect(bounded(reader.read())).rejects.toBe(controller.signal.reason);
      expect(source.destroyed).toBe(true);
    } finally {
      source.destroy();
      reader.releaseLock();
    }
  });
});
