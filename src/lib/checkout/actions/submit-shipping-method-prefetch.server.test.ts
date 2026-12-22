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
import type { ShopperBasketsV2 } from '@/scapi';
import { action } from './submit-shipping-address.server';
import { ensureBasketId, getBasket } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { applyDefaultShippingMethod, fetchShippingMethodsMapForBasket } from '@/lib/checkout/loaders.server';
// @sfdc-extension-line SFDC_EXT_MULTISHIP
import { assignProductsToDefaultShipment } from '@/extensions/multiship/lib/api/basket.server';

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

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
vi.mock('@/extensions/store-locator/lib/store-cart-review/config', () => ({ isStoreCartReviewEnabled: () => false }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: () => ({}) }));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

describe('shipping address method prefetch', () => {
    const context = new RouterContextProvider();
    const address = {
        firstName: 'Jane',
        lastName: 'Doe',
        address1: '123 Home St',
        city: 'San Francisco',
        stateCode: 'CA',
        postalCode: '94105',
        countryCode: 'US',
        phone: '4155551234',
    };
    const methods = [{ id: 'delivery-standard', name: 'Standard', price: 5 }];
    let basket: ShopperBasketsV2.schemas['Basket'];

    beforeEach(() => {
        vi.clearAllMocks();
        basket = {
            basketId: 'basket',
            billingAddress: address,
            shipments: [
                { shipmentId: 'me' },
                { shipmentId: 'delivery', shippingAddress: address, shippingMethod: methods[0] },
            ],
            productItems: [{ itemId: 'line', productId: 'product', quantity: 1, shipmentId: 'delivery' }],
        };
        vi.mocked(ensureBasketId).mockResolvedValue('basket');
        vi.mocked(getBasket).mockImplementation(() => Promise.resolve({ current: basket }) as never);
        vi.mocked(createApiClients).mockReturnValue({
            shopperBasketsV2: {
                updateShippingAddressForShipment: vi.fn(() => Promise.resolve({ data: basket })),
            },
        } as never);
        // @sfdc-extension-line SFDC_EXT_MULTISHIP
        vi.mocked(assignProductsToDefaultShipment).mockImplementation((input) => Promise.resolve(input));
        vi.mocked(fetchShippingMethodsMapForBasket).mockResolvedValue({
            me: { applicableShippingMethods: [{ id: 'wrong-method', name: 'Wrong method', price: 0 }] },
            delivery: { applicableShippingMethods: methods },
        });
        vi.mocked(applyDefaultShippingMethod).mockImplementation((_context, input) => Promise.resolve(input));
    });

    it('pairs the occupied delivery shipment with its own prefetched methods, ignoring the empty first group', async () => {
        const form = new FormData();
        for (const [key, value] of Object.entries(address)) form.set(key, value);

        const response = await action(form, context);

        expect(response.status).toBe(200);
        expect(applyDefaultShippingMethod).toHaveBeenCalledExactlyOnceWith(context, basket, methods, 'delivery');
    });
});
