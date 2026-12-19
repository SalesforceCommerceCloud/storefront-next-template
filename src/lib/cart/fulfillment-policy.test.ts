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

import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import english from '@/locales/en-GB/translations.json';
import french from '@/locales/fr-FR/translations.json';
import {
    getBasketFulfillmentModes,
    violatesFulfillmentPolicy,
    wouldMixFulfillment,
} from '@/lib/cart/fulfillment-policy';
import type { ShopperBasketsV2 } from '@/scapi';

const mixed: ShopperBasketsV2.schemas['Basket'] = {
    shipments: [{ shipmentId: 'collect', c_fromStoreId: 'store-A' }, { shipmentId: 'me' }],
    productItems: [
        { itemId: 'one', shipmentId: 'collect', productId: 'same-sku', quantity: 1 },
        { itemId: 'two', shipmentId: 'me', productId: 'same-sku', quantity: 2 },
    ],
};

describe('basket fulfillment policy', () => {
    it.each([undefined, true])('preserves mixed baskets for allowMixedFulfillment=%s', (setting) => {
        expect(violatesFulfillmentPolicy(mixed, setting)).toBe(false);
    });
    it('detects a mix even when duplicate SKUs are in different modes', () => {
        expect(violatesFulfillmentPolicy(mixed, false)).toBe(true);
    });
    it.each(['collect', 'me'])('supports a basket wholly assigned to %s, ignoring empty opposite shipments', (id) => {
        const basket = { ...mixed, productItems: mixed.productItems?.map((item) => ({ ...item, shipmentId: id })) };
        expect(violatesFulfillmentPolicy(basket, false)).toBe(false);
        expect(getBasketFulfillmentModes(basket).size).toBe(1);
    });
    it('supports multiple unaddressed delivery shipments', () => {
        expect(
            violatesFulfillmentPolicy({ ...mixed, shipments: [{ shipmentId: 'collect' }, { shipmentId: 'me' }] }, false)
        ).toBe(false);
    });
    it('allows an empty basket and checks other lines when moving the only line', () => {
        expect(violatesFulfillmentPolicy(undefined, false)).toBe(false);
        expect(
            wouldMixFulfillment({ ...mixed, productItems: [(mixed.productItems ?? [])[0] ?? {}] }, 'delivery', 'one')
        ).toBe(false);
        expect(wouldMixFulfillment(mixed, 'pickup', 'one')).toBe(true);
    });
});

it('uses the English fallback for the restriction when the French key is absent', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'fr-FR', fallbackLng: 'en-GB', resources: { 'en-GB': english, 'fr-FR': french } });
    expect(i18n.t('cart:mixedFulfillmentRestricted')).toBe(english.cart.mixedFulfillmentRestricted);
});
