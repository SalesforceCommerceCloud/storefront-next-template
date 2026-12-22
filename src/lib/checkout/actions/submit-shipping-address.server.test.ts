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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouterContextProvider } from 'react-router';
import type { ShopperBasketsV2 } from '@/scapi';
import { action } from './submit-shipping-address.server';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';
vi.mock('@/extensions/store-locator/lib/store-cart-review/config', () => ({
    isStoreCartReviewEnabled: vi.fn(() => true),
}));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: () => ({}) }));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import {
    getBasket,
    ensureBasketId,
    // @sfdc-extension-line SFDC_EXT_MULTISHIP
    updateBasketResource,
} from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
// @sfdc-extension-line SFDC_EXT_MULTISHIP
import { assignProductsToDefaultShipment } from '@/extensions/multiship/lib/api/basket.server';
import { applyDefaultShippingMethod, fetchShippingMethodsMapForBasket } from '@/lib/checkout/loaders.server';
vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api-clients.server');
vi.mock('@/middlewares/auth.server', () => ({ getAuth: () => ({}) }));
vi.mock('@/lib/checkout/loaders.server');
vi.mock('@/lib/api/customer.server');
// @sfdc-extension-block-start SFDC_EXT_MULTISHIP
vi.mock('@/extensions/multiship/lib/actions/checkout-submit-multi-address.server', () => ({
    handleMultiShipShippingAddress: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@/extensions/multiship/lib/api/basket.server');
// @sfdc-extension-block-end SFDC_EXT_MULTISHIP
vi.mock('@/targets/action-hook.server', () => ({ ACTION_HOOK_IDS: {}, runHookSafe: vi.fn(() => Promise.resolve({})) }));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({ getTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => ({ error: vi.fn(), debug: vi.fn(), info: vi.fn() }) }));

describe('shipping address destination after fulfillment changes', () => {
    const context = {} as RouterContextProvider;
    const home = {
        firstName: 'Jane',
        lastName: 'Doe',
        address1: '123 Home St',
        city: 'San Francisco',
        stateCode: 'CA',
        postalCode: '94105',
        countryCode: 'US',
        phone: '4155551234',
    };
    const store = { ...home, address1: 'Pickup store A' };
    let basket: ShopperBasketsV2.schemas['Basket'];
    const updateAddress = vi.fn();
    const updateBilling = vi.fn();
    const form = () => {
        const data = new FormData();
        for (const [key, value] of Object.entries(home)) data.set(key, value);
        return data;
    };
    beforeEach(() => {
        vi.clearAllMocks();
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        vi.mocked(isStoreCartReviewEnabled).mockReturnValue(true);
        basket = {
            basketId: 'basket',
            billingAddress: home,
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'store-a', shippingAddress: store },
                { shipmentId: 'delivery-b' },
            ],
            productItems: [{ itemId: 'line', productId: 'p', quantity: 1, shipmentId: 'delivery-b' }],
        };
        vi.mocked(ensureBasketId).mockResolvedValue('basket');
        vi.mocked(getBasket).mockImplementation(() => Promise.resolve({ current: basket }) as never);
        // @sfdc-extension-line SFDC_EXT_MULTISHIP
        vi.mocked(assignProductsToDefaultShipment).mockImplementation((input) => Promise.resolve(input));
        vi.mocked(createApiClients).mockReturnValue({
            shopperBasketsV2: {
                updateShippingAddressForShipment: updateAddress,
                updateBillingAddressForBasket: updateBilling,
            },
        } as never);
        updateAddress.mockImplementation(({ params, body }) => {
            basket = {
                ...basket,
                shipments: basket.shipments?.map((group) =>
                    group.shipmentId === params.path.shipmentId ? { ...group, shippingAddress: body } : group
                ),
            };
            return Promise.resolve({ data: basket });
        });
        vi.mocked(fetchShippingMethodsMapForBasket).mockResolvedValue({});
        vi.mocked(applyDefaultShippingMethod).mockImplementation((_context, input) => Promise.resolve(input));
    });
    it('writes the real delivery address while preserving pickup me', async () => {
        const result = await action(form(), context);
        expect(result.status).toBe(200);
        expect(updateAddress).toHaveBeenCalledWith(
            expect.objectContaining({
                params: { path: { basketId: 'basket', shipmentId: 'delivery-b' }, query: { useAsBilling: true } },
                body: expect.objectContaining(home),
            })
        );
        // @sfdc-extension-line SFDC_EXT_MULTISHIP
        expect(assignProductsToDefaultShipment).not.toHaveBeenCalled();
        expect(updateBilling).not.toHaveBeenCalled();
    });
    it('preserves an independently selected billing address', async () => {
        basket = {
            ...basket,
            billingAddress: { ...home, address1: 'Billing office' },
            shipments: [
                { shipmentId: 'me', c_fromStoreId: 'store-a', shippingAddress: store },
                { shipmentId: 'delivery-b', shippingAddress: { ...home, address1: 'Old home' } },
            ],
        };
        await action(form(), context);
        expect(updateAddress).toHaveBeenCalledWith(
            expect.objectContaining({ params: expect.objectContaining({ query: { useAsBilling: false } }) })
        );
        expect(updateBilling).not.toHaveBeenCalled();
    });

    it('addresses surviving native bonus-only delivery groups', async () => {
        basket = {
            ...basket,
            shipments: [...(basket.shipments ?? []), { shipmentId: 'bonus-secondary' }],
            productItems: [
                ...(basket.productItems ?? []),
                {
                    itemId: 'bonus-line',
                    productId: 'bonus-product',
                    quantity: 1,
                    shipmentId: 'bonus-secondary',
                    bonusProductLineItem: true,
                },
            ],
        };
        const result = await action(form(), context);
        expect(result.status).toBe(200);
        expect(updateAddress).toHaveBeenCalledTimes(2);
        expect(updateAddress).toHaveBeenCalledWith(
            expect.objectContaining({
                params: { path: { basketId: 'basket', shipmentId: 'bonus-secondary' }, query: { useAsBilling: false } },
                body: expect.objectContaining(home),
            })
        );
        expect(applyDefaultShippingMethod).toHaveBeenCalledWith(
            context,
            expect.anything(),
            undefined,
            'bonus-secondary'
        );
        const body = await result.json();
        expect(
            body.basket.productItems.find((item: { itemId: string }) => item.itemId === 'bonus-line').shipmentId
        ).toBe('bonus-secondary');
        expect(
            body.basket.shipments.find((group: { shipmentId: string }) => group.shipmentId === 'bonus-secondary')
                .shippingAddress.address1
        ).toBe('123 Home St');
        expect(
            body.basket.shipments.find((group: { shipmentId: string }) => group.shipmentId === 'me').shippingAddress
                .address1
        ).toBe('Pickup store A');
    });
    // @sfdc-extension-block-start SFDC_EXT_MULTISHIP
    it('skips even a failing consolidation service when one occupied delivery group suffices', async () => {
        vi.mocked(assignProductsToDefaultShipment).mockRejectedValue(new Error('SCAPI unavailable'));
        const result = await action(form(), context);
        expect(result.status).toBe(200);
        expect(assignProductsToDefaultShipment).not.toHaveBeenCalled();
        expect(updateAddress).toHaveBeenCalledOnce();
    });
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    it('keeps ordinary single-address checkout working when consolidation fails after the address write', async () => {
        vi.mocked(isStoreCartReviewEnabled).mockReturnValue(false);
        basket.shipments?.push({ shipmentId: 'second' });
        basket.productItems?.push({ itemId: 'second', productId: 'p2', quantity: 1, shipmentId: 'second' });
        vi.mocked(assignProductsToDefaultShipment).mockImplementation(async () => {
            expect(updateAddress).toHaveBeenCalledOnce();
            await Promise.resolve();
            throw new Error('Consolidation failed');
        });
        const result = await action(form(), context);
        expect(result.status).toBe(200);
        expect(updateAddress).toHaveBeenCalledWith(
            expect.objectContaining({
                params: expect.objectContaining({ path: { basketId: 'basket', shipmentId: 'me' } }),
            })
        );
        expect(updateAddress).toHaveBeenCalledOnce();
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    it('does not write an address after consolidation fails', async () => {
        basket.shipments?.push({ shipmentId: 'other-delivery' });
        basket.productItems?.push({
            itemId: 'other-line',
            productId: 'other-product',
            quantity: 1,
            shipmentId: 'other-delivery',
        });
        vi.mocked(assignProductsToDefaultShipment).mockRejectedValue(new Error('Basket changed'));
        const result = await action(form(), context);
        expect(result.status).toBe(500);
        expect(updateAddress).not.toHaveBeenCalled();
        expect(updateBasketResource).not.toHaveBeenCalled();
    });
    // @sfdc-extension-block-end SFDC_EXT_MULTISHIP
    it('does not write to a pickup-only basket', async () => {
        basket = {
            ...basket,
            shipments: [{ shipmentId: 'me', c_fromStoreId: 'store-a', shippingAddress: store }],
            productItems: [{ itemId: 'line', productId: 'p', quantity: 1, shipmentId: 'me' }],
        };
        const result = await action(form(), context);
        expect(result.status).toBe(409);
        expect(updateAddress).not.toHaveBeenCalled();
    });
});
