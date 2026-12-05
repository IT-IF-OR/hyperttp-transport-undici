import type { TransportStreamExtensions } from "../types/index.js";
import {
  createGunzip,
  createInflate,
  createBrotliDecompress,
  gunzipSync,
  inflateSync,
  brotliDecompressSync,
} from "node:zlib";
import { finished, Readable } from "node:stream";

const NOOP_DUMP = async (): Promise<void> => {};

const ignoreCancelError = (): void => {};

export type TransportWebStream = ReadableStream<Uint8Array> & TransportStreamExtensions;

function dumpTransportStream(this: ReadableStream<Uint8Array>): Promise<void> {
  return this.cancel().catch(ignoreCancelError);
}

function attachStreamExtensions(stream: ReadableStream<Uint8Array>): TransportWebStream {
  const result = stream as TransportWebStream;
  result.dump = dumpTransportStream;
  return result;
}

/**
 * @ru Преобразует двоичный Node-поток в Web-поток с отменой исходного ввода-вывода.
 * @en Converts a binary Node stream to a Web stream with source I/O cancellation.
 * @param body - Final readable, after any decompression transforms.
 * @param signal - Optional signal; active binary bodies reject reads with its exact reason.
 * @param upstream - Owned source and intermediate transforms, in pipe order.
 * @returns A byte stream with dump support. Encoded and object-mode inputs retain
 * Node adapter semantics and do not provide the signal guarantee.
 */
export function toWebStream(
  body: Readable,
  signal?: AbortSignal,
  upstream: readonly Readable[] = [],
): TransportWebStream {
  // These non-binary inputs are not Undici response bodies.
  if (body.readableObjectMode || body.readableEncoding) {
    return attachStreamExtensions(Readable.toWeb(body) as ReadableStream<Uint8Array>);
  }

  let stopped = false;
  let cleanup = (): void => {};
  let onAbort = (): void => {};
  const releaseSources = (): void => {
    signal?.removeEventListener("abort", onAbort);
    for (const source of upstream) {
      source.unpipe();
      // Undici may emit UND_ERR_ABORTED asynchronously even for destroy().
      if (!source.listeners("error").includes(ignoreCancelError)) {
        source.on("error", ignoreCancelError);
      }
      source.destroy();
    }
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        body.pause();
        const onData = (chunk: Buffer): void => {
          if (stopped) return;
          // Match Readable.toWeb: do not expose pooled Node buffers to consumers.
          controller.enqueue(new Uint8Array(chunk));
          if (controller.desiredSize! <= 0) body.pause();
        };
        body.on("data", onData);
        const upstreamCleanup = upstream.map((source) =>
          finished(source, { writable: false }, (error) => {
            if (error && !stopped) body.destroy(error);
          }),
        );
        cleanup = finished(body, { writable: false }, (error) => {
          body.removeListener("data", onData);
          cleanup();
          for (const removeListeners of upstreamCleanup) removeListeners();
          releaseSources();
          // Do not retain the controller to tolerate late, non-standard errors.
          if (!body.listeners("error").includes(ignoreCancelError)) {
            body.on("error", ignoreCancelError);
          }
          if (stopped) return;
          stopped = true;
          if (signal?.aborted) controller.error(signal.reason);
          else if (error) controller.error(error);
          else controller.close();
        });
        onAbort = (): void => {
          if (stopped) return;
          stopped = true;
          controller.error(signal!.reason);
          releaseSources();
          body.destroy();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
      },
      pull() {
        if (!stopped) body.resume();
      },
      cancel(reason) {
        stopped = true;
        releaseSources();
        body.destroy(reason as Error | undefined);
      },
    },
    { highWaterMark: body.readableHighWaterMark, size: byteLength },
  );
  return attachStreamExtensions(stream);
}

function byteLength(chunk: Uint8Array): number {
  return chunk.byteLength;
}

function parseEncodings(encoding: string): string[] {
  const result: string[] = [];
  let start = 0;
  const len = encoding.length;

  for (let i = 0; i <= len; i++) {
    if (i === len || encoding.charCodeAt(i) === 44) {
      const part = encoding.slice(start, i).trim().toLowerCase();

      if (part && part !== "identity") {
        result.push(part);
      }

      start = i + 1;
    }
  }

  return result;
}

function attachNoopDump(buffer: Uint8Array): Uint8Array & TransportStreamExtensions {
  const payload = buffer as Uint8Array & TransportStreamExtensions;
  payload.dump = NOOP_DUMP;
  return payload;
}

/**
 * @ru Распаковывает тело через Node zlib и связывает отмену и ошибки всей цепочки.
 * @en Decompresses through Node zlib and links cancellation and errors across the chain.
 * @param body - Owned HTTP response source.
 * @param encoding - Content-Encoding value; existing decoding order is preserved.
 * @param signal - Optional post-headers body cancellation signal.
 * @returns A Web byte stream whose cancellation also destroys the source and transforms.
 */
export function createDecompressWebStream(
  body: Readable,
  encoding: string,
  signal?: AbortSignal,
): TransportWebStream {
  let current = body;
  const upstream: Readable[] = [];
  const pipe = (transform: ReturnType<typeof createGunzip>): void => {
    upstream.push(current);
    current = current.pipe(transform);
  };

  // Fast path: avoid allocating an encoding array for a single encoding.
  if (!encoding.includes(",")) {
    switch (encoding.trim().toLowerCase()) {
      case "gzip":
      case "x-gzip":
        pipe(createGunzip());
        break;

      case "deflate":
        pipe(createInflate());
        break;

      case "br":
        pipe(createBrotliDecompress());
        break;
    }

    return toWebStream(current, signal, upstream);
  }

  // Multi-encoding fallback.
  const encodings = parseEncodings(encoding);

  if (encodings.length === 0) {
    return toWebStream(current, signal, upstream);
  }

  for (let i = 0; i < encodings.length; i++) {
    const enc = encodings[i]!;

    if (enc === "gzip" || enc === "x-gzip") {
      pipe(createGunzip());
    } else if (enc === "deflate") {
      pipe(createInflate());
    } else if (enc === "br") {
      pipe(createBrotliDecompress());
    }
  }

  return toWebStream(current, signal, upstream);
}

function decompressOnceNode(input: Uint8Array, encoding: string): Uint8Array {
  switch (encoding.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return gunzipSync(input);

    case "deflate":
      return inflateSync(input);

    case "br":
      return brotliDecompressSync(input);

    default:
      return input;
  }
}

export async function decompressBuffer(
  body: Uint8Array,
  encoding: string,
): Promise<Uint8Array & TransportStreamExtensions> {
  // Fast path for the usual single Content-Encoding.
  if (!encoding.includes(",")) {
    try {
      return attachNoopDump(decompressOnceNode(body, encoding));
    } catch {
      return attachNoopDump(body);
    }
  }

  let current: Uint8Array = body;
  const encodings = parseEncodings(encoding);

  for (let i = 0; i < encodings.length; i++) {
    const enc = encodings[i]!;

    if (enc === "br" || enc === "gzip" || enc === "deflate" || enc === "x-gzip") {
      try {
        current = decompressOnceNode(current, enc);
      } catch {
        continue;
      }
    }
  }

  return attachNoopDump(current);
}
