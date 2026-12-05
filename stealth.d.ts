import type { Fingerprint, StealthOptions } from "./types/index.js";
/**
 * @ru Возвращает строку шифров TLS для указанного профиля браузера.
 * @en Returns the TLS cipher suite string for the specified browser profile.
 *
 * @param fingerprint - Browser profile used to select cipher suites.
 * @returns Colon-separated cipher suite string, or an empty string for an unknown or missing profile.
 */
export declare function getCiphersForProfile(fingerprint: Fingerprint | undefined): string;
/**
 * @ru Дополняет заголовки пресетами профиля, заменяя отсутствующий или стандартный User-Agent.
 * @en Adds profile header defaults, replacing a missing or built-in User-Agent.
 *
 * @param headers - Normalized lowercase headers to mutate; existing non-default values take priority.
 * @param stealth - Stealth settings selecting the browser profile.
 * @returns The same headers object, updated in place.
 */
export declare function applyStealthHeaders(headers: Record<string, string>, stealth: StealthOptions): Record<string, string>;
//# sourceMappingURL=stealth.d.ts.map