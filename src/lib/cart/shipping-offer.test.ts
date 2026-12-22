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
import { describe, expect, test } from 'vitest';
import type { ShopperBasketsV2 } from '@/scapi';
import { getShippingOffer } from './shipping-offer';

// Based on the Shopper Baskets v2 BasketGetWithShippingApproachingDiscount example.
const example = {
    currency: 'USD',
    productItems: [{ itemId: 'umbrella', shipmentId: 'me' }],
    shipments: [{ shipmentId: 'me', shippingMethod: { id: '001', price: 15.99 }, shippingTotal: 15.99 }],
    approachingDiscounts: [
        {
            type: 'shipping',
            shipmentId: 'me',
            conditionThreshold: 750,
            merchandiseTotal: 599.97,
            discount: { type: 'amount', amount: 15.99 },
            promotionLink: { promotionId: 'freeship750' },
            shippingMethods: [
                { id: '001', price: 15.99 },
                { id: '002', price: 20.99 },
            ],
        },
    ],
} as ShopperBasketsV2.schemas['Basket'];

describe('native shipping offer', () => {
    test('recognizes an amount discount covering the selected Ground charge', () => {
        expect(getShippingOffer(example)).toEqual({ kind: 'approaching', threshold: 750, amount: 599.97 });
    });

    test('shows an approaching native free-shipping offer for a valid coupon below its threshold', () => {
        const couponOffer = {
            ...example,
            couponItems: [{ code: 'GNSHIP', valid: true, statusCode: 'no_applicable_promotion' }],
            shipments: [
                {
                    shipmentId: 'me',
                    shippingMethod: { id: '001', price: 15.99, shippingPromotions: [{ promotionId: 'freeship750' }] },
                    shippingTotal: 15.99,
                },
            ],
            approachingDiscounts: [
                {
                    ...example.approachingDiscounts?.[0],
                    discount: { type: 'free' },
                    shippingMethods: [{ id: '001' }],
                },
            ],
        } as ShopperBasketsV2.schemas['Basket'];
        expect(getShippingOffer(couponOffer)).toEqual({ kind: 'approaching', threshold: 750, amount: 599.97 });
    });

    test('does not promise free shipping when Express costs more than the discount', () => {
        const express = {
            ...example,
            shipments: [{ shipmentId: 'me', shippingMethod: { id: '002', price: 20.99 }, shippingTotal: 20.99 }],
        };
        expect(getShippingOffer(express)).toBeUndefined();
    });

    test('does not infer a free shipment when the current charge is unknown or differs', () => {
        expect(
            getShippingOffer({ ...example, shipments: [{ shipmentId: 'me', shippingMethod: { id: '001' } }] })
        ).toBeUndefined();
        expect(
            getShippingOffer({
                ...example,
                shipments: [{ shipmentId: 'me', shippingMethod: { id: '001', price: 15.99 }, shippingTotal: 20.99 }],
            })
        ).toBeUndefined();
    });

    test('recognizes an applied amount promotion only when the original shipping charge is fully covered', () => {
        const applied = {
            ...example,
            shipments: [{ shipmentId: 'me', shippingMethod: { id: '001', price: 15.99 }, shippingTotal: 0 }],
            approachingDiscounts: [],
            shippingItems: [
                {
                    shipmentId: 'me',
                    basePrice: 15.99,
                    priceAfterItemDiscount: 0,
                    priceAdjustments: [
                        {
                            promotionId: 'freeship750',
                            custom: false,
                            manual: false,
                            appliedDiscount: { type: 'amount', amount: 15.99 },
                        },
                    ],
                },
            ],
        } as ShopperBasketsV2.schemas['Basket'];
        expect(getShippingOffer(applied)).toEqual({ kind: 'applied' });
        const shippingItem = applied.shippingItems?.[0];
        if (!shippingItem) throw new Error('Missing shipping fixture');
        expect(
            getShippingOffer({ ...applied, shippingItems: [{ ...shippingItem, basePrice: undefined }] })
        ).toBeUndefined();
    });
});
