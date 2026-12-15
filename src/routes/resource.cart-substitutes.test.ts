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
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { readCartSubstitutes, CartSubstituteError } from '@/lib/cart/substitutes.server';
import { loader, action, shouldRevalidate } from './resource.cart-substitutes';
vi.mock('@/lib/cart/substitutes.server', async (original) => ({
    ...(await original<typeof import('@/lib/cart/substitutes.server')>()),
    readCartSubstitutes: vi.fn(),
}));
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readCartSubstitutes).mockResolvedValue({
        basketId: 'active',
        basketLastModified: 'version',
        itemId: 'line',
        productId: 'apple',
        quantity: 1,
        categoryId: 'fruit',
        currency: 'GBP',
        products: [],
    });
});
const read = (query: string, origin = 'https://shop.example') => {
    const context = new RouterContextProvider();
    context.set(appConfigContext, {
        ...mockConfig,
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, enableSubstitutions: true } },
    });
    const request = new Request(`https://shop.example/resource/cart-substitutes?${query}`, {
        headers: { Origin: origin },
    });
    return loader({ request, context, params: {}, url: new URL(request.url), pattern: '/resource/cart-substitutes' });
};
it('uses current server cart with the existing auth transport and never accepts browser store/category/basket plans', async () => {
    const value = await read('itemId=line&__authContext=current');
    expect(value.data.success).toBe(true);
    expect(new Headers(value.init?.headers).get('Cache-Control')).toBe('private, no-store');
    expect(new Headers(value.init?.headers).has('Set-Cookie')).toBe(false);
});
it.each([
    '',
    'itemId=x&itemId=y',
    'itemId=line&storeId=B',
    'itemId=line&basketId=other',
    'itemId=line&categoryId=other',
    'itemId=line&total=0',
])('rejects malformed or browser-selected data: %s', async (query) => {
    expect((await read(query)).init?.status).toBe(400);
    expect(readCartSubstitutes).not.toHaveBeenCalled();
});
it('rejects cross-origin and all mutation requests', async () => {
    expect((await read('itemId=line', 'https://other.example')).init?.status).toBe(403);
    expect(action().init?.status).toBe(405);
});
it('returns controlled stale failures and preserves auth recovery', async () => {
    vi.mocked(readCartSubstitutes).mockRejectedValueOnce(new CartSubstituteError('CART_SUBSTITUTES_STALE', 409));
    expect((await read('itemId=line')).init?.status).toBe(409);
    const response = new Response(null, { status: 401 });
    vi.mocked(readCartSubstitutes).mockRejectedValueOnce(response);
    await expect(read('itemId=line')).rejects.toBe(response);
});

it('leaves refresh of intent-scoped choices to explicit open/retry', () => {
    expect(shouldRevalidate()).toBe(false);
});
