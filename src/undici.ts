import net from "node:net";
import tls from "node:tls";
import type {
  HyperTransport,
  TransportCapability,
  TransportRole,
  TransportRequest,
  TransportResponse,
} from "@hyperttp/types";
import { CacheManager } from "hcacher";
import { Dispatcher, Pool } from "undici/index.js";

import type {
  PoolOptions,
  StealthOptions,
  TransportStreamExtensions,
  UndiciTransportConfig,
} from "./types/index.js";

import { applyStealthHeaders, getCiphersForProfile } from "./stealth.js";
import { createDecompressWebStream, decompressBuffer, toWebStream } from "./utils/decompress.js";
import { abortError, createPoolOptions, fastParseUrl, normalizeHeaders } from "./utils/helpers.js";

const DEFAULT_BASE_URL = "http://localhost:3000";

type UndiciPoolOptions = NonNullable<ConstructorParameters<typeof Pool>[1]>;
type UndiciConnectorFn = Extract<NonNullable<UndiciPoolOptions["connect"]>, Function>;

type ExtendedTransportRequest = TransportRequest & {
  stealth?: StealthOptions;
  stream?: boolean;
};

function headersToFlatArray(headers: Record<string, string>): string[] {
  const flat: string[] = [];

  for (const key in headers) {
    flat.push(key, headers[key]!);
  }

  return flat;
}

export class UndiciTransport implements HyperTransport {
  public readonly protocols = ["rest"] as const;
  public config: UndiciTransportConfig;

  private readonly pool: Dispatcher;
  private readonly isExternal: boolean;
  private readonly pools = new Map<string, Pool>();
  private readonly poolOptions: PoolOptions;
  private readonly defaultOrigin: string;

  private readonly fastUrlCache = new Map<
    string,
    { origin: string; path: string; fullUrl: string }
  >();

  private readonly urlCacheMaxSize = 1000;

  private readonly cookieStore: CacheManager<Record<string, string>>;
  private readonly cookieStringCache: CacheManager<string>;
  private readonly responseCache: CacheManager<TransportResponse> | null;

  constructor(config: UndiciTransportConfig) {
    this.config = config;
    this.isExternal = config.dispatcher !== undefined;
    this.poolOptions = createPoolOptions(config);

    const cookieCfg = config?.network?.cookieCache;

    this.cookieStore = new CacheManager<Record<string, string>>({
      enabled: cookieCfg?.enabled ?? true,
      maxSize: cookieCfg?.maxSize ?? 256,
      ttl: cookieCfg?.ttl ?? 300_000,
      touchOnGet: true,
    });

    this.cookieStringCache = new CacheManager<string>({
      enabled: cookieCfg?.enabled ?? true,
      maxSize: cookieCfg?.maxSize ?? 1024,
      ttl: cookieCfg?.ttl ?? 60_000,
      touchOnGet: true,
    });

    const cacheCfg = config?.network?.cache;

    if (cacheCfg?.enabled !== false && (cacheCfg?.maxSize || cacheCfg?.ttl)) {
      this.responseCache = new CacheManager<TransportResponse>({
        enabled: cacheCfg?.enabled ?? true,
        maxSize: cacheCfg?.maxSize ?? 256,
        ttl: cacheCfg?.ttl ?? 30_000,
        touchOnGet: true,
      });
    } else {
      this.responseCache = null;
    }

    const parsed = this.parseUrlCached(this.baseUrl);

    this.defaultOrigin = parsed.origin;
    this.pool = config.dispatcher ?? this.createNewPool(parsed.origin, config.stealth);
  }

  private get baseUrl(): string {
    return this.config.baseUrl ?? DEFAULT_BASE_URL;
  }

  private parseUrlCached(url: string): {
    origin: string;
    path: string;
    fullUrl: string;
  } {
    const cached = this.fastUrlCache.get(url);

    if (cached) return cached;

    const parsed = fastParseUrl(url, this.baseUrl);

    if (this.fastUrlCache.size >= this.urlCacheMaxSize) {
      this.fastUrlCache.clear();
    }

    this.fastUrlCache.set(url, parsed);

    return parsed;
  }

  public supports(capability: TransportCapability, role: TransportRole = "client"): boolean {
    if (role === "server") return false;
    if (capability === "http/1.1" || capability === "http/2") return true;
    if (capability === "http/3") return false;
    return capability === "rest";
  }

  /**
   * @ru Выполняет запрос с распаковкой тела и сохранением завершающих заголовков.
   * @en Executes a request with body decompression and preserved response trailers.
   *
   * @param req - Request to send; enable stream to avoid buffering the response body.
   * @returns A buffered or streaming response. Trailers share Undici's live record;
   * they are complete on resolution for buffered responses, or after successful
   * body consumption for streaming responses. Aborted bodies may have incomplete trailers.
   * Binary streaming bodies expose bodySignal when a request signal is provided;
   * post-headers abort rejects reads with its exact reason and releases source I/O,
   * including decompression transforms. Buffered responses do not expose bodySignal.
   */
  public execute(
    req: ExtendedTransportRequest,
  ): Promise<TransportResponse & { readonly bodySignal?: AbortSignal }> {
    const signal = req.signal;

    if (signal?.aborted) {
      return Promise.reject(abortError(signal.reason));
    }

    const parsed = this.parseUrlCached(req.url);

    const configStealth = this.config.stealth;
    const reqStealth = req.stealth;

    const stealth = reqStealth
      ? configStealth
        ? { ...configStealth, ...reqStealth }
        : reqStealth
      : configStealth;

    let headers: Record<string, string>;

    if (req.headers) {
      headers = normalizeHeaders(req.headers);
    } else {
      headers = {};
    }

    if (stealth) {
      headers = applyStealthHeaders(headers, stealth);
    }

    const body = (req.body ?? null) as Dispatcher.DispatchOptions["body"];
    const pool = this.isExternal ? this.pool : this.getPool(parsed.origin, stealth);

    const options: Dispatcher.RequestOptions = {
      path: parsed.path,
      method: req.method,
      headers: headersToFlatArray(headers),
      body,
      signal,
    };

    if (this.isExternal) {
      options.origin = parsed.origin;
    }

    return pool.request(options).then((response) => {
      const responseHeaders = response.headers as Record<string, string | string[]>;
      const ce = responseHeaders["content-encoding"];
      const encoding = Array.isArray(ce) ? ce[0] : ce;

      if (req.stream === true) {
        let webBody: ReadableStream<Uint8Array> & TransportStreamExtensions;

        if (encoding) {
          webBody = createDecompressWebStream(response.body, encoding, signal);
          delete responseHeaders["content-encoding"];
          delete responseHeaders["content-length"];
        } else {
          webBody = toWebStream(response.body, signal);
        }

        return {
          status: response.statusCode,
          headers: responseHeaders,
          trailers: response.trailers,
          url: parsed.fullUrl,
          body: webBody,
          ...(signal && !response.body.readableObjectMode && !response.body.readableEncoding
            ? { bodySignal: signal }
            : {}),
        };
      }

      return response.body.arrayBuffer().then((buffer) => {
        const rawBody = new Uint8Array(buffer);

        if (!encoding) {
          return {
            status: response.statusCode,
            headers: responseHeaders,
            trailers: response.trailers,
            url: parsed.fullUrl,
            body: rawBody,
          };
        }

        return decompressBuffer(rawBody, encoding).then((payload) => {
          delete responseHeaders["content-encoding"];
          delete responseHeaders["content-length"];

          return {
            status: response.statusCode,
            headers: responseHeaders,
            trailers: response.trailers,
            url: parsed.fullUrl,
            body: payload,
          };
        });
      });
    });
  }

  /**
   * @ru Возвращает поток тела без распаковки и живой объект завершающих заголовков.
   * @en Returns an undecoded body stream and a live response trailer record.
   *
   * @param url - Absolute URL or path relative to the configured base URL.
   * @param method - HTTP request method.
   * @param headers - Request headers.
   * @param signal - Optional cancellation signal.
   * @param body - Optional request body supported by Undici.
   * @returns A streaming response; trailers are complete only after successful body consumption.
   */
  public rawRequest(
    url: string,
    method: string,
    headers?: Record<string, string>,
    signal?: AbortSignal,
    body?: unknown,
  ): Promise<TransportResponse> {
    const parsed = this.parseUrlCached(url);
    const pool = this.isExternal ? this.pool : this.getPool(parsed.origin);

    const options: Dispatcher.RequestOptions = {
      path: parsed.path,
      method,
      headers: headers ? headersToFlatArray(normalizeHeaders(headers)) : undefined,
      body: (body ?? null) as Dispatcher.DispatchOptions["body"],
      signal,
    };

    if (this.isExternal) {
      options.origin = parsed.origin;
    }

    return pool.request(options).then((response) => ({
      status: response.statusCode,
      headers: response.headers as Record<string, string | string[]>,
      trailers: response.trailers,
      url: parsed.fullUrl,
      body: toWebStream(response.body),
    }));
  }

  /**
   * @ru Возвращает ответ с ленивым чтением тела и живым объектом завершающих заголовков.
   * @en Returns a response with deferred body consumption and a live trailer record.
   *
   * @param url - Absolute URL or path relative to the configured base URL.
   * @param method - HTTP request method.
   * @param headers - Request headers.
   * @param signal - Optional cancellation signal.
   * @returns Response metadata and a single-use arrayBuffer reader without decompression.
   * Trailers are complete after the reader fulfills; failed reads may leave them incomplete.
   */
  public fastRequest(
    url: string,
    method: string,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{
    status: number;
    headers: Record<string, string | string[]>;
    trailers: Readonly<Record<string, string>>;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }> {
    const parsed = this.parseUrlCached(url);
    const pool = this.isExternal ? this.pool : this.getPool(parsed.origin);

    const options: Dispatcher.RequestOptions = {
      path: parsed.path,
      method,
      headers: headers ? headersToFlatArray(normalizeHeaders(headers)) : undefined,
      body: null,
      signal,
    };

    if (this.isExternal) {
      options.origin = parsed.origin;
    }

    return pool.request(options).then((response) => {
      const nodeBody = response.body;

      return {
        status: response.statusCode,
        headers: response.headers as Record<string, string | string[]>,
        trailers: response.trailers,
        arrayBuffer: () => nodeBody.arrayBuffer(),
      };
    });
  }

  private getPool(origin: string, stealth?: StealthOptions): Pool {
    if (!stealth && origin === this.defaultOrigin) {
      return this.pool as Pool;
    }

    const poolKey = stealth ? this.buildPoolKey(origin, stealth) : origin;
    const existing = this.pools.get(poolKey);

    if (existing) return existing;

    const created = this.createNewPool(origin, stealth);
    this.pools.set(poolKey, created);

    return created;
  }

  private buildPoolKey(origin: string, stealth: StealthOptions): string {
    return `${origin}:${stealth.fingerprint || ""}:${stealth.ciphers || ""}:${stealth.fragment || ""}:${stealth.http2 ? 1 : 0}`;
  }

  private createNewPool(origin: string, stealth?: StealthOptions): Pool {
    const tlsConnectOptions: tls.ConnectionOptions = {};

    const allowH2 = stealth?.http2 ?? this.poolOptions.allowH2;

    if (stealth?.ciphers) {
      tlsConnectOptions.ciphers = stealth.ciphers;
    } else if (stealth?.fingerprint) {
      tlsConnectOptions.ciphers = getCiphersForProfile(stealth.fingerprint);
    }

    const connectFactory: UndiciConnectorFn = (options, callback) => {
      let port = typeof options.port === "string" ? parseInt(options.port, 10) : options.port;

      if (!port || Number.isNaN(port)) {
        port = options.protocol === "https:" ? 443 : 80;
      }

      const hostname = options.hostname;

      if (hostname === undefined) {
        callback(new Error("Missing hostname in connect options"), null);
        return;
      }

      const socket = net.connect(port, hostname);
      socket.setNoDelay(true);

      if (stealth?.fragment === "split") {
        const originalWrite = socket.write as Function;
        let isFirstWrite = true;

        socket.write = function (
          this: net.Socket,
          chunk: Uint8Array | string,
          encodingOrCb?: BufferEncoding | Function,
          cb?: Function,
        ): boolean {
          let encoding: BufferEncoding | undefined;
          let callbackRef = cb;

          if (typeof encodingOrCb === "function") {
            callbackRef = encodingOrCb;
            encoding = undefined;
          } else {
            encoding = encodingOrCb;
          }

          if (
            isFirstWrite &&
            options.protocol === "https:" &&
            chunk instanceof Uint8Array &&
            chunk.length > 5
          ) {
            isFirstWrite = false;

            const splitPos = 3;
            const part1 = chunk.subarray(0, splitPos);
            const part2 = chunk.subarray(splitPos);

            originalWrite.call(this, part1, encoding, undefined);
            return originalWrite.call(this, part2, encoding, callbackRef);
          }

          return originalWrite.call(this, chunk, encoding, callbackRef);
        } as typeof socket.write;
      }

      const onSocketError = (err: Error) => callback(err, null);

      socket.once("connect", () => {
        socket.removeListener("error", onSocketError);

        if (options.protocol === "https:") {
          const servername = options.servername || hostname;

          const tlsOptions: tls.ConnectionOptions = {
            host: hostname,
            port,
            socket,
            ciphers: tlsConnectOptions.ciphers,
            ALPNProtocols: allowH2 ? ["h2", "http/1.1"] : ["http/1.1"],
            rejectUnauthorized: this.config.network?.rejectUnauthorized ?? true,
          };

          if (net.isIP(servername) === 0) {
            tlsOptions.servername = servername;
          }

          const tlsSocket = tls.connect(tlsOptions);

          const onTlsError = (err: Error) => {
            tlsSocket.removeListener("secureConnect", onTlsSecure);
            callback(err, null);
          };

          const onTlsSecure = () => {
            tlsSocket.removeListener("error", onTlsError);
            callback(null, tlsSocket);
          };

          tlsSocket.once("error", onTlsError);
          tlsSocket.once("secureConnect", onTlsSecure);
        } else {
          callback(null, socket);
        }
      });

      socket.once("error", onSocketError);
    };

    const isCustomConnectRequired =
      stealth?.fragment === "split" || Boolean(tlsConnectOptions.ciphers);

    return new Pool(origin, {
      connections: this.poolOptions.connections,
      pipelining: this.poolOptions.pipelining,
      keepAliveTimeout: this.poolOptions.keepAliveTimeout,
      allowH2,
      connect: isCustomConnectRequired ? connectFactory : undefined,
    });
  }

  public async close(): Promise<void> {
    if (this.isExternal) return;

    const promises: Promise<void>[] = [];

    const poolLifecycle = this.pool as Dispatcher & {
      close?: () => Promise<void>;
      destroy?: () => Promise<void>;
    };

    if (typeof poolLifecycle.close === "function") {
      promises.push(poolLifecycle.close());
    }

    for (const pool of this.pools.values()) {
      if (typeof pool.close === "function") {
        promises.push(pool.close());
      } else if (typeof pool.destroy === "function") {
        promises.push(pool.destroy());
      }
    }

    this.pools.clear();
    this.fastUrlCache.clear();
    this.cookieStore.clear();
    this.cookieStringCache.clear();
    this.responseCache?.clear();

    await Promise.all(promises);
  }

  public async destroy(): Promise<void> {
    if (this.isExternal) return;

    const promises: Promise<void>[] = [];

    const poolLifecycle = this.pool as Dispatcher & {
      close?: () => Promise<void>;
      destroy?: () => Promise<void>;
    };

    if (typeof poolLifecycle.destroy === "function") {
      promises.push(poolLifecycle.destroy());
    } else if (typeof poolLifecycle.close === "function") {
      promises.push(poolLifecycle.close());
    }

    for (const pool of this.pools.values()) {
      if (typeof pool.destroy === "function") {
        promises.push(pool.destroy());
      } else if (typeof pool.close === "function") {
        promises.push(pool.close());
      }
    }

    this.pools.clear();
    this.fastUrlCache.clear();
    this.cookieStore.clear();
    this.cookieStringCache.clear();
    this.responseCache?.clear();

    await Promise.all(promises);
  }
}
