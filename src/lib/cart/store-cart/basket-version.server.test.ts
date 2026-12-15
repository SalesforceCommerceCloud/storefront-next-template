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
import type { ShopperBasketsV2 } from '@/scapi';
import { nativeCartContentVersion } from '@/lib/cart/store-cart/basket-version.server';

type Basket = ShopperBasketsV2.schemas['Basket'];
const basket = {
    basketId: 'basket',
    currency: 'GBP',
    customerInfo: { customerId: 'shopper', email: 'shopper@example.invalid' },
    productItems: [
        {
            itemId: 'line',
            productId: 'bread',
            quantity: 2,
            shipmentId: 'pickup',
            optionItems: [{ optionId: 'size', optionValueId: 'large' }],
            giftMessage: 'Keep this message',
        },
    ],
    couponItems: [{ couponItemId: 'coupon', code: 'SAVE' }],
    shipments: [{ shipmentId: 'pickup', shippingAddress: { city: 'London' } }],
} satisfies Basket;

describe('native cart content binding', () => {
    it('allows native recalculation and promotional gift loss without treating them as paid-item edits', () => {
        const recalculated: Basket = {
            ...structuredClone(basket),
            orderTotal: 12,
            lastModified: 'new-native-calculation',
            productItems: [
                { ...basket.productItems[0], price: 10 },
                { itemId: 'gift', productId: 'bonus', quantity: 1, bonusProductLineItem: true },
            ],
        };
        expect(nativeCartContentVersion(recalculated)).toBe(nativeCartContentVersion(basket));
    });

    it.each([
        [
            'quantity',
            (value: typeof basket) => {
                value.productItems[0].quantity = 3;
            },
        ],
        [
            'variant',
            (value: typeof basket) => {
                value.productItems[0].productId = 'other-bread';
            },
        ],
        [
            'option',
            (value: typeof basket) => {
                value.productItems[0].optionItems[0].optionValueId = 'small';
            },
        ],
        [
            'shipment',
            (value: typeof basket) => {
                value.productItems[0].shipmentId = 'delivery';
            },
        ],
        [
            'gift message',
            (value: typeof basket) => {
                value.productItems[0].giftMessage = 'Changed';
            },
        ],
        [
            'coupon',
            (value: typeof basket) => {
                value.couponItems[0].code = 'OTHER';
            },
        ],
        [
            'recipient address',
            (value: typeof basket) => {
                value.shipments[0].shippingAddress.city = 'York';
            },
        ],
        [
            'shopper',
            (value: typeof basket) => {
                value.customerInfo.customerId = 'other-shopper';
            },
        ],
    ] as const)('detects a changed %s before authorizing a subsequent write', (_name, change) => {
        const edited = structuredClone(basket);
        change(edited);
        expect(nativeCartContentVersion(edited)).not.toBe(nativeCartContentVersion(basket));
    });

    const bundle = {
        ...structuredClone(basket),
        productItems: [
            {
                ...basket.productItems[0],
                bundledProductItems: [
                    {
                        itemId: 'child',
                        productId: 'ingredient',
                        quantity: 2,
                        shipmentId: 'pickup',
                        inventoryId: 'stock-A',
                        itemText: 'Chosen pack',
                        productListItem: { id: 'saved-item' },
                        gift: true,
                        giftMessage: 'Child message',
                        c_pack: 'case',
                        optionItems: [{ optionId: 'pack', optionValueId: 'large' }],
                        bundledProductItems: [{ itemId: 'grandchild', productId: 'part', quantity: 3 }],
                    },
                ],
            },
        ],
    } satisfies Basket;

    it('allows native financial recalculation at every bundle depth', () => {
        const recalculated = structuredClone(bundle);
        const financials = {
            price: 12,
            basePrice: 6,
            priceAfterItemDiscount: 10,
            priceAfterOrderDiscount: 9,
            priceAdjustments: [{ price: -2 }],
            tax: 2,
            adjustedTax: 1.5,
            taxBasis: 10,
            taxClassId: 'standard',
            taxRate: 0.2,
            taxItems: [{ amount: 2 }],
        };
        const child = recalculated.productItems[0].bundledProductItems[0];
        Object.assign(recalculated.productItems[0], financials);
        Object.assign(child, financials);
        Object.assign(child.bundledProductItems[0], financials);
        expect(nativeCartContentVersion(recalculated)).toBe(nativeCartContentVersion(bundle));
    });

    it.each([
        ['itemId', 'replacement-child'],
        ['productId', 'replacement-ingredient'],
        ['quantity', 4],
        ['shipmentId', 'delivery'],
        ['inventoryId', 'stock-B'],
        ['itemText', 'Changed text'],
        ['productListItem', { id: 'other-saved-item' }],
        ['gift', false],
        ['giftMessage', 'Changed message'],
        ['c_pack', 'single'],
        ['optionItems', [{ optionId: 'pack', optionValueId: 'small' }]],
    ] as const)('detects nested shopper-owned %s edits', (field, value) => {
        const edited = structuredClone(bundle);
        Object.assign(edited.productItems[0].bundledProductItems[0], { [field]: value });
        expect(nativeCartContentVersion(edited)).not.toBe(nativeCartContentVersion(bundle));
    });

    it('permits Keep to reassign root inventory while keeping native child inventory bound', () => {
        const edited = structuredClone(bundle);
        Object.assign(edited.productItems[0], { inventoryId: 'stock-B' });
        expect(nativeCartContentVersion(edited)).toBe(nativeCartContentVersion(bundle));
    });

    it('allows nested option financial recalculation while detecting option custom-data and identity edits', () => {
        const original = structuredClone(bundle);
        const option = original.productItems[0].bundledProductItems[0].optionItems[0];
        Object.assign(option, { itemId: 'option-line', c_message: 'Keep', price: 2 });
        const repriced = structuredClone(original);
        Object.assign(repriced.productItems[0].bundledProductItems[0].optionItems[0], { price: 3, tax: 0.6 });
        expect(nativeCartContentVersion(repriced)).toBe(nativeCartContentVersion(original));
        for (const change of [{ itemId: 'other-option-line' }, { c_message: 'Changed' }]) {
            const edited = structuredClone(original);
            Object.assign(edited.productItems[0].bundledProductItems[0].optionItems[0], change);
            expect(nativeCartContentVersion(edited)).not.toBe(nativeCartContentVersion(original));
        }
    });

    it('detects deeply nested component replacement', () => {
        const edited = structuredClone(bundle);
        edited.productItems[0].bundledProductItems[0].bundledProductItems[0].itemId = 'replacement-grandchild';
        expect(nativeCartContentVersion(edited)).not.toBe(nativeCartContentVersion(bundle));
    });

    it('detects recipe component changes', () => {
        const recipe = {
            ...structuredClone(basket),
            productItems: [
                { ...basket.productItems[0], bundledProductItems: [{ productId: 'ingredient', quantity: 1 }] },
            ],
        };
        const edited = structuredClone(recipe);
        edited.productItems[0].bundledProductItems[0].quantity = 2;
        expect(nativeCartContentVersion(edited)).not.toBe(nativeCartContentVersion(recipe));
    });
});

it('ignores nested native object-key order while detecting address changes', () => {
    const original: Basket = {
        ...structuredClone(basket),
        customerInfo: { customerId: 'shopper', email: 'shopper@example.invalid' },
        billingAddress: { firstName: 'Shopper', city: 'London' },
        shipments: [{ shipmentId: 'pickup', shippingAddress: { address1: '1 Main', city: 'London' } }],
    };
    const reordered: Basket = {
        ...structuredClone(original),
        customerInfo: { email: 'shopper@example.invalid', customerId: 'shopper' },
        billingAddress: { city: 'London', firstName: 'Shopper' },
        shipments: [{ shipmentId: 'pickup', shippingAddress: { city: 'London', address1: '1 Main' } }],
    };
    expect(nativeCartContentVersion(reordered)).toBe(nativeCartContentVersion(original));
    expect(nativeCartContentVersion({ ...reordered, billingAddress: { city: 'York', firstName: 'Shopper' } })).not.toBe(
        nativeCartContentVersion(original)
    );
});

it('ignores native ordering of bundle children and purchased gift certificates without dropping duplicates', () => {
    const orderedBasket = {
        basketId: 'owned',
        productItems: [
            {
                itemId: 'root',
                productId: 'bundle',
                quantity: 1,
                bundledProductItems: [
                    { itemId: 'a', productId: 'a', quantity: 1 },
                    { itemId: 'B', productId: 'B', quantity: 2 },
                ],
            },
        ],
        giftCertificateItems: [
            { giftCertificateItemId: 'a', amount: 5, recipientEmail: 'a@example.test' },
            { giftCertificateItemId: 'B', amount: 8, recipientEmail: 'b@example.test' },
        ],
    };
    const reordered = structuredClone(orderedBasket);
    reordered.productItems[0].bundledProductItems.reverse();
    reordered.giftCertificateItems.reverse();
    expect(nativeCartContentVersion(reordered)).toBe(nativeCartContentVersion(orderedBasket));
    reordered.productItems[0].bundledProductItems.push({ itemId: 'a', productId: 'a', quantity: 1 });
    expect(nativeCartContentVersion(reordered)).not.toBe(nativeCartContentVersion(orderedBasket));
});
