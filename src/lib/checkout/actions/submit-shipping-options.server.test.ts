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
import { getBasket } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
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

vi.mock('@/middlewares/basket.server', () => ({ getBasket: vi.fn(), updateBasketResource: vi.fn() }));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({ getTranslation: () => ({ t: (key: string) => key }) }));
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => logger }));
beforeEach(() => vi.clearAllMocks());
// @sfdc-extension-block-start SFDC_EXT_MULTISHIP
vi.mock('@/extensions/multiship/lib/actions/checkout-submit-multi-options.server', () => ({
    handleMultiShipShippingOptions: vi.fn(() => Promise.resolve(null)),
}));
// @sfdc-extension-block-end SFDC_EXT_MULTISHIP
vi.mock('@/targets/action-hook.server', async (original) => ({
    ...(await original<typeof import('@/targets/action-hook.server')>()),
    runHookSafe: vi.fn(() => Promise.resolve({})),
}));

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
    const response = await action(form, new RouterContextProvider());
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
