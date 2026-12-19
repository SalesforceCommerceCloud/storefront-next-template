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
import { expect, it } from 'vitest';
import { hasCartStockShortage, hasSubstitutionStock, needsCartSubstitution } from './substitution-policy';
import { projectAssignedInventory } from './local-inventory';
import { validateCartInventory } from './inventory-validation';
// Read-only dataset/native snapshot: SF ciabatta25, Oakland62, warehouse500. Tests use doubles.
const sf = 'grocery-next-san-francisco-inventory';
const oakland = 'grocery-next-oakland-inventory';
const line = { itemId: 'ciabatta', productId: 'gn-ciabatta', quantity: 26, inventoryId: sf };
const basket = { productItems: [line] };
const product = {
    id: 'gn-ciabatta',
    type: { item: true },
    inventory: { id: 'grocery-inventory', orderable: true, stockLevel: 500, ats: 500 },
    inventories: [
        { id: sf, orderable: true, stockLevel: 25, ats: 25 },
        { id: oakland, orderable: true, stockLevel: 62, ats: 62 },
    ],
};
it('offers a real SKU only when its native inventory cannot supply the cart quantity', () => {
    expect(needsCartSubstitution(basket, line, product)).toBe(true);
    expect(needsCartSubstitution(basket, { ...line, quantity: 25 }, product)).toBe(false);
    expect(needsCartSubstitution(basket, { ...line, inventoryId: oakland }, product)).toBe(false);
    expect(needsCartSubstitution(basket, { ...line, inventoryId: undefined }, product)).toBe(false);
});
it.each([
    { options: [{ id: 'paid' }] },
    { inventories: [] },
    { inventories: [{ id: sf, orderable: true }] },
    { id: 'different-product' },
])('does not turn unsupported configuration or unknown stock into a substitution control: %j', (patch) => {
    expect(needsCartSubstitution(basket, line, { ...product, ...patch })).toBe(false);
});
it('aggregates duplicate quantities for the same SKU and inventory, preserving other inventory budgets', () => {
    const source = { ...line, quantity: 13 };
    expect(
        needsCartSubstitution({ productItems: [source, { ...line, itemId: 'second', quantity: 13 }] }, source, product)
    ).toBe(true);
    expect(
        needsCartSubstitution(
            { productItems: [source, { ...line, itemId: 'second', quantity: 13, inventoryId: oakland }] },
            source,
            product
        )
    ).toBe(false);
});
it('does not offer a replacement that would require the unsupported store-assignment mutation', () => {
    expect(needsCartSubstitution(basket, { ...line, inventoryId: oakland }, product, sf)).toBe(false);
});

it.each([undefined, NaN, -1])('hides rather than crashing on an unknown other-line quantity: %s', (quantity) => {
    expect(
        needsCartSubstitution(
            { productItems: [line, { itemId: 'partial', productId: 'other', inventoryId: sf, quantity }] },
            line,
            product
        )
    ).toBe(false);
});

it('reports a configured source shortage without offering an unsupported replacement', () => {
    const configured = { ...product, options: [{ id: 'configured' }] };
    expect(hasCartStockShortage(basket, line, configured)).toBe(true);
    expect(needsCartSubstitution(basket, line, configured)).toBe(false);
    expect(hasCartStockShortage(basket, line, { ...product, inventories: [] })).toBe(false);
});

it('bridges a retained assignment only with a verified review hint while preserving shortage and shape checks', () => {
    const retained = { ...line, inventoryId: oakland };
    expect(needsCartSubstitution(basket, retained, product, sf)).toBe(false);
    expect(needsCartSubstitution(basket, retained, product, sf, true)).toBe(true);
    expect(needsCartSubstitution(basket, { ...retained, quantity: 1 }, product, sf, true)).toBe(false);
    expect(
        needsCartSubstitution(
            basket,
            { ...retained, optionItems: [{ optionId: 'paid', optionValueId: 'yes' }] },
            product,
            sf,
            true
        )
    ).toBe(false);
});

it.each([
    { orderable: true, ats: 10, stockLevel: 0, backorderable: true },
    { orderable: true, ats: 999999, stockLevel: 0 },
])('keeps site delivery ATS distinct from explicit physical-store stock: %j', (inventory) => {
    const siteLine = { itemId: 'line', productId: 'product', quantity: 2 };
    const siteProduct = { id: 'product', type: { item: true }, inventory: { id: 'site', ...inventory } };
    expect(hasCartStockShortage({ productItems: [siteLine] }, siteLine, siteProduct)).toBe(false);
    expect(hasSubstitutionStock(siteProduct.inventory, 2)).toBe(true);
    expect(hasSubstitutionStock(siteProduct.inventory, 2, true)).toBe(false);
});

it.each([
    { orderable: false, stockLevel: 0 },
    { orderable: true, ats: NaN },
    { ats: 0, stockLevel: 0 },
])('keeps incomplete site availability unknown rather than inventing a shortage: %j', (inventory) => {
    const siteLine = { itemId: 'line', productId: 'product', quantity: 2 };
    expect(
        hasCartStockShortage({ productItems: [siteLine] }, siteLine, {
            id: 'product',
            inventory: { id: 'site', ...inventory },
        })
    ).toBe(false);
});

it.each([undefined, NaN, Infinity, 0, -1])('never treats invalid replacement demand as available: %s', (quantity) => {
    const inventory = { id: 'site', orderable: true, ats: 10, stockLevel: 10 };
    expect(hasSubstitutionStock(inventory, quantity)).toBe(false);
    expect(hasSubstitutionStock(inventory, quantity, true)).toBe(false);
});

it('keeps an absent native list unknown for swap discovery while checkout remains blocked', () => {
    const nativeLine = {
        itemId: 'line',
        productId: 'product',
        quantity: 2,
        inventoryId: 'missing-list',
        shipmentId: 'pickup',
    };
    const missing = projectAssignedInventory(
        {
            id: 'product',
            name: 'Product',
            type: { item: true },
            inventory: { id: 'site', orderable: true, ats: 10, stockLevel: 10 },
            inventories: [],
        },
        'missing-list'
    );
    const nativeBasket = { productItems: [nativeLine], shipments: [{ shipmentId: 'pickup', c_fromStoreId: 'A' }] };
    expect(hasCartStockShortage(nativeBasket, nativeLine, missing)).toBe(false);
    expect(validateCartInventory(nativeBasket, { line: missing }).hasInventoryIssues).toBe(true);
});

it.each([
    { orderable: true, ats: 10, stockLevel: 0, backorderable: true },
    { orderable: true, ats: 999999, stockLevel: 0 },
])('uses native ATS for an explicitly assigned site delivery list: %j', (inventory) => {
    const source = { itemId: 'site-line', productId: 'sku', quantity: 5, inventoryId: 'site', shipmentId: 'delivery' };
    const value = { id: 'sku', type: { item: true }, inventory: { ...inventory, id: 'site' } };
    expect(
        hasCartStockShortage({ productItems: [source], shipments: [{ shipmentId: 'delivery' }] }, source, value)
    ).toBe(false);
    expect(
        hasCartStockShortage(
            { productItems: [source], shipments: [{ shipmentId: 'delivery', c_fromStoreId: 'store' }] },
            source,
            value
        )
    ).toBe(true);
    expect(hasCartStockShortage({ productItems: [source] }, source, value, 'site')).toBe(true);
});
