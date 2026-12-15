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

/** @sfdc-extension-file SFDC_EXT_BOPIS */
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { prepareWholeBasketFulfillment } from './fulfillment-change.server';
import type { ShopperBasketsV2 } from '@/scapi';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { isPickupAddressSet } from '@/extensions/bopis/lib/store-utils';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<object>()),
    getConfig: vi.fn(),
}));
vi.mock('@/lib/cart/assigned-inventory.server', () => ({ assertAssignedBasketStock: vi.fn() }));
vi.mock('@/lib/cart/local-inventory.server', () => ({ assertLocalBasketStock: vi.fn() }));
const availability = vi.fn();
let basket: ShopperBasketsV2.schemas['Basket'];
const candidate = { id: 'store-B', inventoryId: 'B', fulfillmentMode: 'pickup' as const };
beforeEach(() => {
    vi.clearAllMocks();
    basket = {
        basketId: 'owned',
        currency: 'GBP',
        customerInfo: { customerId: 'shopper', email: '' },
        shipments: [{ shipmentId: 'me' }, { shipmentId: 'collect', c_fromStoreId: 'store-A' }],
        productItems: [
            {
                itemId: 'recipe',
                productId: 'recipe-sku',
                quantity: 2,
                inventoryId: 'A',
                shipmentId: 'collect',
                bundledProductItems: [
                    { itemId: 'ingredient', productId: 'shared-sku', quantity: 4, shipmentId: 'collect' },
                ],
            },
            { itemId: 'ordinary', productId: 'ordinary-sku', quantity: 1, inventoryId: 'A', shipmentId: 'collect' },
        ],
    };
    vi.mocked(getConfig).mockReturnValue({
        features: {
            shopperContext: {
                storeSelection: { confirmedChanges: { shippingMethodsByCurrency: { GBP: { pickup: 'pickup-gbp' } } } },
            },
        },
    } as never);
    vi.mocked(createApiClients).mockReturnValue({
        shopperStores: {
            getStores: vi.fn().mockResolvedValue({
                data: {
                    data: [
                        {
                            id: 'store-B',
                            inventoryId: 'B',
                            name: 'Store B',
                            address1: '1 Street',
                            city: 'City',
                            countryCode: 'GB',
                            postalCode: 'AB12CD',
                        },
                    ],
                },
            }),
        },
        shopperAvailability: { getAvailability: availability },
    } as never);
    availability.mockImplementation(({ params }) =>
        Promise.resolve({
            data: {
                data: params.query.productIds.map((id: string) => ({
                    id,
                    inventories: [{ id: 'B', orderable: true, stockLevel: 10, ats: 10 }],
                })),
            },
        })
    );
});
const prepare = () =>
    prepareWholeBasketFulfillment(new RouterContextProvider(), { basket, candidate, operationId: 'bundle-switch' });
it('moves an available recipe as one native family without changing quantities or ingredient IDs', async () => {
    const before = structuredClone(basket);
    const plan = await prepare();
    expect(plan.assignments.find((x) => x.itemId === 'recipe')).toMatchObject({ quantity: 2, inventoryId: 'B' });
    expect(plan.assignments).toHaveLength(2);
    expect(availability).toHaveBeenCalledWith({
        params: { query: { productIds: ['recipe-sku', 'shared-sku', 'ordinary-sku'], inventoryIds: ['B'] } },
    });
    expect(basket).toEqual(before);
});
it('retains the complete recipe at its original inventory if an ingredient is unavailable', async () => {
    availability.mockImplementation(({ params }) =>
        Promise.resolve({
            data: {
                data: params.query.productIds.map((id: string) => ({
                    id,
                    inventories: [
                        {
                            id: 'B',
                            orderable: id !== 'shared-sku',
                            stockLevel: id === 'shared-sku' ? 0 : 10,
                            ats: id === 'shared-sku' ? 0 : 10,
                        },
                    ],
                })),
            },
        })
    );
    const plan = await prepare();
    expect(plan.assignments.find((x) => x.itemId === 'recipe')).toMatchObject({ quantity: 2, inventoryId: 'A' });
    expect(plan.assignments.find((x) => x.itemId === 'ordinary')).toMatchObject({ inventoryId: 'B' });
    expect(plan.assignments.every((x) => x.shipmentId === plan.destinations[0].shipmentId)).toBe(true);
    expect(basket.productItems?.[0].bundledProductItems?.[0]).toMatchObject({ itemId: 'ingredient', quantity: 4 });
});
it('includes loose ingredient demand without allocating scarce stock or changing recipe quantities', async () => {
    basket.productItems?.push({
        itemId: 'loose',
        productId: 'shared-sku',
        quantity: 7,
        inventoryId: 'A',
        shipmentId: 'collect',
    });
    const plan = await prepare();
    expect(
        plan.assignments.filter((x) => ['recipe', 'loose'].includes(x.itemId)).every((x) => x.inventoryId === 'A')
    ).toBe(true);
});
it('rejects malformed ingredient stock before changing native state', async () => {
    availability.mockResolvedValue({
        data: { data: [{ id: 'shared-sku', inventories: [{ id: 'OTHER', orderable: true, stockLevel: 10 }] }] },
    });
    await expect(prepare()).rejects.toThrow('UNEXPECTED_INVENTORY_LIST');
});

it('requires a trusted reset preflight flag for payment baskets and performs no payment write itself', async () => {
    basket.paymentInstruments = [{ paymentInstrumentId: 'card', paymentMethodId: 'CREDIT_CARD' }];
    await expect(prepare()).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    const plan = await prepareWholeBasketFulfillment(new RouterContextProvider(), {
        basket,
        candidate,
        operationId: 'card-reset',
        allowPaymentReset: true,
    });
    expect(plan.basket.paymentInstruments).toEqual(basket.paymentInstruments);
    expect(plan.assignments).toHaveLength(2);
});

// @sfdc-extension-block-start SFDC_EXT_BOPIS
it('prepares the same pickup address checkout recognizes, avoiding a second address mutation', async () => {
    const plan = await prepare();
    expect(
        isPickupAddressSet(plan.destinations[0].shippingAddress, {
            id: 'store-B',
            name: 'Store B',
            address1: '1 Street',
            city: 'City',
            countryCode: 'GB',
            postalCode: 'AB12CD',
        })
    ).toBe(true);
});
// @sfdc-extension-block-end SFDC_EXT_BOPIS

it.each([
    'pickup',
    'delivery',
] as const)('classifies unsupported multiple delivery groups before a %s switch without writes', async (fulfillmentMode) => {
    const multiple = {
        ...basket,
        shipments: [{ shipmentId: 'a' }, { shipmentId: 'b' }],
        productItems: [
            { itemId: 'one', productId: 'sku', quantity: 1, shipmentId: 'a' },
            { itemId: 'two', productId: 'sku', quantity: 1, shipmentId: 'b' },
        ],
    };
    await expect(
        prepareWholeBasketFulfillment(new RouterContextProvider(), {
            basket: multiple,
            candidate: { ...candidate, fulfillmentMode },
        })
    ).rejects.toMatchObject({ code: 'STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS', status: 409 });
    expect(availability).not.toHaveBeenCalled();
});
it('passes cancellation to explicit candidate inventory reads', async () => {
    const { signal } = new AbortController();
    await prepareWholeBasketFulfillment(new RouterContextProvider(), { basket, candidate, signal });
    expect(availability).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
