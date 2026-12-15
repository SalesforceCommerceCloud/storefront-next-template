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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { afterEach, expect, it, vi } from 'vitest';
import { getBasePath } from '@/lib/utils';
vi.mock('@/lib/utils', () => ({ getBasePath: vi.fn(() => '') }));
afterEach(() => vi.mocked(getBasePath).mockReturnValue(''));
import {
    isStoreChangeStatusRequest,
    isStoreCartReviewRequest,
    withStoreChangeQuery,
    requestsStoreChangeDocument,
} from './store-change-recovery-path';

it.each([
    '/resource/store-change-status',
    '/MarketStreet/fr-FR/resource/store-change-status.data',
    '/RESOURCE/store-change-status',
    '/resource/store-change-%73tatus',
])('admits exact status reads: %s', (path) => {
    for (const method of ['GET', 'HEAD']) {
        expect(
            isStoreChangeStatusRequest(
                new Request(`https://shop.example${path}?storeId=forged`, { method }),
                '/:siteId/:localeId'
            )
        ).toBe(true);
    }
});

it.each([
    '/resource/store-change-status/extra',
    '/action/set-selected-store?next=/resource/store-change-status',
    '/resource/basket?recovery=true',
    '/resource/store-change-status%2Fextra',
])('does not exempt other routes: %s', (path) => {
    expect(isStoreChangeStatusRequest(new Request(`https://shop.example${path}`))).toBe(false);
});

it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('never exempts %s', (method) => {
    expect(
        isStoreChangeStatusRequest(new Request('https://shop.example/resource/store-change-status', { method }))
    ).toBe(false);
});

it('merges status parameters without replacing query-routed site, locale or the fragment', () => {
    const url = withStoreChangeQuery(
        '/resource/store-change-status?siteId=GroceryNext&localeId=fr-FR#status',
        'operationId',
        'opaque'
    );
    expect(url).toBe('/resource/store-change-status?siteId=GroceryNext&localeId=fr-FR&operationId=opaque#status');
    expect(withStoreChangeQuery(url, 'operationId', 'new')).toContain('operationId=new#status');
});

it.each([
    '/resource/store-cart-review',
    '/GroceryNext/en-GB/resource/store-cart-review.data',
    '/RESOURCE/store-cart-review',
    '/resource/store-cart-%72eview',
])('matches only the review resource, including rejected methods: %s', (path) => {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'])
        expect(
            isStoreCartReviewRequest(new Request(`https://shop.example${path}`, { method }), '/:siteId/:localeId')
        ).toBe(true);
});
it.each([
    '/resource/store-cart-review/extra',
    '/resource%2Fstore-cart-review',
    '/cart?next=/resource/store-cart-review',
])('does not exempt another resource: %s', (path) => {
    expect(isStoreCartReviewRequest(new Request(`https://shop.example${path}`), '/:siteId/:localeId')).toBe(false);
});

it.each([
    '/site-a/resource/store-change-status.data',
    '/site-a/GroceryNext/en-GB/resource/store-change-status.data',
])('recognizes the exact deployment basename for %s', (path) => {
    vi.mocked(getBasePath).mockReturnValue('/site-a');
    expect(isStoreChangeStatusRequest(new Request(`https://shop.example${path}`), '/:siteId/:localeId')).toBe(true);
    expect(
        isStoreCartReviewRequest(
            new Request(`https://shop.example${path.replace('store-change-status', 'store-cart-review')}`),
            '/:siteId/:localeId'
        )
    ).toBe(true);
});
it.each([
    '/site-ab/resource/store-change-status.data',
    '/other/resource/store-change-status.data',
    '/resource/store-change-status.data',
    '/site-a/resource/store-change-status%2Fextra.data',
])('does not exempt a different deployment or route: %s', (path) => {
    vi.mocked(getBasePath).mockReturnValue('/site-a');
    expect(isStoreChangeStatusRequest(new Request(`https://shop.example${path}`))).toBe(false);
});

it('selects a document without transport headers while preserving JSON fetcher requests', () => {
    expect(
        requestsStoreChangeDocument(new Request('https://shop.example/resource/store-change-status?format=document'))
    ).toBe(true);
    expect(
        requestsStoreChangeDocument(
            new Request('https://shop.example/resource/store-change-status?view=current&choices=1')
        )
    ).toBe(false);
    expect(
        requestsStoreChangeDocument(
            new Request('https://shop.example/resource/store-change-status?format=document&format=json')
        )
    ).toBe(false);
});
