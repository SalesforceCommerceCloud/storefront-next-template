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
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { RouterContextProvider } from 'react-router';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { applyCartSubstitution, CartSubstitutionError } from '@/lib/cart/substitution.server';
import { action } from './action.cart-item-substitute';
vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api-clients.server');
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/cart/substitution.server', async (original) => ({
    ...(await original<typeof import('@/lib/cart/substitution.server')>()),
    applyCartSubstitution: vi.fn(),
}));
const intent = { itemId: 'line', productId: 'pear', sourceProductId: 'apple', basketLastModified: 'v1', storeId: '' };
const basket = { basketId: 'cart', productItems: [{ itemId: 'line', productId: 'pear', quantity: 2 }] };
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBasket).mockResolvedValue({ current: basket, snapshot: null } as Awaited<
        ReturnType<typeof getBasket>
    >);
    vi.mocked(applyCartSubstitution).mockResolvedValue(basket);
    vi.mocked(createApiClients).mockReturnValue({} as ReturnType<typeof createApiClients>);
});
function submit(
    fields: Record<string, string> = intent,
    origin = 'https://shop.example',
    method = 'POST',
    duplicate = false
) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    if (duplicate) body.append('productId', 'second');
    const request = new Request('https://shop.example/action/cart-item-substitute', {
        method,
        headers: { Origin: origin },
        body,
    });
    const context = new RouterContextProvider();
    context.set(appConfigContext, {
        ...mockConfig,
        pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, enableSubstitutions: true } },
    });
    return action({
        request,
        context,
        params: {},
        pattern: '/action/cart-item-substitute',
        url: new URL(request.url),
    });
}
it('uses the standard basket writer envelope and publishes only the native returned basket', async () => {
    const result = await submit();
    expect(result.data).toEqual({ success: true, basket });
    expect(applyCartSubstitution).toHaveBeenCalledWith(expect.anything(), intent, expect.any(AbortSignal));
    expect(updateBasketResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), basket);
});
it.each([
    'quantity',
    'basketId',
    'inventoryId',
    'unitPrice',
    'mutationPlan',
])('rejects browser-supplied authority field %s', async (key) => {
    const result = await submit({ ...intent, [key]: 'forged' });
    expect(result.init?.status).toBe(400);
    expect(applyCartSubstitution).not.toHaveBeenCalled();
    expect(updateBasketResource).not.toHaveBeenCalled();
});
it('rejects duplicate fields, cross-origin and wrong method without writing', async () => {
    expect((await submit(intent, undefined, 'POST', true)).init?.status).toBe(400);
    expect((await submit(intent, 'https://evil.example')).init?.status).toBe(403);
    expect((await submit(intent, undefined, 'PATCH')).init?.status).toBe(405);
    expect(applyCartSubstitution).not.toHaveBeenCalled();
    expect(getBasket).not.toHaveBeenCalled();
});
it.each([
    { error: new CartSubstitutionError('CART_SUBSTITUTION_STALE', 409), status: 409, code: 'CART_SUBSTITUTION_STALE' },
    { error: new Error('Lost write response'), status: 502, code: 'CART_SUBSTITUTION_UNKNOWN' },
])('reports $code without replaying or publishing a guessed basket', async ({ error, status, code }) => {
    vi.mocked(applyCartSubstitution).mockRejectedValue(error);
    const result = await submit();
    expect(result.init?.status).toBe(status);
    expect(result.data).toEqual({ success: false, code });
    expect(new Headers(result.init?.headers).get('Cache-Control')).toBe('private, no-store');
    expect(applyCartSubstitution).toHaveBeenCalledTimes(1);
    expect(updateBasketResource).not.toHaveBeenCalled();
});

it('preserves native auth responses rather than manufacturing a replacement result', async () => {
    const response = new Response(null, { status: 401 });
    vi.mocked(applyCartSubstitution).mockRejectedValue(response);
    await expect(submit()).rejects.toBe(response);
    expect(updateBasketResource).not.toHaveBeenCalled();
});
