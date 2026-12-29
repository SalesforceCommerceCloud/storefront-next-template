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
import { createCookie, RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { describe, expect, it, vi } from 'vitest';
import { mockLocale, mockSiteObject } from '@/test-utils/config';
import {
    CONTEXT_DEGRADED_CODE,
    classifyContextFailure,
    contextDegradedError,
    getContextReadiness,
    isContextDegraded,
    isSafeBrowsingRequest,
    setContextDegraded,
    toPublicContextReadiness,
} from '@/lib/auth/context-readiness.server';

const config = vi.hoisted(() => ({ prefix: '/:siteId/:localeId' as string | undefined }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: () => ({
        url: { prefix: config.prefix },
        localeAliasMap: {},
        commerce: { sites: [{ ...mockSiteObject, id: 'global' }] },
    }),
}));
vi.mock('@/lib/utils', async (importOriginal) => ({ ...(await importOriginal<object>()), getBasePath: () => '' }));

const request = (path: string, method = 'GET') => new Request(`https://shop.test${path}`, { method });
const contextFor = () => {
    const context = new RouterContextProvider();
    context.set(siteContext, {
        site: { ...mockSiteObject, id: 'global' },
        locale: mockLocale,
        currency: mockSiteObject.defaultCurrency,
        siteCookie: createCookie('site_id'),
        localeCookie: createCookie('locale_id'),
        currencyCookie: createCookie('currency'),
    });
    return context;
};

describe('isSafeBrowsingRequest', () => {
    const context = contextFor();

    it.each([
        '/',
        '/global/en-GB',
        '/global/en-GB/p/shoes-123',
        '/global/en-GB/c/women/dresses',
        '/global/en-GB/search',
        '/global/en-GB/p/shoes.data',
        '/global/en-GB/_root.data',
        '/global/en-GB/search.data',
        '/resource/api/client/WyJzaG9wcGVyUHJvZHVjdHMiXQ',
    ])('allows %s', (path) => {
        expect(isSafeBrowsingRequest(request(path), context)).toBe(true);
    });

    it.each([
        '/global/en-GB/cart',
        '/global/en-GB/checkout',
        '/global/en-GB/account/orders',
        '/account/orders',
        '/cart',
        '/resource/basket-products',
        '/action/cart-item-add',
        '/global/en-GB/p/',
    ])('rejects %s', (path) => {
        expect(isSafeBrowsingRequest(request(path), context)).toBe(false);
    });

    it('matches without a URL prefix', () => {
        config.prefix = undefined;
        try {
            expect(isSafeBrowsingRequest(request('/p/shoes-123'), contextFor())).toBe(true);
            expect(isSafeBrowsingRequest(request('/search'), contextFor())).toBe(true);
            expect(isSafeBrowsingRequest(request('/cart'), contextFor())).toBe(false);
        } finally {
            config.prefix = '/:siteId/:localeId';
        }
    });

    it('matches a locale-only prefix', () => {
        config.prefix = '/:localeId';
        try {
            expect(isSafeBrowsingRequest(request('/en-GB/c/women'), contextFor())).toBe(true);
            expect(isSafeBrowsingRequest(request('/en-GB/account/orders'), contextFor())).toBe(false);
        } finally {
            config.prefix = '/:siteId/:localeId';
        }
    });

    it('rejects mutations on safe pages', () => {
        expect(isSafeBrowsingRequest(request('/global/en-GB/search', 'POST'), context)).toBe(false);
        expect(isSafeBrowsingRequest(request('/resource/api/client/x', 'POST'), context)).toBe(false);
    });
});

describe('classifyContextFailure', () => {
    it('treats upstream outages as transient', () => {
        expect(classifyContextFailure('STORE_CONTEXT_UNAVAILABLE')).toMatchObject({ kind: 'transient' });
        expect(classifyContextFailure('STORE_CONTEXT_TIMEOUT')).toMatchObject({ kind: 'transient' });
    });

    it('treats rejected configuration as a conflict', () => {
        expect(classifyContextFailure('STORE_CONTEXT_REJECTED')).toMatchObject({ kind: 'conflict' });
        expect(classifyContextFailure('INVALID_STORE_MAPPING')).toMatchObject({ kind: 'conflict' });
        expect(classifyContextFailure('NATIVE_STORE_CONTEXT_CONFLICT')).toMatchObject({ kind: 'conflict' });
    });

    it('reports a pending confirmation separately from conflicts', () => {
        expect(
            classifyContextFailure('STORE_CHANGE_CONFIRMATION_REQUIRED', { pendingConfirmation: true })
        ).toMatchObject({
            kind: 'pending-confirmation',
        });
    });

    it('never degrades an authentication failure', () => {
        expect(classifyContextFailure('STORE_CONTEXT_AUTH_REQUIRED')).toBeNull();
    });

    it('bounds Retry-After and ignores invalid values', () => {
        expect(classifyContextFailure('X', { retryAfter: '30' })).toMatchObject({ retryAfter: 30 });
        expect(classifyContextFailure('X', { retryAfter: '99999' })).toMatchObject({ retryAfter: 300 });
        expect(classifyContextFailure('X', { retryAfter: 'soon' })).not.toHaveProperty('retryAfter');
    });

    it('keeps the remembered store id as unverified metadata only', () => {
        expect(classifyContextFailure('X', { rememberedStoreId: 'store-1' })).toMatchObject({
            rememberedStoreId: 'store-1',
        });
    });
});

describe('toPublicContextReadiness', () => {
    it('keeps the kind and wait, and drops the internal code and remembered store', () => {
        expect(
            toPublicContextReadiness({
                status: 'degraded',
                kind: 'transient',
                code: 'STORE_CONTEXT_RATE_LIMITED',
                retryAfter: 30,
                rememberedStoreId: 'store-1',
            })
        ).toEqual({ status: 'degraded', kind: 'transient', retryAfter: 30 });
        expect(toPublicContextReadiness({ status: 'ready' })).toEqual({ status: 'ready' });
    });
});

describe('readiness context', () => {
    it('defaults to ready and flips to degraded', () => {
        const context = new RouterContextProvider();
        expect(getContextReadiness(context)).toEqual({ status: 'ready' });
        expect(isContextDegraded(context)).toBe(false);
        setContextDegraded(context, { status: 'degraded', kind: 'transient', code: 'STORE_CONTEXT_UNAVAILABLE' });
        expect(isContextDegraded(context)).toBe(true);
    });

    it('shares an immutable default between requests that record no failure', () => {
        expect(Object.isFrozen(getContextReadiness(new RouterContextProvider()))).toBe(true);
    });

    it('raises a 503 CommerceContextError with the degraded code', () => {
        expect(contextDegradedError()).toMatchObject({ code: CONTEXT_DEGRADED_CODE, status: 503 });
    });
});
