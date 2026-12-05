import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { createServer as createHttp2Server } from "node:http2";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { Client } from "undici/index.js";
import { UndiciTransport } from "../src/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const payload = "response with trailing metadata";
const expectedTrailers = { "grpc-status": "0", "x-checksum": "verified" };

for (const protocol of ["http/1.1", "http/2"] as const) {
  describe(`UndiciTransport trailers over ${protocol}`, () => {
    let started = deferred();
    let finish = deferred();
    let observedVersion: string;
    let transport: UndiciTransport;
    let client: Client | undefined;

    const handle = (
      url: string,
      response: {
        writeHead(status: number, headers: Record<string, string>): unknown;
        write(chunk: string | Uint8Array): unknown;
        addTrailers(headers: Record<string, string>): void;
        end(): unknown;
      },
    ) => {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        trailer: "grpc-status, x-checksum",
        ...(url === "/gzip" ? { "content-encoding": "gzip" } : {}),
      });
      response.write(url === "/gzip" ? gzipSync(payload) : payload);
      started.resolve();
      void finish.promise.then(() => {
        if (url !== "/none") response.addTrailers(expectedTrailers);
        response.end();
      });
    };
    const server =
      protocol === "http/2"
        ? createHttp2Server((request, response) => {
            observedVersion = request.httpVersion;
            handle(request.url ?? "/", response);
          })
        : createServer((request, response) => {
            observedVersion = request.httpVersion;
            handle(request.url ?? "/", response);
          });

    beforeAll(async () => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (protocol === "http/2") {
        client = new Client(baseUrl, { allowH2: true, h2Options: { useH2c: true } });
      }
      transport = new UndiciTransport({ baseUrl, dispatcher: client });
    });

    afterEach(() => {
      finish.resolve();
      started = deferred();
      finish = deferred();
    });

    afterAll(async () => {
      await transport.destroy();
      await client?.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    });

    it.each([
      { mode: "buffered", path: "/" },
      { mode: "buffered", path: "/gzip" },
      { mode: "stream", path: "/" },
      { mode: "stream", path: "/gzip" },
      { mode: "raw", path: "/" },
      { mode: "fast", path: "/" },
    ] as const)("preserves trailers for $mode responses at $path", async ({ mode, path }) => {
      const request =
        mode === "raw"
          ? transport.rawRequest(path, "GET")
          : mode === "fast"
            ? transport.fastRequest(path, "GET")
            : transport.execute({
                method: "GET",
                headers: {},
                url: path,
                protocol: "rest",
                stream: mode === "stream",
              });

      await started.promise;
      if (mode === "buffered") finish.resolve();
      const response = await request;
      const trailers = response.trailers;
      if (mode !== "buffered") {
        expect(trailers).toEqual({});
        finish.resolve();
      }
      const bytes =
        "arrayBuffer" in response
          ? await response.arrayBuffer()
          : response.body instanceof Uint8Array
            ? response.body
            : await new Response(response.body as ReadableStream<Uint8Array>).arrayBuffer();

      expect(new TextDecoder().decode(bytes)).toBe(payload);
      expect(response.trailers).toBe(trailers);
      expect(trailers).toEqual(expectedTrailers);
      expect(response.headers["grpc-status"]).toBeUndefined();
      expect(observedVersion).toBe(protocol === "http/2" ? "2.0" : "1.1");
      if (path === "/gzip") expect(response.headers["content-encoding"]).toBeUndefined();
    });

    it("does not fabricate final trailers when a streaming response is aborted", async () => {
      const controller = new AbortController();
      const response = await transport.execute({
        method: "GET",
        headers: {},
        url: "/",
        protocol: "rest",
        stream: true,
        signal: controller.signal,
      });
      const reading = new Response(response.body as ReadableStream<Uint8Array>).arrayBuffer();
      const rejected = expect(reading).rejects.toThrow();
      controller.abort();
      await rejected;
      expect(response.trailers).toEqual({});
    });

    it("returns an empty trailer record when the peer sends none", async () => {
      const pending = transport.execute({
        method: "GET",
        headers: {},
        url: "/none",
        protocol: "rest",
      });
      await started.promise;
      finish.resolve();
      const response = await pending;
      expect(response.trailers).toEqual({});
    });
  });
}
