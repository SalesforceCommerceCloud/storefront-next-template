/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import type { lookup as DnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** What a Client ID Metadata Document yields: the parts of a client the registry validates further. */
export interface CimdClient {
    clientId: string;
    name: string;
    redirectUris: string[];
}

const FETCH_TIMEOUT_MS = 3000;
const MAX_DOCUMENT_BYTES = 8 * 1024;
const MAX_REDIRECT_URIS = 10;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;

const cache = new Map<string, { expires: number; client: CimdClient | undefined }>();

/** Clears the per-instance document cache (tests). */
export const resetCimdCache = (): void => cache.clear();

/** Whether an IP address is loopback, private, link-local, unique-local or otherwise not publicly routable. */
export function isNonPublicAddress(address: string): boolean {
    const v4 = address.startsWith('::ffff:') ? address.slice(7) : address;
    if (isIP(v4) === 4) {
        const [a, b] = v4.split('.').map(Number);
        return (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 192 && b === 0) ||
            (a === 198 && (b === 18 || b === 19)) ||
            a >= 224
        );
    }
    const lower = address.toLowerCase();
    return (
        lower === '::' ||
        lower === '::1' ||
        lower.startsWith('fc') ||
        lower.startsWith('fd') ||
        lower.startsWith('fe8') ||
        lower.startsWith('fe9') ||
        lower.startsWith('fea') ||
        lower.startsWith('feb')
    );
}

/** A `client_id` URL a document may be fetched from: HTTPS, a path, no credentials, query or fragment, an allowed host. */
function isFetchableClientId(clientId: string, allowedHosts: readonly string[]): URL | null {
    let url: URL;
    try {
        url = new URL(clientId);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port) return null;
    if (url.pathname === '/' || url.pathname.includes('..') || url.toString() !== clientId) return null;
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) return null;
    const host = url.hostname.toLowerCase();
    return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`)) ? url : null;
}

/** Refuses a host that resolves to a non-public address. Where DNS is unavailable the host allowlist alone applies. */
async function resolvesToPublicAddresses(hostname: string): Promise<boolean> {
    let lookup: typeof DnsLookup;
    try {
        ({ lookup } = await import('node:dns/promises'));
    } catch {
        return true;
    }
    try {
        const addresses = await lookup(hostname, { all: true });
        return addresses.length > 0 && addresses.every(({ address }) => !isNonPublicAddress(address));
    } catch {
        return false;
    }
}

/** Reads a body up to `limit` bytes; `null` when it is larger. */
async function readLimited(response: Response, limit: number): Promise<string | null> {
    const reader = response.body?.getReader();
    if (!reader) return '';
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
}

async function fetchDocument(url: URL): Promise<CimdClient | undefined> {
    if (!(await resolvesToPublicAddresses(url.hostname))) return undefined;
    const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: 'application/json' },
    });
    if (response.status !== 200) return undefined;
    if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(response.headers.get('Content-Type') ?? '')) return undefined;
    const text = await readLimited(response, MAX_DOCUMENT_BYTES);
    if (text === null) return undefined;
    let document: Record<string, unknown>;
    try {
        document = JSON.parse(text);
    } catch {
        return undefined;
    }
    const redirectUris = document.redirect_uris;
    if (
        document.client_id !== url.toString() ||
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        redirectUris.length > MAX_REDIRECT_URIS ||
        !redirectUris.every((uri) => typeof uri === 'string') ||
        // A public client only: the document may not ask for a secret.
        (document.token_endpoint_auth_method !== undefined && document.token_endpoint_auth_method !== 'none')
    ) {
        return undefined;
    }
    const name = typeof document.client_name === 'string' ? document.client_name.slice(0, 100) : '';
    return { clientId: url.toString(), name: name || url.hostname, redirectUris };
}

/**
 * Resolves a Client ID Metadata Document: `clientId` is an HTTPS URL on an allowed host, the document it serves names
 * the client and its redirect URIs, and its own `client_id` must equal that URL. The fetch has a 3 s timeout, an 8 KB
 * cap, follows no redirect, and is refused when the host resolves to a non-public address. Results (including refusals)
 * are cached per instance for five minutes, so a client cannot make this endpoint fetch in a loop.
 *
 * The host allowlist is the primary control: a host that is not listed is never contacted.
 */
export async function fetchCimdClient(
    clientId: string,
    allowedHosts: readonly string[]
): Promise<CimdClient | undefined> {
    const url = isFetchableClientId(clientId, allowedHosts);
    if (!url) return undefined;
    const cached = cache.get(clientId);
    if (cached && cached.expires > Date.now()) return cached.client;
    let client: CimdClient | undefined;
    try {
        client = await fetchDocument(url);
    } catch {
        client = undefined;
    }
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    cache.set(clientId, { expires: Date.now() + CACHE_TTL_MS, client });
    return client;
}
