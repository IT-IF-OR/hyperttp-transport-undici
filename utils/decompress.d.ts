import type { TransportStreamExtensions } from "../types/index.js";
import { Readable } from "node:stream";
export type TransportWebStream = ReadableStream<Uint8Array> & TransportStreamExtensions;
/**
 * @ru Преобразует двоичный Node-поток в Web-поток с отменой исходного ввода-вывода.
 * @en Converts a binary Node stream to a Web stream with source I/O cancellation.
 * @param body - Final readable, after any decompression transforms.
 * @param signal - Optional signal; active binary bodies reject reads with its exact reason.
 * @param upstream - Owned source and intermediate transforms, in pipe order.
 * @returns A byte stream with dump support. Encoded and object-mode inputs retain
 * Node adapter semantics and do not provide the signal guarantee.
 */
export declare function toWebStream(body: Readable, signal?: AbortSignal, upstream?: readonly Readable[]): TransportWebStream;
/**
 * @ru Распаковывает тело через Node zlib и связывает отмену и ошибки всей цепочки.
 * @en Decompresses through Node zlib and links cancellation and errors across the chain.
 * @param body - Owned HTTP response source.
 * @param encoding - Content-Encoding value; existing decoding order is preserved.
 * @param signal - Optional post-headers body cancellation signal.
 * @returns A Web byte stream whose cancellation also destroys the source and transforms.
 */
export declare function createDecompressWebStream(body: Readable, encoding: string, signal?: AbortSignal): TransportWebStream;
export declare function decompressBuffer(body: Uint8Array, encoding: string): Promise<Uint8Array & TransportStreamExtensions>;
//# sourceMappingURL=decompress.d.ts.map