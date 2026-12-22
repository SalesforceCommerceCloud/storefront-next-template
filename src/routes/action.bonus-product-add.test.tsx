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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { action } from './action.bonus-product-add';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { createActionArgs } from '@/lib/test-utils';
import { createFormDataRequest } from '@/test-utils/request-helpers';
import type { ShopperBasketsV2 } from '@/scapi';

vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api-clients.server');
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/product/local-inventory.server', async (original) => ({
    ...(await original<typeof import('@/lib/product/local-inventory.server')>()),
    getLocalInventoryContext: vi.fn(),
}));
vi.mock('@/lib/cart/local-inventory.server', () => ({ assertLocalBasketStock: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

type Basket = ShopperBasketsV2.schemas['Basket'];
let basket: Basket & { productItems: NonNullable<Basket['productItems']> };
const api = { addItemToBasket: vi.fn(), updateItemInBasket: vi.fn(), getBasket: vi.fn() };
const selection = { productId: 'gift', quantity: 1, bonusDiscountLineItemId: 'slot', promotionId: 'promotion' };
const gift = { ...selection, itemId: 'native-gift', bonusProductLineItem: true, shipmentId: 'collect' };
const submit = (items = [selection]) =>
    action(
        createActionArgs(
            createFormDataRequest('http://localhost/action/bonus-product-add', 'POST', {
                bonusItems: JSON.stringify(items),
            }),
            {} as never,
            { pattern: '/action/bonus-product-add' }
        )
    );

beforeEach(() => {
    vi.clearAllMocks();
    api.getBasket.mockRejectedValue(new Error('Readback unavailable'));
    basket = {
        basketId: 'basket',
        shipments: [{ shipmentId: 'me' }, { shipmentId: 'collect', c_fromStoreId: 'store' }],
        productItems: [
            { itemId: 'ordinary', productId: 'sku', quantity: 12, shipmentId: 'collect', inventoryId: 'stock' },
        ],
        bonusDiscountLineItems: [{ id: 'slot', promotionId: 'promotion', maxBonusItems: 1 }],
    };
    vi.mocked(getConfig).mockReturnValue({ pages: { cart: { allowMixedFulfillment: false } } } as never);
    vi.mocked(getLocalInventoryContext).mockReturnValue({ storeId: 'store', inventoryId: 'stock' });
    vi.mocked(getBasket).mockImplementation(() => Promise.resolve({ current: basket } as never));
    vi.mocked(createApiClients).mockReturnValue({ shopperBasketsV2: api } as never);
    api.addItemToBasket.mockImplementation(() =>
        Promise.resolve({ data: { ...basket, productItems: [...(basket.productItems ?? []), gift] } })
    );
    api.updateItemInBasket.mockImplementation(() =>
        Promise.resolve({
            data: { ...basket, productItems: [...(basket.productItems ?? []), { ...gift, inventoryId: 'stock' }] },
        })
    );
});

describe('selected native gift fulfillment', () => {
    it('uses the existing collection recipient and assigns only the new gift inventory', async () => {
        const result = await submit();
        expect(result.data.success).toBe(true);
        expect(api.addItemToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'basket' } },
            body: [
                {
                    productId: 'gift',
                    quantity: 1,
                    bonusDiscountLineItemId: 'slot',
                    inventoryId: 'stock',
                    shipmentId: 'collect',
                },
            ],
        });
        expect(api.updateItemInBasket).toHaveBeenCalledExactlyOnceWith({
            params: { path: { basketId: 'basket', itemId: 'native-gift' } },
            body: { quantity: 1, inventoryId: 'stock' },
        });
        expect(assertLocalBasketStock).toHaveBeenCalledBefore(api.addItemToBasket);
        expect(updateBasketResource).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                productItems: expect.arrayContaining([
                    expect.objectContaining({ itemId: 'native-gift', inventoryId: 'stock' }),
                ]),
            })
        );
    });

    it('uses an occupied non-default delivery recipient after a whole-basket mode switch', async () => {
        basket.shipments = [{ shipmentId: 'me' }, { shipmentId: 'delivery-after-switch' }];
        basket.productItems[0].shipmentId = 'delivery-after-switch';
        await submit();
        expect(api.addItemToBasket.mock.calls[0][0].body[0].shipmentId).toBe('delivery-after-switch');
    });

    it.each([
        true,
        undefined,
    ])('keeps the existing default recipient behavior when mixed fulfillment is %s', async (allowMixedFulfillment) => {
        vi.mocked(getConfig).mockReturnValue({ pages: { cart: { allowMixedFulfillment } } } as never);
        await submit();
        expect(api.addItemToBasket.mock.calls[0][0].body[0]).not.toHaveProperty('shipmentId');
    });

    it('avoids a second write when Commerce preserves the requested inventory', async () => {
        api.addItemToBasket.mockResolvedValue({
            data: { ...basket, productItems: [...basket.productItems, { ...gift, inventoryId: 'stock' }] },
        });
        await submit();
        expect(api.updateItemInBasket).not.toHaveBeenCalled();
    });

    it('does not reassign a previously selected gift with unchanged quantity', async () => {
        basket.productItems.push(gift);
        api.addItemToBasket.mockResolvedValue({ data: basket });
        await submit();
        expect(api.updateItemInBasket).not.toHaveBeenCalled();
    });

    it('preserves native entitlement ownership validation before writing', async () => {
        const result = await submit([{ ...selection, promotionId: 'another-promotion' }]);
        expect(result.init?.status).toBe(400);
        expect(api.addItemToBasket).not.toHaveBeenCalled();
    });

    it('returns fresh native display state when gift creation succeeds but inventory assignment fails', async () => {
        const observed = { ...basket, productItems: [...basket.productItems, gift] };
        api.updateItemInBasket.mockRejectedValue(new Error('Assignment failed'));
        api.getBasket.mockResolvedValue({ data: observed });
        const result = await submit();
        expect(result.data).toMatchObject({ success: false, basketRefreshed: true, basket: observed });
        expect(result.init?.status).toBe(500);
        expect(api.addItemToBasket).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).toHaveBeenCalledWith(expect.anything(), observed);
    });

    it('does not retry gift creation or publish an assigned basket when the native assignment fails', async () => {
        api.updateItemInBasket.mockRejectedValue(new Error('Native inventory assignment failed'));
        const result = await submit();
        expect(result.data.success).toBe(false);
        expect(api.addItemToBasket).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).not.toHaveBeenCalled();
        expect(basket.productItems).toHaveLength(1);
    });
});
