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
import { applyFulfillmentAssignments } from './fulfillment-change.server';
import { applyBasketAssignments, assertBasketAssignmentPlan } from '@/lib/cart/store-cart/assignments.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { fetchInventoryRecords, type ShopperBasketsV2 } from '@/scapi';
vi.mock('@/lib/cart/store-cart/assignments.server', () => ({
    applyBasketAssignments: vi.fn(),
    assertBasketAssignmentPlan: vi.fn(),
}));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<object>()),
    getConfig: vi.fn(),
}));
vi.mock('@/scapi', async (original) => ({ ...(await original<object>()), fetchInventoryRecords: vi.fn() }));
vi.mock('@/lib/cart/local-inventory.server', () => ({ assertLocalBasketStock: vi.fn() }));
const products = vi.fn();
const basket = (): ShopperBasketsV2.schemas['Basket'] => ({
    basketId: 'owned',
    customerInfo: { customerId: 'shopper', email: 'qa@example.test' },
    shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'A' }, { shipmentId: 'me' }],
    productItems: [
        {
            itemId: 'bundle-line',
            productId: 'bundle',
            quantity: 2,
            inventoryId: 'stock-A',
            shipmentId: 'pickup',
            bundledProductItems: [
                {
                    itemId: 'component-line',
                    productId: 'component',
                    quantity: 4,
                    inventoryId: 'stock-A',
                    shipmentId: 'pickup',
                },
            ],
        },
    ],
});
const input = () => ({
    basket: basket(),
    destinations: [{ shipmentId: 'me' }],
    assignments: [{ itemId: 'bundle-line', productId: 'bundle', quantity: 2, shipmentId: 'me' }],
});
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({ customerId: 'shopper', usid: 'session', userType: 'guest' } as never);
    vi.mocked(getConfig).mockReturnValue({
        features: { localInventory: { enabled: false } },
        pages: { cart: { allowMixedFulfillment: true } },
    } as never);
    vi.mocked(createApiClients).mockReturnValue({
        shopperProducts: { getProducts: products },
        shopperAvailability: {},
    } as never);
    products.mockResolvedValue({
        data: {
            data: [
                { id: 'bundle', type: { bundle: true } },
                { id: 'component', inventory: { id: 'site', ats: 20, orderable: true } },
            ],
        },
    });
    vi.mocked(fetchInventoryRecords).mockResolvedValue(
        new Map([['component', { id: 'site', stockLevel: 20, ats: 20, orderable: true }]])
    );
});
describe('native bundle assignment preflight', () => {
    it('resolves an inventory-less native bundle parent through its component list', async () => {
        await applyFulfillmentAssignments(new RouterContextProvider(), input());
        expect(products).toHaveBeenCalledWith(
            expect.objectContaining({ params: { query: { ids: ['bundle', 'component'], expand: ['availability'] } } })
        );
        expect(applyBasketAssignments).toHaveBeenCalledWith(
            expect.objectContaining({
                assignments: [expect.objectContaining({ itemId: 'bundle-line', inventoryId: 'site' })],
            })
        );
        expect(fetchInventoryRecords).toHaveBeenCalledWith(expect.anything(), ['bundle'], 'site', {
            signal: undefined,
        });
        expect(assertBasketAssignmentPlan).toHaveBeenCalledOnce();
    });
    it('counts unchanged duplicate component demand against the destination pool', async () => {
        const value = input();
        value.basket.productItems?.push({
            itemId: 'duplicate-line',
            productId: 'component',
            quantity: 3,
            inventoryId: 'site',
            shipmentId: 'me',
        });
        products.mockResolvedValue({
            data: {
                data: [
                    { id: 'bundle', type: { bundle: true } },
                    { id: 'component', inventory: { id: 'site', ats: 6, stockLevel: 0, orderable: true } },
                ],
            },
        });
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow(
            'LOCAL_STOCK_UNAVAILABLE'
        );
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
    it.each([
        { label: 'missing document', component: [] },
        { label: 'missing inventory', component: [{ id: 'component' }] },
    ])('rejects missing component availability without retaining the old pickup inventory ($label)', async ({
        component,
    }) => {
        products.mockResolvedValue({ data: { data: [{ id: 'bundle', type: { bundle: true } }, ...component] } });
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), input())).rejects.toThrow(
            'STORE_CART_UNVERIFIED'
        );
        expect(applyBasketAssignments).not.toHaveBeenCalled();
        expect(fetchInventoryRecords).not.toHaveBeenCalled();
    });
    it('rejects incoherent component site lists', async () => {
        const value = input();
        value.basket.productItems?.[0].bundledProductItems?.push({
            itemId: 'second-component',
            productId: 'second',
            quantity: 2,
            inventoryId: 'stock-A',
            shipmentId: 'pickup',
        });
        products.mockResolvedValue({
            data: {
                data: [
                    { id: 'bundle' },
                    { id: 'component', inventory: { id: 'site' } },
                    { id: 'second', inventory: { id: 'other-site' } },
                ],
            },
        });
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow(
            'STORE_CART_UNVERIFIED'
        );
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
    it('does not infer components from a product flag when the native basket family is absent', async () => {
        const value = input();
        const root = value.basket.productItems?.[0];
        if (!root) throw new Error('Native fixture root missing');
        delete root.bundledProductItems;
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow(
            'STORE_CART_UNVERIFIED'
        );
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
    it('checks native component stock when pickup explicitly changes the family inventory', async () => {
        const value = {
            ...input(),
            destinations: [{ shipmentId: 'pickup', attributes: { c_fromStoreId: 'B' } }],
            assignments: [
                {
                    itemId: 'bundle-line',
                    productId: 'bundle',
                    quantity: 2,
                    shipmentId: 'pickup',
                    inventoryId: 'stock-B',
                },
            ],
        };
        vi.mocked(fetchInventoryRecords).mockResolvedValue(
            new Map([['component', { id: 'stock-B', stockLevel: 3, ats: 3, orderable: true }]])
        );
        await expect(applyFulfillmentAssignments(new RouterContextProvider(), value)).rejects.toThrow(
            'LOCAL_STOCK_UNAVAILABLE'
        );
        expect(products).not.toHaveBeenCalled();
        expect(applyBasketAssignments).not.toHaveBeenCalled();
    });
});
