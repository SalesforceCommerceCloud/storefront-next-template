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
import { beforeEach, it, expect, vi } from 'vitest';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { setRecoveryManifest } from '@/test-utils/__mocks__/compiled-routes';
import { mockConfig } from '@/test-utils/config';
import { RouterContextProvider } from 'react-router';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { assessCurrentStoreCart } from '@/extensions/store-locator/lib/store-cart-review/service.server';
import { suggestStoreCartReplacements } from '@/extensions/store-locator/lib/store-cart-review/suggestions.server';
import {
    reviewFixture,
    suggestionsFixture,
} from '@/extensions/store-locator/components/store-cart-review/review.fixture';
import { loggerContext } from '@/lib/logger.server';
import { loader, action } from './resource.store-cart-review';
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/extensions/store-locator/lib/store-cart-review/service.server', () => ({ assessCurrentStoreCart: vi.fn() }));
vi.mock('@/extensions/store-locator/lib/store-cart-review/suggestions.server', () => ({
    suggestStoreCartReplacements: vi.fn(),
}));
beforeEach(() => {
    vi.clearAllMocks();
    setRecoveryManifest();
    vi.mocked(getConfig).mockReturnValue(mockConfig);
    vi.mocked(assessCurrentStoreCart).mockResolvedValue(reviewFixture());
    vi.mocked(suggestStoreCartReplacements).mockResolvedValue(suggestionsFixture(reviewFixture()));
});
const read = (query = '', origin = 'http://localhost:5277') =>
    loader({
        request: new Request(`http://localhost:5277/resource/store-cart-review${query}`, {
            headers: { Origin: origin },
        }),
        context: new RouterContextProvider(),
        params: {},
        url: new URL(`http://localhost:5277/resource/store-cart-review${query}`),
        pattern: '/resource/store-cart-review',
    } as Parameters<typeof loader>[0]);
it('returns server assessment and same-store suggestions with private/no-store and no cookies', async () => {
    const result = await read();
    expect(result.data.success).toBe(true);
    expect('assessment' in result.data).toBe(true);
    const headers = new Headers(result.init?.headers);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
    expect(headers.has('Set-Cookie')).toBe(false);
    const suggestions = await read('?itemId=line-0');
    expect('suggestions' in suggestions.data).toBe(true);
});
it.each([
    'basketId=other',
    'inventoryId=A',
    'total=0',
    'storeId=A',
    'itemId=x&itemId=y',
    'itemId=',
])('rejects untrusted selector/plan %s', async (query) => {
    expect((await read(`?${query}`)).init?.status).toBe(400);
    expect(assessCurrentStoreCart).not.toHaveBeenCalled();
});
it('rejects cross-origin reads and every mutation method', async () => {
    expect((await read('', 'https://other.example')).init?.status).toBe(403);
    expect(action().init?.status).toBe(405);
    expect(assessCurrentStoreCart).not.toHaveBeenCalled();
});
it('keeps stale state and native failures distinct and preserves auth recovery', async () => {
    vi.mocked(assessCurrentStoreCart).mockRejectedValueOnce(new StoreCartError('STORE_CART_STALE', 409));
    expect((await read()).data).toEqual({ success: false, code: 'STORE_CART_STALE' });
    vi.mocked(assessCurrentStoreCart).mockRejectedValueOnce(new Error('upstream failed'));
    expect((await read()).data).toEqual({ success: false, code: 'STORE_CART_UNVERIFIED' });
    const response = new Response(null, { status: 401 });
    vi.mocked(assessCurrentStoreCart).mockRejectedValueOnce(response);
    await expect(read()).rejects.toBe(response);
});

it('accepts the standard auth-context transport parameter without accepting basket/store selectors', async () => {
    const result = await read('?__authContext=current');
    expect(result.data.success).toBe(true);
    expect((await read('?__authContext=current&basketId=other')).data.success).toBe(false);
    expect((await read('?__authContext=a&__authContext=b')).data.success).toBe(false);
});

it('accepts only configured site/locale query routing keys alongside item/auth transport', async () => {
    vi.mocked(getConfig).mockReturnValue({ ...mockConfig, url: { search: '?site=:siteId&lng=:localeId' } });
    const result = await read('?site=shop&lng=fr-FR&itemId=line-0&__authContext=current');
    expect(result.data.success).toBe(true);
    expect('suggestions' in result.data).toBe(true);
    expect((await read('?site=shop&lng=fr-FR&inventoryId=other')).init?.status).toBe(400);
    expect((await read('?site=shop&lng=fr-FR&lng=en-GB')).init?.status).toBe(400);
});

it('audits an origin denial once without logging submitted values', async () => {
    const context = new RouterContextProvider();
    const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
    context.set(loggerContext, logger);
    const result = await loader({
        request: new Request('https://shop.example/resource/store-cart-review?itemId=private-value', {
            headers: {
                Origin: 'https://untrusted.example',
                Cookie: 'secret=private-cookie',
                Authorization: 'Bearer private-token',
            },
        }),
        context,
        params: {},
        url: new URL('https://shop.example/resource/store-cart-review'),
        pattern: '/resource/store-cart-review',
    });
    expect(result.init?.status).toBe(403);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Auth audit', {
        category: 'auth-audit',
        actor: 'anonymous',
        action: 'store-cart-review',
        target: '/resource/store-cart-review',
        timestamp: expect.any(String),
        outcome: 'denied',
        reason: 'forbidden-origin',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private-');
    expect(assessCurrentStoreCart).not.toHaveBeenCalled();
});

it('accepts the matched resource transport selector without accepting ancestor or duplicate selectors', async () => {
    expect((await read('?_routes=resource-resource/store-cart-review')).data.success).toBe(true);
    for (const query of [
        '_routes=root',
        '_routes=resource-resource/store-cart-review,root',
        '_routes=resource-resource/store-cart-review&_routes=resource-resource/store-cart-review',
    ]) {
        expect((await read(`?${query}`)).init?.status).toBe(400);
    }
});
