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
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { ShopperBasketsV2 } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getBasket } from '@/middlewares/basket.server';
import { applyFulfillmentAssignments } from '@/lib/cart/fulfillment-change.server';
import { assertAssignedBasketStock } from '@/lib/cart/assigned-inventory.server';
// @sfdc-extension-line SFDC_EXT_MULTISHIP
import { assignProductsToDefaultShipment } from '@/extensions/multiship/lib/api/basket.server';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { action } from '@/extensions/bopis/routes/action.cart-pickup-store-update';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { getStoreInventoryId } from '@/extensions/bopis/lib/api/stores.server';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
import { fetchProductsByIds } from '@/lib/api/products.server';

vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: () => ({ customerId: 'shopper', usid: 'session' }) }));
vi.mock('@/middlewares/basket.server', () => ({ getBasket: vi.fn(), updateBasketResource: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<object>()),
    getConfig: vi.fn(),
}));
// @sfdc-extension-line SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/lib/api/pickup-destination.server', () => ({ preparePickupDestination: vi.fn() }));
// @sfdc-extension-line SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/lib/api/stores.server', () => ({ getStoreInventoryId: vi.fn() }));
vi.mock('@/lib/api/products.server', () => ({ fetchProductsByIds: vi.fn() }));

type Basket = ShopperBasketsV2.schemas['Basket'];
let basket: Basket;
let context: RouterContextProvider;
let siteATS: number;
let sitePhysical: number;
let storeStock: number;
const snapshot = () => ({ data: structuredClone(basket) });
const updateItems = vi.fn(({ body }) => {
    for (const move of body)
        Object.assign(basket.productItems?.find((line) => line.itemId === move.itemId) ?? {}, move);
    return Promise.resolve(snapshot());
});
const updateGift = vi.fn(({ params, body }) => {
    Object.assign(basket.productItems?.find((line) => line.itemId === params.path.itemId) ?? {}, body);
    return Promise.resolve(snapshot());
});
const calculate = vi.fn(() => Promise.resolve(snapshot()));
const products = vi.fn(({ params }) =>
    Promise.resolve({
        data: {
            data: params.query.ids.map((id: string) => ({
                id,
                inventory: { id: 'site', ats: siteATS, stockLevel: sitePhysical, orderable: true, backorderable: true },
            })),
        },
    })
);
beforeEach(() => {
    vi.clearAllMocks();
    siteATS = 10;
    sitePhysical = 0;
    storeStock = 10;
    context = new RouterContextProvider();
    context.set(siteContext, { site: { id: 'site' }, currency: 'GBP' } as never);
    basket = {
        basketId: 'own',
        currency: 'GBP',
        customerInfo: { customerId: 'shopper', email: '' },
        shipments: [{ shipmentId: 'me' }, { shipmentId: 'second' }, { shipmentId: 'pickup', c_fromStoreId: 'A' }],
        productItems: [{ itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'pickup', inventoryId: 'A' }],
    };
    vi.mocked(getConfig).mockReturnValue({
        features: { localInventory: { enabled: false }, shopperContext: {} },
        pages: { cart: { allowMixedFulfillment: true } },
    } as never);
    vi.mocked(getBasket).mockImplementation(() => Promise.resolve({ current: structuredClone(basket) } as never));
    vi.mocked(createApiClients).mockReturnValue({
        shopperProducts: { getProducts: products },
        shopperAvailability: {
            getAvailability: vi.fn(({ params }) =>
                Promise.resolve({
                    data: {
                        data: params.query.productIds.map((id: string) => ({
                            id,
                            inventories: [
                                {
                                    id: params.query.inventoryIds[0],
                                    orderable: true,
                                    ats: params.query.inventoryIds[0] === 'site' ? siteATS : storeStock,
                                    stockLevel: params.query.inventoryIds[0] === 'site' ? sitePhysical : storeStock,
                                },
                            ],
                        })),
                    },
                })
            ),
        },
        shopperBasketsV2: {
            getBasket: vi.fn(() => Promise.resolve(snapshot())),
            updateItemsInBasket: updateItems,
            updateItemInBasket: updateGift,
            updateBasket: calculate,
            updateShipmentForBasket: vi.fn(({ params, body }) => {
                Object.assign(
                    basket.shipments?.find((shipment) => shipment.shipmentId === params.path.shipmentId) ?? {},
                    body
                );
                return Promise.resolve(snapshot());
            }),
        },
    } as never);
    // @sfdc-extension-line SFDC_EXT_BOPIS
    vi.mocked(preparePickupDestination).mockResolvedValue({ shipmentId: 'pickup', attributes: { c_fromStoreId: 'B' } });
    // @sfdc-extension-line SFDC_EXT_BOPIS
    vi.mocked(getStoreInventoryId).mockResolvedValue('B');
    vi.mocked(fetchProductsByIds).mockImplementation((_context, ids) =>
        Promise.resolve(
            ids.map((id) => ({
                id,
                inventories: [{ id: 'B', orderable: true, ats: storeStock, stockLevel: storeStock }],
            })) as never
        )
    );
});

describe('fulfillment callers with native assignment and stock helpers', () => {
    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    it('preserves store delivery inventory when the multiship caller consolidates address groups', async () => {
        basket.productItems = [
            { itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'second', inventoryId: 'A' },
        ];
        const result = await assignProductsToDefaultShipment(structuredClone(basket), context);
        expect(result.productItems?.[0]).toMatchObject({ shipmentId: 'me', inventoryId: 'A' });
        expect(updateItems.mock.calls[0][0].body[0]).not.toHaveProperty('inventoryId');
        expect(products).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it('preserves selected-store delivery inventory during consolidation with confirmed policy enabled', async () => {
        vi.mocked(getConfig).mockReturnValue({
            features: {
                localInventory: { enabled: true, inventoryListsBySite: { site: ['A'] } },
                storeEntry: { enabled: true },
                shopperContext: {
                    enabled: true,
                    storeSelectionEnabled: true,
                    storeSelection: {
                        confirmedChanges: {
                            strategy: 'sequential',
                            shippingMethodsByCurrency: { GBP: { delivery: 'standard' } },
                        },
                    },
                },
            },
            pages: { cart: { allowMixedFulfillment: false } },
        } as never);
        context.set(selectedStoreContext, { id: 'A', inventoryId: 'A' } as never);
        basket.productItems = [
            { itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'second', inventoryId: 'A' },
        ];
        const result = await assignProductsToDefaultShipment(structuredClone(basket), context);
        expect(result.productItems?.[0]).toMatchObject({ shipmentId: 'me', inventoryId: 'A' });
        expect(updateItems.mock.calls[0][0].body[0]).not.toHaveProperty('inventoryId');
        expect(products).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP
    it.each([
        10, 999999,
    ])('allows native delivery ATS %s with zero physical stock on pickup-to-delivery and checkout', async (ats) => {
        siteATS = ats;
        const result = await applyFulfillmentAssignments(context, {
            basket: structuredClone(basket),
            destinations: [{ shipmentId: 'me' }],
            assignments: [{ itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'me' }],
        });
        expect(result).toMatchObject({
            calculation: 'verified',
            basket: {
                productItems: [expect.objectContaining({ shipmentId: 'me', inventoryId: 'site' })],
            },
        });
        await expect(assertAssignedBasketStock(context, result.basket, undefined)).resolves.toBeUndefined();
    });
    it('still requires physical store stock for pickup even when its ID equals the site list', async () => {
        storeStock = 0;
        if (basket.productItems?.[0]) basket.productItems[0].inventoryId = 'site';
        await expect(assertAssignedBasketStock(context, basket, undefined)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
    });
    it('uses proposed pickup group metadata before creating a new destination whose list is also the site default', async () => {
        await expect(
            applyFulfillmentAssignments(context, {
                basket: structuredClone(basket),
                destinations: [{ shipmentId: 'new-pickup', create: true, attributes: { c_fromStoreId: 'B' } }],
                assignments: [
                    { itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'new-pickup', inventoryId: 'site' },
                ],
            })
        ).rejects.toMatchObject({ code: 'LOCAL_STOCK_UNAVAILABLE' });
        expect(updateItems).not.toHaveBeenCalled();
        expect(calculate).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it('forwards proposed pickup modes through the legacy local-inventory guard', async () => {
        vi.mocked(getConfig).mockReturnValue({
            features: { localInventory: { enabled: true, inventoryListsBySite: { site: ['A'] } }, shopperContext: {} },
            pages: { cart: { allowMixedFulfillment: true } },
        } as never);
        context.set(selectedStoreContext, { id: 'A', inventoryId: 'A' } as never);
        await expect(
            applyFulfillmentAssignments(context, {
                basket: structuredClone(basket),
                destinations: [{ shipmentId: 'new-pickup', create: true, attributes: { c_fromStoreId: 'B' } }],
                assignments: [
                    { itemId: 'paid', productId: 'sku', quantity: 2, shipmentId: 'new-pickup', inventoryId: 'site' },
                ],
            })
        ).rejects.toMatchObject({ code: 'STORE_CHANGE_CONFIRMATION_REQUIRED' });
        expect(updateItems).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    it('moves native promotional gifts with the pickup group and preserves other groups', async () => {
        basket.productItems?.push(
            {
                itemId: 'gift',
                productId: 'gift-sku',
                quantity: 1,
                shipmentId: 'pickup',
                inventoryId: 'A',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'promo',
            },
            { itemId: 'delivery', productId: 'delivery-sku', quantity: 1, shipmentId: 'me', inventoryId: 'site' },
            {
                itemId: 'delivery-gift',
                productId: 'other-gift',
                quantity: 1,
                shipmentId: 'me',
                inventoryId: 'site',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'other-promo',
            }
        );
        basket.bonusDiscountLineItems = [
            { id: 'promo', maxBonusItems: 1 },
            { id: 'other-promo', maxBonusItems: 1 },
        ];
        const before = structuredClone(basket);
        const form = new FormData();
        form.set('storeId', 'B');
        form.set('inventoryId', 'B');
        const response = await action({
            request: new Request('http://example.test/action/cart-pickup-store-update', {
                method: 'PATCH',
                body: form,
            }),
            context,
        } as never);
        expect(response.data.success).toBe(true);
        expect(basket.productItems?.find((line) => line.itemId === 'gift')).toMatchObject({
            shipmentId: 'pickup',
            inventoryId: 'B',
            bonusDiscountLineItemId: 'promo',
        });
        expect(basket.productItems?.filter((line) => line.shipmentId === 'me')).toEqual(
            before.productItems?.filter((line) => line.shipmentId === 'me')
        );
        expect(updateItems.mock.calls[0][0].body.map((line: { itemId: string }) => line.itemId)).toEqual(['paid']);
        expect(updateGift).toHaveBeenCalledOnce();
        expect(basket.bonusDiscountLineItems).toEqual(before.bonusDiscountLineItems);
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
});
