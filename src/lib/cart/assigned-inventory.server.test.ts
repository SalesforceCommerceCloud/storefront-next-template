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
import { assertAssignedBasketStock } from '@/lib/cart/assigned-inventory.server';
import { createApiClients } from '@/lib/api-clients.server';
import { readLocalInventory } from '@/lib/product/local-inventory.server';
import type { ShopperBasketsV2 } from '@/scapi';
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/lib/product/local-inventory.server', async (original) => ({
    ...(await original<typeof import('@/lib/product/local-inventory.server')>()),
    readLocalInventory: vi.fn(),
}));
const availability = vi.fn(),
    products = vi.fn();
const local = { storeId: 'A', inventoryId: 'list-A' };
const ctx = new RouterContextProvider();
let stock: number;
let basket: ShopperBasketsV2.schemas['Basket'];
beforeEach(() => {
    vi.clearAllMocks();
    stock = 3;
    basket = {
        basketId: 'basket',
        shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'B' }, { shipmentId: 'me' }],
        productItems: [
            { itemId: 'one', productId: 'same-sku', quantity: 2, inventoryId: 'list-B', shipmentId: 'pickup' },
            { itemId: 'two', productId: 'same-sku', quantity: 2, inventoryId: 'list-A', shipmentId: 'me' },
        ],
    };
    vi.mocked(createApiClients).mockReturnValue({
        shopperAvailability: { getAvailability: availability },
        shopperProducts: { getProducts: products },
    } as never);
    availability.mockImplementation(({ params }) =>
        Promise.resolve({
            data: {
                data: params.query.productIds.map((id: string) => ({
                    id,
                    inventories: [{ id: params.query.inventoryIds[0], ats: stock, stockLevel: stock, orderable: true }],
                })),
            },
        })
    );
    products.mockImplementation(({ params }) =>
        Promise.resolve({
            data: {
                data: params.query.ids.map((id: string) => ({
                    id,
                    inventory: { id: 'site-list', ats: stock, stockLevel: stock, orderable: true },
                })),
            },
        })
    );
    vi.mocked(readLocalInventory).mockImplementation((_ctx, ids) =>
        Promise.resolve(
            new Map(
                ids.map((id) => [
                    id,
                    {
                        id: 'list-A',
                        stockLevel: stock,
                        ats: stock,
                        orderable: true,
                    },
                ])
            )
        )
    );
});
describe('legacy assigned inventory stock preflight', () => {
    it('aggregates destination duplicates without a selected local store', async () => {
        const proposed = structuredClone(basket.productItems ?? []).map((item) => ({
            ...item,
            inventoryId: 'list-B',
            shipmentId: 'pickup',
        }));
        await expect(assertAssignedBasketStock(ctx, basket, undefined, proposed)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
        expect(readLocalInventory).not.toHaveBeenCalled();
        expect(availability).toHaveBeenCalled();
    });
    it('keeps pickup and delivery on their native pools instead of requiring the browsing store', async () => {
        const before = structuredClone(basket);
        await assertAssignedBasketStock(ctx, basket, local);
        expect(availability).toHaveBeenCalledWith({
            params: { query: { productIds: ['same-sku'], inventoryIds: ['list-B'] } },
        });
        expect(readLocalInventory).toHaveBeenCalledWith(ctx, ['same-sku'], local, {});
        expect(basket).toEqual(before);
    });
    it('aggregates option/duplicate lines within a pool without combining different inventory pools', async () => {
        await expect(assertAssignedBasketStock(ctx, basket, local)).resolves.toBeUndefined();
        basket.productItems?.push({
            itemId: 'three',
            productId: 'same-sku',
            quantity: 2,
            inventoryId: 'list-B',
            shipmentId: 'pickup',
            optionItems: [{ optionId: 'size', optionValueId: 'large' }],
        });
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
    });
    it('reads native site inventory for an unassigned existing delivery line', async () => {
        basket.productItems = [{ itemId: 'site-item', productId: 'site-sku', quantity: 2, shipmentId: 'me' }];
        await assertAssignedBasketStock(ctx, basket, local);
        expect(products).toHaveBeenCalledWith({ params: { query: { ids: ['site-sku'], expand: ['availability'] } } });
        expect(readLocalInventory).not.toHaveBeenCalled();
    });
    it.each([
        10, 999999,
    ])('accepts native site ATS %s with zero physical stock for default and concrete delivery assignments', async (ats) => {
        products.mockResolvedValue({
            data: {
                data: [
                    {
                        id: 'same-sku',
                        inventory: { id: 'site-list', ats, stockLevel: 0, orderable: true, backorderable: true },
                    },
                ],
            },
        });
        basket.productItems = [{ itemId: 'default', productId: 'same-sku', quantity: 2, shipmentId: 'me' }];
        await expect(assertAssignedBasketStock(ctx, basket, local)).resolves.toBeUndefined();
        basket.productItems[0].inventoryId = 'site-list';
        await expect(assertAssignedBasketStock(ctx, basket, local)).resolves.toBeUndefined();
        expect(availability).not.toHaveBeenCalled();
    });
    it('requires physical stock when the selected preparing list is also the native site list', async () => {
        stock = 0;
        products.mockResolvedValue({
            data: {
                data: [{ id: 'same-sku', inventory: { id: 'site-list', ats: 10, stockLevel: 0, orderable: true } }],
            },
        });
        basket.productItems = [
            { itemId: 'selected', productId: 'same-sku', quantity: 2, shipmentId: 'me', inventoryId: 'site-list' },
        ];
        await expect(
            assertAssignedBasketStock(ctx, basket, { storeId: 'A', inventoryId: 'site-list' })
        ).rejects.toMatchObject({ code: 'LOCAL_STOCK_UNAVAILABLE' });
        expect(products).not.toHaveBeenCalled();
    });
    it('requires newly physical pickup stock even when the native list and quantity stay unchanged', async () => {
        stock = 0;
        basket.productItems = [
            { itemId: 'delivery', productId: 'same-sku', quantity: 2, shipmentId: 'me', inventoryId: 'site-list' },
        ];
        const proposed = structuredClone(basket);
        proposed.shipments = [{ shipmentId: 'me', c_fromStoreId: 'B' }];
        await expect(
            assertAssignedBasketStock(ctx, basket, undefined, proposed.productItems, {}, proposed)
        ).rejects.toMatchObject({ code: 'LOCAL_STOCK_UNAVAILABLE' });
        expect(availability).toHaveBeenCalledWith({
            params: { query: { productIds: ['same-sku'], inventoryIds: ['site-list'] } },
        });
        expect(products).not.toHaveBeenCalled();
    });
    it('does not recheck unchanged delivery demand during an address-only move', async () => {
        stock = 0;
        basket.productItems = [
            { itemId: 'delivery', productId: 'same-sku', quantity: 2, shipmentId: 'me', inventoryId: 'site-list' },
        ];
        const proposed = structuredClone(basket);
        proposed.shipments = [{ shipmentId: 'me' }, { shipmentId: 'another-address' }];
        if (proposed.productItems?.[0]) proposed.productItems[0].shipmentId = 'another-address';
        await expect(
            assertAssignedBasketStock(ctx, basket, undefined, proposed.productItems, {}, proposed)
        ).resolves.toBeUndefined();
        expect(availability).not.toHaveBeenCalled();
        expect(products).not.toHaveBeenCalled();
    });
    it('keeps native delivery ATS for a different SKU sharing the pickup inventory list', async () => {
        basket.productItems = [
            { itemId: 'delivery', productId: 'same-sku', quantity: 2, shipmentId: 'me', inventoryId: 'site-list' },
            { itemId: 'pickup', productId: 'pickup-sku', quantity: 2, shipmentId: 'pickup', inventoryId: 'site-list' },
        ];
        products.mockResolvedValue({
            data: {
                data: [{ id: 'same-sku', inventory: { id: 'site-list', ats: 10, stockLevel: 0, orderable: true } }],
            },
        });
        await expect(assertAssignedBasketStock(ctx, basket, local)).resolves.toBeUndefined();
        expect(availability.mock.calls[0][0].params.query.productIds).toEqual(['pickup-sku']);
        basket.productItems[1].productId = 'same-sku';
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
    });
    it('combines default-site and explicit assignments when native readback identifies the same list', async () => {
        basket.productItems = [
            { itemId: 'default', productId: 'same-sku', quantity: 2, shipmentId: 'me' },
            { itemId: 'explicit', productId: 'same-sku', quantity: 2, inventoryId: 'site-list', shipmentId: 'pickup' },
        ];
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
        basket.productItems.pop();
        await expect(
            assertAssignedBasketStock(ctx, basket, local, [
                ...basket.productItems,
                { productId: 'same-sku', quantity: 2, inventoryId: 'site-list' },
            ])
        ).rejects.toMatchObject({ code: 'LOCAL_STOCK_UNAVAILABLE' });
    });
    it('combines fractional default-site and explicit demand without binary rounding drift', async () => {
        stock = 0.3;
        basket.productItems = [
            { itemId: 'default', productId: 'same-sku', quantity: 0.1, shipmentId: 'me' },
            {
                itemId: 'explicit',
                productId: 'same-sku',
                quantity: 0.2,
                inventoryId: 'site-list',
                shipmentId: 'pickup',
            },
        ];
        await expect(assertAssignedBasketStock(ctx, basket, local)).resolves.toBeUndefined();
    });
    it('uses a validated new pickup assignment rather than the selected preparing list', async () => {
        const proposed = [...(basket.productItems ?? []), { productId: 'new-sku', quantity: 1, inventoryId: 'list-B' }];
        await assertAssignedBasketStock(ctx, basket, local, proposed);
        expect(availability.mock.calls[0][0].params.query.productIds).toEqual(['new-sku']);
        expect(readLocalInventory).not.toHaveBeenCalled();
    });
    it('allows a reduction while a separate native pool is unavailable', async () => {
        stock = 0;
        const proposed = basket.productItems?.map((item) => ({ ...item, quantity: 1 }));
        await expect(assertAssignedBasketStock(ctx, basket, local, proposed)).resolves.toBeUndefined();
        expect(availability).not.toHaveBeenCalled();
        expect(readLocalInventory).not.toHaveBeenCalled();
    });
    it('inherits bundle component assignments and checks native total child quantities', async () => {
        basket.productItems = [
            {
                itemId: 'bundle',
                productId: 'bundle-parent',
                quantity: 2,
                inventoryId: 'list-B',
                bundledProductItems: [{ productId: 'child', quantity: 4 }],
            },
        ];
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
        expect(availability.mock.calls[0][0].params.query.productIds).toEqual(['bundle-parent', 'child']);
    });
    it('still validates a bundle parent when the native list provides its own inventory record', async () => {
        basket.productItems = [
            {
                itemId: 'bundle',
                productId: 'bundle-parent',
                quantity: 4,
                inventoryId: 'list-B',
                bundledProductItems: [{ productId: 'child', quantity: 1 }],
            },
        ];
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toMatchObject({
            code: 'LOCAL_STOCK_UNAVAILABLE',
        });
    });
    it.each([
        30, 80,
    ])('handles a %s-line mixed basket without mutating identities, options or assignments', async (count) => {
        stock = 100;
        basket.productItems = Array.from({ length: count }, (_, i) => ({
            itemId: `line-${i}`,
            productId: `sku-${i % 10}`,
            quantity: 1,
            inventoryId: i % 2 ? 'list-A' : 'list-B',
            shipmentId: i % 2 ? 'me' : 'pickup',
            optionItems: [{ optionId: 'pack', optionValueId: String(i) }],
        }));
        const before = structuredClone(basket);
        await assertAssignedBasketStock(ctx, basket, local);
        expect(basket).toEqual(before);
        expect(availability).toHaveBeenCalledTimes(1);
    });
    it('propagates native inventory failures rather than approving unchecked stock', async () => {
        availability.mockRejectedValueOnce(new Error('inventory offline'));
        await expect(assertAssignedBasketStock(ctx, basket, local)).rejects.toThrow('inventory offline');
    });
});

it('forwards cancellation to native product and physical inventory reads', async () => {
    const signal = new AbortController().signal;
    basket.productItems = [{ itemId: 'line', productId: 'sku', quantity: 1, shipmentId: 'me', inventoryId: 'list-B' }];
    await assertAssignedBasketStock(ctx, basket, local, undefined, { readCache: 'bypass', signal });
    expect(products).toHaveBeenCalled();
    for (const [options] of products.mock.calls) expect(options.signal).toBe(signal);
    for (const [options] of availability.mock.calls) expect(options.signal).toBe(signal);
});
