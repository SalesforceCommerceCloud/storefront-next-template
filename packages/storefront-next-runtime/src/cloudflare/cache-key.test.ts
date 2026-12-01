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

import { describe, it, expect } from 'vitest';
import {
    computeScapiCacheKey,
    getApiFamily,
    isNegativelyCacheable,
    isPrivateFamily,
    normalizeSearch,
    resolveCachePolicy,
    NEGATIVE_FRESH_MS,
} from './cache-key';

function makeResponse(status: number, headers: Record<string, string> = {}): Response {
    return new Response(null, { status, headers });
}

describe('getApiFamily', () => {
    it('extracts shopper-products family from a SCAPI path', () => {
        expect(getApiFamily('/product/shopper-products/v1/organizations/org123/products')).toBe('shopper-products');
    });

    it('extracts shopper-baskets family', () => {
        expect(getApiFamily('/checkout/shopper-baskets/v1/organizations/org123/baskets')).toBe('shopper-baskets');
    });

    it('extracts shopper-search family', () => {
        expect(getApiFamily('/search/shopper-search/v1/organizations/org123/product-search')).toBe('shopper-search');
    });

    it('returns null when the path has no recognizable family segment', () => {
        expect(getApiFamily('/foo')).toBeNull();
    });

    it('returns null for the empty string', () => {
        expect(getApiFamily('')).toBeNull();
    });
});

describe('isPrivateFamily', () => {
    it('returns true for shopper-baskets (private family)', () => {
        expect(isPrivateFamily('/checkout/shopper-baskets/v1/organizations/org/baskets')).toBe(true);
    });

    it('returns true for shopper-customers', () => {
        expect(isPrivateFamily('/customer/shopper-customers/v1/organizations/org/customers/me')).toBe(true);
    });

    it('returns true for shopper-orders', () => {
        expect(isPrivateFamily('/checkout/shopper-orders/v1/organizations/org/orders')).toBe(true);
    });

    it('returns true for shopper-context', () => {
        expect(isPrivateFamily('/shopper/shopper-context/v1/organizations/org/shopper-context/abc')).toBe(true);
    });

    it('returns true for shopper-payments', () => {
        expect(isPrivateFamily('/checkout/shopper-payments/v1/organizations/org/payments')).toBe(true);
    });

    it('returns true for shopper-consents', () => {
        expect(isPrivateFamily('/shopper/shopper-consents/v1/organizations/org/consents')).toBe(true);
    });

    it('returns false for shopper-products (public family)', () => {
        expect(isPrivateFamily('/product/shopper-products/v1/organizations/org/products')).toBe(false);
    });

    it('returns false for shopper-search (public family)', () => {
        expect(isPrivateFamily('/search/shopper-search/v1/organizations/org/product-search')).toBe(false);
    });

    it('returns false when no family is detectable', () => {
        expect(isPrivateFamily('/garbage')).toBe(false);
    });
});

describe('normalizeSearch', () => {
    it('returns empty string for empty input', () => {
        expect(normalizeSearch('')).toBe('');
    });

    it('returns empty string for a bare "?"', () => {
        expect(normalizeSearch('?')).toBe('');
    });

    it('strips a leading "?" and re-adds it after normalization', () => {
        expect(normalizeSearch('?b=2&a=1')).toBe('?a=1&b=2');
    });

    it('accepts input without leading "?"', () => {
        expect(normalizeSearch('b=2&a=1')).toBe('?a=1&b=2');
    });

    it('sorts keys alphabetically for stable ordering', () => {
        expect(normalizeSearch('?z=last&a=first&m=middle')).toBe('?a=first&m=middle&z=last');
    });

    it('preserves duplicate values in stable order', () => {
        const result = normalizeSearch('?ids=a&ids=b&siteId=Ref');
        // ids=a appears before ids=b because URLSearchParams iterates in insertion order
        // and the sort by key is stable.
        expect(result).toBe('?ids=a&ids=b&siteId=Ref');
    });

    it('produces identical output for differently-ordered inputs (stable cache key)', () => {
        expect(normalizeSearch('?a=1&b=2&c=3')).toBe(normalizeSearch('?c=3&b=2&a=1'));
    });
});

describe('computeScapiCacheKey', () => {
    it('returns "scapi:" prefix and path for paths with no query', () => {
        expect(computeScapiCacheKey('/product/shopper-products/v1/organizations/org/products')).toBe(
            'scapi:/product/shopper-products/v1/organizations/org/products'
        );
    });

    it('appends a normalized query string when present', () => {
        expect(computeScapiCacheKey('/product/shopper-products/v1/organizations/org/products?b=2&a=1')).toBe(
            'scapi:/product/shopper-products/v1/organizations/org/products?a=1&b=2'
        );
    });

    it('produces the same key regardless of query ordering', () => {
        const a = computeScapiCacheKey('/x/y/z?siteId=Ref&ids=a&ids=b');
        const b = computeScapiCacheKey('/x/y/z?ids=a&ids=b&siteId=Ref');
        expect(a).toBe(b);
    });

    it('omits an empty query string', () => {
        expect(computeScapiCacheKey('/x/y/z?')).toBe('scapi:/x/y/z');
    });
});

describe('isNegativelyCacheable', () => {
    it('returns true for 404 and 410, false otherwise', () => {
        expect(isNegativelyCacheable(404)).toBe(true);
        expect(isNegativelyCacheable(410)).toBe(true);
        expect(isNegativelyCacheable(200)).toBe(false);
        expect(isNegativelyCacheable(401)).toBe(false);
        expect(isNegativelyCacheable(500)).toBe(false);
    });
});

describe('resolveCachePolicy', () => {
    const productPath = '/product/shopper-products/v1/organizations/org/products/abc';
    const basketPath = '/checkout/shopper-baskets/v1/organizations/org/baskets/abc';

    it('falls back to family defaults when SCAPI sends no cache headers', () => {
        const policy = resolveCachePolicy(productPath, makeResponse(200));
        expect(policy.cacheable).toBe(true);
        expect(policy.freshMs).toBe(10 * 60_000);
        expect(policy.staleMs).toBe(60 * 60_000);
    });

    it('skips caching for private families', () => {
        const policy = resolveCachePolicy(basketPath, makeResponse(200));
        expect(policy.cacheable).toBe(false);
    });

    it('honors explicit x-sfdc-cache-scope: private', () => {
        const policy = resolveCachePolicy(productPath, makeResponse(200, { 'x-sfdc-cache-scope': 'private' }));
        expect(policy.cacheable).toBe(false);
    });

    it('treats sfdc_customization: HOOK as private when no scope is set', () => {
        const policy = resolveCachePolicy(productPath, makeResponse(200, { sfdc_customization: 'HOOK' }));
        expect(policy.cacheable).toBe(false);
    });

    it('honors x-sfdc-cache-ttl as freshMs and 6x as staleMs', () => {
        const policy = resolveCachePolicy(productPath, makeResponse(200, { 'x-sfdc-cache-ttl': '60' }));
        expect(policy.cacheable).toBe(true);
        expect(policy.freshMs).toBe(60 * 1000);
        expect(policy.staleMs).toBe(60 * 1000 * 6);
    });

    it('subtracts x-sfdc-cache-age from the fresh window', () => {
        const policy = resolveCachePolicy(
            productPath,
            makeResponse(200, { 'x-sfdc-cache-ttl': '60', 'x-sfdc-cache-age': '20' })
        );
        expect(policy.freshMs).toBe(40 * 1000);
    });

    it('returns negative-cache window for 404', () => {
        const policy = resolveCachePolicy(productPath, makeResponse(404));
        expect(policy.cacheable).toBe(true);
        expect(policy.freshMs).toBe(NEGATIVE_FRESH_MS);
    });

    it('skips cache for non-negatively-cacheable 4xx and 5xx', () => {
        expect(resolveCachePolicy(productPath, makeResponse(401)).cacheable).toBe(false);
        expect(resolveCachePolicy(productPath, makeResponse(500)).cacheable).toBe(false);
    });

    it('treats unknown families with regional defaults', () => {
        const policy = resolveCachePolicy('/something/some-family/v1/path', makeResponse(200));
        expect(policy.cacheable).toBe(true);
        expect(policy.freshMs).toBe(5 * 60_000);
    });
});
