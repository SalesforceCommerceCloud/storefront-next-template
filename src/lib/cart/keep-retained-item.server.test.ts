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
import type { ShopperBasketsV2 } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getBasket } from '@/middlewares/basket.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { keepRetainedCartItem } from './keep-retained-item.server';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/middlewares/basket.server', async (original) => ({
    ...(await original<typeof import('@/middlewares/basket.server')>()),
    getBasket: vi.fn(),
}));
vi.mock('@/lib/product/local-inventory.server', () => ({ getLocalInventoryContext: vi.fn() }));
vi.mock('@/lib/cart/retained-substitution.server', () => ({ canResolveRetainedCartLine: vi.fn() }));
// Mutable native response double: tests emulate subsequent server versions.
let basket: { -readonly [K in keyof ShopperBasketsV2.schemas['Basket']]: ShopperBasketsV2.schemas['Basket'][K] };
const read = vi.fn(),
    write = vi.fn(),
    availability = vi.fn(),
    calculate = vi.fn();
beforeEach(() => {
    vi.resetAllMocks();
    basket = {
        basketId: 'owned',
        currency: 'GBP',
        customerInfo: { customerId: 'customer', email: 'qa@example.test' },
        lastModified: 'v1',
        productItems: [
            {
                itemId: 'line',
                productId: 'milk',
                quantity: 2,
                inventoryId: 'A',
                shipmentId: 'me',
                gift: true,
                giftMessage: 'Keep',
                optionItems: [{ optionId: 'size', optionValueId: 'large' }],
            },
            { itemId: 'other', productId: 'milk', quantity: 1, inventoryId: 'B', shipmentId: 'me' },
        ],
    };
    vi.mocked(getAuth).mockReturnValue({
        customerId: 'customer',
        usid: 'session',
        userType: 'registered',
    } as ReturnType<typeof getAuth>);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'store-B', inventoryId: 'B' });
    vi.mocked(getBasket).mockResolvedValue({ current: { basketId: 'owned' } } as Awaited<ReturnType<typeof getBasket>>);
    vi.mocked(canResolveRetainedCartLine).mockResolvedValue(true);
    read.mockImplementation(() => Promise.resolve({ data: structuredClone(basket) }));
    write.mockImplementation(() => {
        const line = basket.productItems?.[0];
        if (line) line.inventoryId = 'B';
        basket.lastModified = 'v2';
        return Promise.resolve({ data: structuredClone(basket) });
    });
    calculate.mockImplementation(() => Promise.resolve({ data: structuredClone(basket) }));
    availability.mockResolvedValue({
        data: { data: [{ id: 'milk', inventories: [{ id: 'B', orderable: true, stockLevel: 3, ats: 3 }] }] },
    });
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getBasket: read, updateItemInBasket: write, updateBasket: calculate },
        shopperAvailability: { getAvailability: availability },
    } as unknown as ReturnType<typeof createApiClients>);
});
it('keeps a verified retained SKU through one native assignment PATCH without losing options, gifts or quantity', async () => {
    const result = await keepRetainedCartItem(new RouterContextProvider(), 'line');
    expect(result.productItems?.[0]).toMatchObject({
        itemId: 'line',
        productId: 'milk',
        quantity: 2,
        inventoryId: 'B',
        gift: true,
        giftMessage: 'Keep',
        optionItems: [{ optionId: 'size', optionValueId: 'large' }],
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: { quantity: 2, inventoryId: 'B' } }));
    expect(calculate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: { currency: 'GBP' } }));
    expect(getBasket).toHaveBeenCalledWith(expect.anything(), { ensureBasket: false });
});
it('does not invent stock allocation or authorize an unverified original assignment', async () => {
    availability.mockResolvedValueOnce({
        data: { data: [{ id: 'milk', inventories: [{ id: 'B', orderable: true, stockLevel: 2, ats: 2 }] }] },
    });
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_UNAVAILABLE',
    });
    vi.mocked(canResolveRetainedCartLine).mockResolvedValue(false);
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    expect(write).not.toHaveBeenCalled();
});
it('settles a lost successful Keep response by reading the current assignment without repeating the PATCH', async () => {
    write.mockImplementationOnce(() => {
        const line = basket.productItems?.[0];
        if (line) line.inventoryId = 'B';
        return Promise.reject(new Error('lost response'));
    });
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).rejects.toThrow('lost response');
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).resolves.toMatchObject({
        basketId: 'owned',
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(calculate).toHaveBeenCalledTimes(1);
});
it('rejects an observed concurrent basket edit and cancellation before writing', async () => {
    read.mockResolvedValueOnce({ data: structuredClone(basket) }).mockResolvedValueOnce({
        data: { ...structuredClone(basket), lastModified: 'changed' },
    });
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    const cancel = new AbortController();
    cancel.abort();
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line', cancel.signal)).rejects.toBeDefined();
    expect(write).not.toHaveBeenCalled();
});

it('does not assign or calculate a retained bundle rejected by authorization', async () => {
    const line = basket.productItems?.[0];
    if (!line) throw new Error('Missing retained line');
    line.bundledProductItems = [{ itemId: 'child', productId: 'child', quantity: 1, inventoryId: 'A' }];
    vi.mocked(canResolveRetainedCartLine).mockResolvedValue(false);
    await expect(keepRetainedCartItem(new RouterContextProvider(), 'line')).rejects.toMatchObject({
        code: 'CART_SUBSTITUTION_STALE',
    });
    expect(write).not.toHaveBeenCalled();
    expect(calculate).not.toHaveBeenCalled();
});

it('reduces a retained quantity and assigns B in one native PATCH with fresh calculation', async () => {
    const source = basket.productItems?.[0];
    if (!source) throw Error('Missing source');
    source.quantity = 5;
    const expectedBasket = structuredClone(basket);
    write.mockImplementation(({ body }) => {
        source.quantity = body.quantity;
        source.inventoryId = body.inventoryId;
        basket.lastModified = 'v2';
        return Promise.resolve({ data: structuredClone(basket) });
    });
    const result = await keepRetainedCartItem(new RouterContextProvider(), 'line', undefined, {
        quantity: 2,
        expectedBasket,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: { quantity: 2, inventoryId: 'B' } }));
    expect(result.productItems?.[0]).toMatchObject({ quantity: 2, inventoryId: 'B', giftMessage: 'Keep' });
    expect(result.productItems?.[1]).toMatchObject({ quantity: 1 });
    expect(calculate).toHaveBeenCalledOnce();
});
it('does not assign an intermediate reduction that still exceeds aggregate stock', async () => {
    const source = basket.productItems?.[0];
    if (!source) throw Error('Missing source');
    source.quantity = 5;
    await expect(
        keepRetainedCartItem(new RouterContextProvider(), 'line', undefined, {
            quantity: 3,
            expectedBasket: structuredClone(basket),
        })
    ).rejects.toMatchObject({ code: 'CART_SUBSTITUTION_UNAVAILABLE' });
    expect(write).not.toHaveBeenCalled();
});
it('rejects a reduction authorized against a different basket version', async () => {
    const expectedBasket = structuredClone(basket);
    basket.lastModified = 'external-change';
    await expect(
        keepRetainedCartItem(new RouterContextProvider(), 'line', undefined, { quantity: 1, expectedBasket })
    ).rejects.toMatchObject({ code: 'CART_SUBSTITUTION_STALE' });
    expect(write).not.toHaveBeenCalled();
});
