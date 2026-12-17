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
import type { ShopperBasketsV2, ShopperProducts } from '@/scapi';

type Basket = ShopperBasketsV2.schemas['Basket'];

export interface SelectionCartFixture {
    basket: Basket;
    productsByItemId: Record<string, ShopperProducts.schemas['Product']>;
}

/** Fictitious product data with real native category and quantity shapes. */
export function createSelectionCartFixture(): SelectionCartFixture {
    const product = (
        id: string,
        name: string,
        departmentId: string,
        departmentName: string,
        aisle: string,
        measured = false
    ): ShopperProducts.schemas['Product'] => ({
        id,
        name,
        type: { item: true },
        currency: 'GBP',
        price: 2,
        unit: measured ? 'kg' : 'ea',
        minOrderQuantity: measured ? 0.25 : 1,
        stepQuantity: measured ? 0.25 : 1,
        inventory: { id: 'fixture-inventory', ats: 100, orderable: true },
        primaryCategoryId: aisle,
        primaryCategory: {
            id: aisle,
            name: `${departmentName} aisle`,
            parentCategoryTree: [
                { id: departmentId, name: departmentName },
                { id: aisle, name: `${departmentName} aisle` },
            ],
        },
    });
    return {
        basket: {
            basketId: 'selection-fixture-basket',
            currency: 'GBP',
            productItems: [
                {
                    itemId: 'line-milk',
                    productId: 'fixture-milk',
                    productName: 'Milk',
                    quantity: 2,
                    basePrice: 2,
                    price: 4,
                    shipmentId: 'delivery',
                    gift: true,
                },
                {
                    itemId: 'line-apples',
                    productId: 'fixture-apples',
                    productName: 'Apples',
                    quantity: 0.75,
                    basePrice: 2,
                    price: 1.5,
                    shipmentId: 'delivery',
                },
                {
                    itemId: 'line-bread',
                    productId: 'fixture-bread',
                    productName: 'Bread',
                    quantity: 1,
                    basePrice: 2,
                    price: 2,
                    shipmentId: 'delivery',
                },
            ],
            shipments: [{ shipmentId: 'delivery', shippingTotal: 0 }],
            productTotal: 7.5,
            productSubTotal: 7.5,
            orderTotal: 7.5,
            shippingTotal: 0,
            taxTotal: 0,
        },
        productsByItemId: {
            'line-milk': product('fixture-milk', 'Milk', 'dairy', 'Dairy and eggs', 'dairy-milk'),
            'line-apples': product('fixture-apples', 'Apples', 'produce', 'Produce', 'produce-fruit', true),
            'line-bread': product('fixture-bread', 'Bread', 'bakery', 'Bakery', 'bakery-bread'),
        },
    };
}

/** In-memory test response only; this does not exercise native basket calculation. */
export function removeSelectionFixtureItems(basket: Basket, itemIds: readonly string[]): Basket {
    const selected = new Set(itemIds);
    const productItems = basket.productItems?.filter((item) => !item.itemId || !selected.has(item.itemId)) ?? [];
    const total = Number(productItems.reduce((sum, item) => sum + (item.price ?? 0), 0).toFixed(2));
    return {
        ...basket,
        productItems,
        productTotal: total,
        productSubTotal: total,
        orderTotal: total,
    };
}
