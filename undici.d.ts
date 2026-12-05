import type { HyperTransport, TransportCapability, TransportRole, TransportRequest, TransportResponse } from "@hyperttp/types";
import type { StealthOptions, UndiciTransportConfig } from "./types/index.js";
type ExtendedTransportRequest = TransportRequest & {
    stealth?: StealthOptions;
    stream?: boolean;
};
export declare class UndiciTransport implements HyperTransport {
    readonly protocols: readonly ["rest"];
    config: UndiciTransportConfig;
    private readonly pool;
    private readonly isExternal;
    private readonly pools;
    private readonly poolOptions;
    private readonly defaultOrigin;
    private readonly fastUrlCache;
    private readonly urlCacheMaxSize;
    private readonly cookieStore;
    private readonly cookieStringCache;
    private readonly responseCache;
    constructor(config: UndiciTransportConfig);
    private get baseUrl();
    private parseUrlCached;
    supports(capability: TransportCapability, role?: TransportRole): boolean;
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
    execute(req: ExtendedTransportRequest): Promise<TransportResponse & {
        readonly bodySignal?: AbortSignal;
    }>;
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
    rawRequest(url: string, method: string, headers?: Record<string, string>, signal?: AbortSignal, body?: unknown): Promise<TransportResponse>;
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
    fastRequest(url: string, method: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<{
        status: number;
        headers: Record<string, string | string[]>;
        trailers: Readonly<Record<string, string>>;
        arrayBuffer: () => Promise<ArrayBuffer>;
    }>;
    private getPool;
    private buildPoolKey;
    private createNewPool;
    close(): Promise<void>;
    destroy(): Promise<void>;
}
export {};
//# sourceMappingURL=undici.d.ts.map