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
import { stableHash } from '@/lib/stable-hash.server';
import { RouterContextProvider } from 'react-router';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import baseConfig from '@/config/server';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api-clients.server');
// @sfdc-extension-block-start SFDC_EXT_MULTISHIP
vi.mock('@/extensions/multiship/lib/actions/checkout-submit-multi-options.server', () => ({
    handleMultiShipShippingOptions: vi.fn(() => Promise.resolve(null)),
}));
// @sfdc-extension-block-end SFDC_EXT_MULTISHIP
vi.mock('@/targets/action-hook.server', () => ({ ACTION_HOOK_IDS: {}, runHookSafe: vi.fn(() => Promise.resolve({})) }));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({ getTranslation: () => ({ t: (key: string) => key }) }));
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));
beforeEach(() => vi.clearAllMocks());
import type { ShopperBasketsV2 } from '@/scapi';
import { action, mergeShippingOptionsBasketPreservingCustomerInfo } from './submit-shipping-options.server';

describe('mergeShippingOptionsBasketPreservingCustomerInfo', () => {
    it('uses the full updated basket while preserving current customer identity', () => {
        const currentBasket: ShopperBasketsV2.schemas['Basket'] = {
            basketId: 'current-basket',
            lastModified: '2026-07-10T20:00:00.000Z',
            customerInfo: {
                customerId: 'customer-1',
                customerName: 'Current Customer',
                email: 'shopper@example.com',
                c_loyaltyTier: 'silver',
            },
            adjustedShippingTotalTax: 1.5,
            orderPriceAdjustments: [{ priceAdjustmentId: 'stale-adjustment' }],
            shippingTotalTax: 2,
            c_deliveryEstimate: 'stale',
        };
        const updatedBasket: ShopperBasketsV2.schemas['Basket'] = {
            basketId: 'current-basket',
            lastModified: '2026-07-10T20:01:00.000Z',
            customerInfo: {
                customerId: 'response-customer',
                customerName: 'Updated Customer',
                customerNo: '000042',
                c_loyaltyTier: 'gold',
            } as unknown as ShopperBasketsV2.schemas['CustomerInfo'],
            adjustedShippingTotalTax: 0,
            orderTotal: 0,
            orderPriceAdjustments: [],
            shippingTotalTax: 0,
            c_deliveryEstimate: null,
            c_shippingResponse: {
                carrier: 'express',
                serviceLevels: ['next-day'],
            },
        };

        const mergedBasket = mergeShippingOptionsBasketPreservingCustomerInfo(currentBasket, updatedBasket);

        expect(mergedBasket).toEqual({
            ...updatedBasket,
            customerInfo: {
                ...currentBasket.customerInfo,
                ...updatedBasket.customerInfo,
                customerId: 'customer-1',
                email: 'shopper@example.com',
            },
        });
    });

    it('restores current customer info when the updated basket omits it', () => {
        const currentBasket: ShopperBasketsV2.schemas['Basket'] = {
            basketId: 'current-basket',
            customerInfo: {
                customerId: 'customer-1',
                email: 'shopper@example.com',
            },
        };
        const updatedBasket: ShopperBasketsV2.schemas['Basket'] = {
            basketId: 'current-basket',
            lastModified: '2026-07-10T20:01:00.000Z',
            orderTotal: 25,
        };

        const mergedBasket = mergeShippingOptionsBasketPreservingCustomerInfo(currentBasket, updatedBasket);

        expect(mergedBasket).toEqual({
            ...updatedBasket,
            customerInfo: currentBasket.customerInfo,
        });
    });
});

describe('shipping method continuation after a native delivery-group move', () => {
    const updateMethod = vi.fn();
    const getMethods = vi.fn();
    const context = new RouterContextProvider();
    let basket: ShopperBasketsV2.schemas['Basket'];
    const submit = (method = 'express') => {
        const form = new FormData();
        form.set('shippingMethodId', method);
        return action(form, context);
    };
    beforeEach(() => {
        vi.clearAllMocks();
        context.set(appConfigContext, baseConfig.app);
        basket = {
            basketId: 'basket',
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'store-a' },
                {
                    shipmentId: 'delivery-b',
                    shippingAddress: { address1: 'Home', city: 'London', postalCode: 'SW1A 1AA', countryCode: 'GB' },
                },
            ],
            productItems: [{ itemId: 'regular', productId: 'p', quantity: 1, shipmentId: 'delivery-b' }],
        };
        vi.mocked(getBasket).mockImplementation(() => Promise.resolve({ current: basket }) as never);
        vi.mocked(createApiClients).mockReturnValue({
            shopperBasketsV2: {
                updateShippingMethodForShipment: updateMethod,
                getShippingMethodsForShipment: getMethods,
            },
        } as never);
        updateMethod.mockImplementation(() => Promise.resolve({ data: basket }));
        getMethods.mockResolvedValue({ data: { applicableShippingMethods: [{ id: 'express' }] } });
    });
    it('writes the selected method to the occupied delivery group and leaves pickup me unchanged', async () => {
        const result = await submit();
        expect(result.status).toBe(200);
        expect(updateMethod).toHaveBeenCalledExactlyOnceWith({
            params: { path: { basketId: 'basket', shipmentId: 'delivery-b' } },
            body: { id: 'express' },
        });
        expect(updateBasketResource).toHaveBeenCalledWith(context, basket);
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it.each([
        'GBP',
        'USD',
    ])('rejects the configured %s collection method before writing to a delivery basket', async (currency) => {
        const pickup = `grocery-pickup-${currency.toLowerCase()}`;
        context.set(appConfigContext, {
            ...baseConfig.app,
            pages: { ...baseConfig.app.pages, cart: { ...baseConfig.app.pages.cart, allowMixedFulfillment: false } },
            features: {
                ...baseConfig.app.features,
                localInventory: { enabled: true },
                storeEntry: { enabled: true, fulfillmentModes: ['delivery', 'pickup'] },
                shopperContext: {
                    ...baseConfig.app.features.shopperContext,
                    enabled: true,
                    storeSelectionEnabled: true,
                    storeSelection: {
                        qualifierKeys: [],
                        storesBySite: {},
                        cleanup: false,
                        confirmedChanges: {
                            strategy: 'sequential',
                            shippingMethodsByCurrency: { [currency]: { pickup, delivery: 'express' } },
                        },
                    },
                },
            },
        });
        basket.currency = currency;
        getMethods.mockResolvedValue({
            data: {
                applicableShippingMethods: [
                    { id: pickup, price: 0 },
                    { id: 'express', price: 4.99 },
                ],
            },
        });

        const response = await submit(pickup);
        expect(response.status).toBe(409);
        expect(updateMethod).not.toHaveBeenCalled();
        expect(updateBasketResource).not.toHaveBeenCalled();

        expect((await submit('express')).status).toBe(200);
        expect(updateMethod).toHaveBeenCalledExactlyOnceWith({
            params: { path: { basketId: 'basket', shipmentId: 'delivery-b' } },
            body: { id: 'express' },
        });
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    it('selects the ordinary delivery group when native bonus roots retain the same recipient', async () => {
        basket = {
            ...basket,
            shipments: [
                ...(basket.shipments ?? []),
                { shipmentId: 'bonus-group', shippingAddress: basket.shipments?.[1].shippingAddress },
            ],
            productItems: [
                ...(basket.productItems ?? []),
                {
                    itemId: 'bonus',
                    productId: 'gift',
                    quantity: 1,
                    shipmentId: 'bonus-group',
                    bonusProductLineItem: true,
                },
            ],
        };
        const result = await submit();
        expect(result.status).toBe(200);
        expect(updateMethod).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'basket', shipmentId: 'delivery-b' } } })
        );
        expect(updateMethod).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'basket', shipmentId: 'bonus-group' } } })
        );
        expect(getMethods).toHaveBeenCalledTimes(2);
    });
    it('requires multi-address selection for distinct delivery recipients', async () => {
        basket = {
            ...basket,
            shipments: [
                ...(basket.shipments ?? []),
                {
                    shipmentId: 'other',
                    shippingAddress: {
                        address1: 'Other home',
                        city: 'London',
                        postalCode: 'SW1A 2AA',
                        countryCode: 'GB',
                    },
                },
            ],
            productItems: [
                ...(basket.productItems ?? []),
                { itemId: 'other-line', productId: 'q', quantity: 1, shipmentId: 'other' },
            ],
        };
        const result = await submit();
        expect(result.status).toBe(409);
        expect(updateMethod).not.toHaveBeenCalled();
    });
    it('checks every same-recipient group before writing a method that one group cannot use', async () => {
        basket = {
            ...basket,
            shipments: [
                ...(basket.shipments ?? []),
                { shipmentId: 'bonus-group', shippingAddress: basket.shipments?.[1].shippingAddress },
            ],
            productItems: [
                ...(basket.productItems ?? []),
                {
                    itemId: 'bonus',
                    productId: 'gift',
                    quantity: 1,
                    shipmentId: 'bonus-group',
                    bonusProductLineItem: true,
                },
            ],
        };
        getMethods.mockImplementation(({ params }) =>
            Promise.resolve({
                data: {
                    applicableShippingMethods: [
                        { id: params.path.shipmentId === 'bonus-group' ? 'standard' : 'express' },
                    ],
                },
            })
        );
        const result = await submit();
        expect(result.status).toBe(409);
        expect(getMethods).toHaveBeenCalledTimes(2);
        expect(updateMethod).not.toHaveBeenCalled();
    });
    it('rejects a pickup method offered by SCAPI for an occupied delivery group', async () => {
        getMethods.mockResolvedValue({
            data: { applicableShippingMethods: [{ id: 'express', c_storePickupEnabled: true }] },
        });
        const result = await submit();
        expect(result.status).toBe(409);
        expect(updateMethod).not.toHaveBeenCalled();
    });
});

it.each([
    false,
    true,
])('attributes same-recipient shipping writes when only phone differs (partial failure=%s)', async (failSecond) => {
    const address = {
        firstName: 'Jane',
        lastName: 'Doe',
        address1: '1 Main Street',
        city: 'London',
        postalCode: 'SW1A 1AA',
        countryCode: 'GB',
    };
    const basket: ShopperBasketsV2.schemas['Basket'] = {
        basketId: 'owned',
        customerInfo: { customerId: 'shopper', email: 'shopper@example.test' },
        shipments: [
            { shipmentId: 'gift', shippingAddress: { ...address, phone: '111' } },
            { shipmentId: 'ordinary', shippingAddress: { ...address, phone: '222' } },
        ],
        productItems: [{ shipmentId: 'gift', bonusProductLineItem: true }, { shipmentId: 'ordinary' }],
    };
    vi.mocked(getBasket).mockResolvedValue({ current: basket, snapshot: null, hydrated: true });
    const getShippingMethodsForShipment = vi.fn(() =>
        Promise.resolve({ data: { applicableShippingMethods: [{ id: 'delivery' }] } })
    );
    const updateShippingMethodForShipment = vi.fn(
        ({ params, body }: { params: { path: { shipmentId?: string } }; body: { id: string } }) => {
            if (failSecond && params.path.shipmentId === 'ordinary') throw new Error('Method update failed');
            const group = basket.shipments?.find((item) => item.shipmentId === params.path.shipmentId);
            if (!group) throw new Error('Unexpected shipment');
            group.shippingMethod = { id: body.id };
            return Promise.resolve({ data: structuredClone(basket) });
        }
    );
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getShippingMethodsForShipment, updateShippingMethodForShipment },
    } as unknown as ReturnType<typeof createApiClients>);
    const form = new FormData();
    form.set('shippingMethodId', 'delivery');
    const context = new RouterContextProvider();
    context.set(appConfigContext, baseConfig.app);
    const response = await action(form, context);
    if (failSecond) {
        expect(response.status).toBe(500);
        expect(logger.error).toHaveBeenCalledWith(
            'SubmitShippingOptions: failed',
            expect.objectContaining({
                actor: stableHash('shopper'),
                action: 'basket.shipping-method.update',
                outcome: 'failure',
                targetShipmentCount: 2,
                updatedShipmentIds: ['gift'],
                completedCount: 1,
            })
        );
        expect(logger.info).not.toHaveBeenCalled();
        return;
    }
    expect(response.status).toBe(200);
    expect(logger.info).toHaveBeenCalledWith(
        'SubmitShippingOptions: succeeded',
        expect.objectContaining({
            actor: stableHash('shopper'),
            action: 'basket.shipping-method.update',
            outcome: 'success',
            updatedShipmentIds: ['gift', 'ordinary'],
            completedCount: 2,
        })
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('shopper');

    expect(updateShippingMethodForShipment.mock.calls.map(([request]) => request.params.path.shipmentId)).toEqual([
        'gift',
        'ordinary',
    ]);
    expect(
        (await response.json()).basket.shipments.every(
            (group: { shippingMethod?: { id: string } }) => group.shippingMethod?.id === 'delivery'
        )
    ).toBe(true);
});
