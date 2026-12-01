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

/**
 * Cache-key / API-family helpers for local dev.
 *
 * Intentionally duplicated from `storefront-next-edge-platform/src/scapi/ttl.ts`
 * — the runtime SDK cannot import from the closed-source platform package.
 * Duplication is small and stable; both copies are keyed off the same SCAPI
 * path shape, so the cache keys line up between local dev and production.
 */

export type CacheScope = 'regional' | 'group' | 'private';

// Families that bypass regional caching — responses are user-specific.
const PRIVATE_FAMILIES = new Set([
    'shopper-baskets',
    'shopper-customers',
    'shopper-orders',
    'shopper-context',
    'shopper-payments',
    'shopper-consents',
]);

/** Extract the API family (e.g. `shopper-products`) from a SCAPI path. */
export function getApiFamily(scapiPath: string): string | null {
    const match = scapiPath.match(/\/([^/]+\/[^/]+)\//);
    if (!match) return null;
    return match[1].split('/')[1] ?? null;
}

/** Whether a SCAPI path belongs to a private (user-scoped) family. */
export function isPrivateFamily(scapiPath: string): boolean {
    const family = getApiFamily(scapiPath);
    return family ? PRIVATE_FAMILIES.has(family) : false;
}

/**
 * Normalize the query string so keys sort stably and irrelevant noise
 * (cache-busters etc.) doesn't fragment the cache. Same shape used by
 * platform's `normalizeSearch()` so the local and prod cache keys match.
 */
export function normalizeSearch(search: string): string {
    if (!search || search === '?') return '';
    const raw = search.startsWith('?') ? search.slice(1) : search;
    const params = new URLSearchParams(raw);
    const sorted = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
    const rebuilt = new URLSearchParams(sorted).toString();
    return rebuilt ? `?${rebuilt}` : '';
}

/**
 * Compute the SCAPI cache key for a given path (with query string).
 * Stable across local dev and production so keys can be cross-referenced.
 */
export function computeScapiCacheKey(scapiPath: string): string {
    const [path, query] = scapiPath.split('?');
    return `scapi:${path}${normalizeSearch(query ? `?${query}` : '')}`;
}

import { getCacheFamilyOverride } from '../scapi-client/cache-config';

/**
 * Per-family defaults — kept in lockstep with the platform's
 * `FAMILY_DEFAULTS` in `storefront-next-edge-platform/src/scapi/ttl.ts`.
 * Local dev only ships a single regional bucket (no `group` segmentation),
 * so `'group'` is collapsed onto the regional cache here.
 *
 * Customers can override per-family TTLs / cacheability via
 * `config.server.ts` → `commerce.api.scapiCache.familyDefaults`. The override is
 * registered once at request init (see `cache-config.ts`) and merged
 * here at policy-resolve time.
 */
const FAMILY_DEFAULTS: Record<string, { freshMs: number; staleMs: number; cacheable: boolean }> = {
    'shopper-products': { freshMs: 10 * 60_000, staleMs: 60 * 60_000, cacheable: true },
    'shopper-search': { freshMs: 5 * 60_000, staleMs: 30 * 60_000, cacheable: true },
    'shopper-promotions': { freshMs: 5 * 60_000, staleMs: 15 * 60_000, cacheable: true },
    'shopper-stores': { freshMs: 30 * 60_000, staleMs: 120 * 60_000, cacheable: true },
    'shopper-experience': { freshMs: 10 * 60_000, staleMs: 60 * 60_000, cacheable: true },
    'shopper-seo': { freshMs: 30 * 60_000, staleMs: 120 * 60_000, cacheable: true },
    'shopper-discovery': { freshMs: 5 * 60_000, staleMs: 30 * 60_000, cacheable: true },
    // Private families never enter the cache. Listed explicitly to keep
    // the table greppable against the platform copy.
    'shopper-baskets': { freshMs: 0, staleMs: 0, cacheable: false },
    'shopper-customers': { freshMs: 0, staleMs: 0, cacheable: false },
    'shopper-orders': { freshMs: 0, staleMs: 0, cacheable: false },
    'shopper-context': { freshMs: 0, staleMs: 0, cacheable: false },
    'shopper-payments': { freshMs: 0, staleMs: 0, cacheable: false },
    'shopper-consents': { freshMs: 0, staleMs: 0, cacheable: false },
};

const DEFAULT_FALLBACK = { freshMs: 5 * 60_000, staleMs: 30 * 60_000, cacheable: true };
const STALE_MULTIPLIER = 6;

/** Negative-cache window: 404/410 cached briefly so storefront recovers fast on admin edits. */
export const NEGATIVE_FRESH_MS = 30_000;
export const NEGATIVE_STALE_MS = 30_000;

/** Whether a status code is negatively cacheable (404/410 only). */
export function isNegativelyCacheable(status: number): boolean {
    return status === 404 || status === 410;
}

/**
 * Resolved cache decision for a SCAPI response. Mirrors the platform's
 * `ScapiCacheConfig` shape but flattens the prod 'group' scope into
 * the same regional bucket — local dev has one cache, no segmentation.
 */
export interface ResolvedCachePolicy {
    /** When true: store the response. When false: skip cache entirely. */
    cacheable: boolean;
    /** Duration the entry serves without revalidation (ms). 0 == never fresh. */
    freshMs: number;
    /** Duration the entry can serve while revalidating (ms). 0 == no SWR. */
    staleMs: number;
}

/**
 * Decide how to cache a SCAPI response. Reads the same `x-sfdc-cache-*`
 * headers the platform uses, with the same fallback to per-family
 * defaults. Honors the `private` scope (skip cache), the `group` scope
 * (treat as regional locally — single bucket), and `sfdc_customization:
 * HOOK` (a modifyResponse hook fired → treat as private since the response
 * is no longer SCAPI-canonical).
 *
 * Negative cache: 404/410 get a short window (`NEGATIVE_FRESH_MS`).
 * Other 4xx and 5xx are not cached.
 */
export function resolveCachePolicy(scapiPath: string, response: Response): ResolvedCachePolicy {
    if (response.status >= 400) {
        if (isNegativelyCacheable(response.status)) {
            return { cacheable: true, freshMs: NEGATIVE_FRESH_MS, staleMs: NEGATIVE_STALE_MS };
        }
        return { cacheable: false, freshMs: 0, staleMs: 0 };
    }

    const scopeHeader = response.headers.get('x-sfdc-cache-scope');
    const hookFired = response.headers.get('sfdc_customization')?.toUpperCase() === 'HOOK';

    const family = getApiFamily(scapiPath);
    const familyOverride = family ? getCacheFamilyOverride(family) : undefined;
    const familyDefault = {
        ...((family ? FAMILY_DEFAULTS[family] : undefined) ?? DEFAULT_FALLBACK),
        ...(familyOverride ?? {}),
    };

    let scope: CacheScope;
    if (scopeHeader === 'regional' || scopeHeader === 'group' || scopeHeader === 'private') {
        scope = scopeHeader;
    } else if (hookFired) {
        scope = 'private';
    } else {
        scope = familyDefault.cacheable ? 'regional' : 'private';
    }

    if (scope === 'private') {
        return { cacheable: false, freshMs: 0, staleMs: 0 };
    }

    const cacheTtlHeader = response.headers.get('x-sfdc-cache-ttl');
    const cacheAgeHeader = response.headers.get('x-sfdc-cache-age');

    let freshMs: number;
    let staleMs: number;
    if (cacheTtlHeader !== null) {
        const ttlSeconds = parseInt(cacheTtlHeader, 10) || 0;
        const ageSeconds = parseInt(cacheAgeHeader || '0', 10) || 0;
        const remainingSeconds = Math.max(ttlSeconds - ageSeconds, 0);
        freshMs = remainingSeconds * 1000;
        staleMs = freshMs * STALE_MULTIPLIER;
    } else {
        // `familyDefault` already merged with the customer override above.
        freshMs = familyDefault.freshMs;
        staleMs = familyDefault.staleMs;
    }

    if (freshMs === 0) {
        return { cacheable: false, freshMs: 0, staleMs: 0 };
    }
    return { cacheable: true, freshMs, staleMs };
}
