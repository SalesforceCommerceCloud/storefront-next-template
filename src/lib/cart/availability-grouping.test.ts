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
import { confirmedInventoryIssues, partitionCartItemsByAvailability } from './availability-grouping';

describe('partitionCartItemsByAvailability', () => {
    it('keeps duplicate SKUs separate by their native line identity and preserves display order', () => {
        const first = { itemId: 'first', productId: 'same', quantity: 0.5 };
        const second = { itemId: 'second', productId: 'same', quantity: 2 };
        const third = { itemId: 'third', productId: 'another', quantity: 1 };
        const items = Object.freeze([first, second, third]);
        const result = partitionCartItemsByAvailability(items, [{ itemId: 'second' }]);
        expect(result.availableItems).toEqual([first, third]);
        expect(result.unavailableItems).toEqual([second]);
        expect(result.unavailableItems[0]).toBe(second);
        expect(items).toEqual([first, second, third]);
    });

    it('does not interpret missing identity or enrichment as unavailable stock', () => {
        const items = [{ itemId: 'known' }, { itemId: '' }, {}];
        expect(partitionCartItemsByAvailability(items, [{ itemId: '' }, { itemId: 'stale' }])).toEqual({
            availableItems: items,
            unavailableItems: [],
        });
    });

    it('includes each unavailable line once when native issues are duplicated', () => {
        const items = [{ itemId: 'one' }, { itemId: 'two' }];
        expect(
            partitionCartItemsByAvailability(items, [{ itemId: 'two' }, { itemId: 'one' }, { itemId: 'two' }])
        ).toEqual({ availableItems: [], unavailableItems: items });
    });

    it('handles an empty basket and an issue-free basket', () => {
        expect(partitionCartItemsByAvailability([], [{ itemId: 'stale' }])).toEqual({
            availableItems: [],
            unavailableItems: [],
        });
        const items = [{ itemId: 'one' }];
        expect(partitionCartItemsByAvailability(items, [])).toEqual({ availableItems: items, unavailableItems: [] });
    });
});

describe('confirmedInventoryIssues', () => {
    const line = { itemId: 'line', productId: 'sku', quantity: 2, shipmentId: 'ship' };
    const basket = { productItems: [line], shipments: [{ shipmentId: 'ship' }] };
    const issue = {
        itemId: 'line',
        productId: 'sku',
        productName: 'Product',
        requestedQuantity: 2,
        availableStock: 0,
        isPickup: false,
    };
    it('requires explicit evidence for a site shortage', () => {
        const check = (inventory: Record<string, unknown> | undefined) =>
            confirmedInventoryIssues(basket, { line: { id: 'sku', inventory } } as never, [issue]);
        expect(check(undefined)).toEqual([]);
        expect(check({ orderable: true })).toEqual([]);
        expect(check({ orderable: true, ats: 0 })).toEqual([]);
        expect(check({ orderable: true, ats: 1 })).toEqual([issue]);
        expect(check({ orderable: false, ats: 0 })).toEqual([issue]);
        expect(check({ orderable: false })).toEqual([issue]);
        expect(check({ orderable: true, ats: 3 })).toEqual([]);
    });
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    it('uses the pickup inventory record and never falls back to site stock when the store ID is missing', () => {
        const pickup = { ...issue, isPickup: true };
        const product = {
            id: 'sku',
            inventory: { id: 'site', orderable: false, ats: 0 },
            inventories: [{ id: 'store', orderable: true, stockLevel: 1 }],
        };
        expect(confirmedInventoryIssues(basket, { line: product }, [pickup])).toEqual([]);
        const withStore = { ...basket, productItems: [{ ...line, inventoryId: 'store' }] };
        expect(confirmedInventoryIssues(withStore, { line: product }, [pickup])).toEqual([pickup]);
        expect(confirmedInventoryIssues(withStore, { line: { ...product, inventories: [] } }, [pickup])).toEqual([]);
        expect(
            confirmedInventoryIssues(
                withStore,
                { line: { ...product, inventories: [{ id: 'store', orderable: true }] } },
                [pickup]
            )
        ).toEqual([]);
    });
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    it('distinguishes local stock shortages from missing local records', () => {
        const local = {
            id: 'sku',
            c_localInventoryId: 'local',
            inventory: { id: 'local', orderable: true, stockLevel: 1, ats: 1 },
        };
        expect(confirmedInventoryIssues(basket, { line: local }, [issue])).toEqual([issue]);
        expect(confirmedInventoryIssues(basket, { line: { ...local, inventory: undefined } }, [issue])).toEqual([]);
        expect(
            confirmedInventoryIssues(basket, { line: { ...local, inventory: { id: 'local', orderable: true } } }, [
                issue,
            ])
        ).toEqual([]);
    });
});
