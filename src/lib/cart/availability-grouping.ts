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
import type { CartInventoryIssue } from '@/lib/cart/inventory-validation';
import { getEffectiveInventory } from '@/lib/product/inventory-utils';
import { flattenInventoryLines } from '@/lib/cart/local-inventory';
import { aggregateInventoryQuantities, type ShopperBasketsV2, type ShopperProducts } from '@/scapi';

/** Group by native inventory issue identity without inventing another stock decision. */
export function partitionCartItemsByAvailability<T extends { itemId?: string }>(
    items: readonly T[],
    issues: readonly Pick<CartInventoryIssue, 'itemId'>[]
): { availableItems: T[]; unavailableItems: T[] } {
    const unavailableIds = new Set(issues.map(({ itemId }) => itemId).filter(Boolean));
    const availableItems: T[] = [];
    const unavailableItems: T[] = [];
    for (const item of items) {
        // Missing product enrichment/identity is not evidence that a store cannot supply a line.
        const destination = item.itemId && unavailableIds.has(item.itemId) ? unavailableItems : availableItems;
        destination.push(item);
    }
    return { availableItems, unavailableItems };
}

/** Keep incomplete inventory data separate from a confirmed shortage. */
export function confirmedInventoryIssues(
    basket: ShopperBasketsV2.schemas['Basket'] | undefined,
    productsByItemId: Record<string, ShopperProducts.schemas['Product']>,
    issues: readonly CartInventoryIssue[]
): CartInventoryIssue[] {
    const items = basket?.productItems ?? [];
    const local = Object.values(productsByItemId).some((product) => typeof product.c_localInventoryId === 'string');
    const demand = local ? aggregateInventoryQuantities(flattenInventoryLines(items)) : undefined;
    const products = new Map<string, ShopperProducts.schemas['Product']>();
    const collect = (product: ShopperProducts.schemas['Product']) => {
        products.set(product.id, product);
        product.bundledProducts?.forEach((child) => collect(child.product));
    };
    if (local) Object.values(productsByItemId).forEach(collect);
    const hasShortage = (
        inventory: ShopperProducts.schemas['Inventory'] | null | undefined,
        quantity: number | undefined,
        field: 'ats' | 'stockLevel'
    ) => {
        if (inventory?.orderable === false) return true;
        const stock = inventory?.[field];
        return (
            typeof quantity === 'number' &&
            Number.isFinite(quantity) &&
            typeof stock === 'number' &&
            Number.isFinite(stock) &&
            stock < quantity
        );
    };
    return issues.filter((issue) => {
        const item = items.find((line) => line.itemId === issue.itemId);
        if (!item) return false;
        if (local)
            return flattenInventoryLines([item]).some((line) => {
                const inventory = products.get(line.productId ?? '')?.inventory;
                const quantity = demand?.get(line.productId ?? '');
                return hasShortage(inventory, quantity, 'stockLevel') || hasShortage(inventory, quantity, 'ats');
            });
        const product = item.itemId ? productsByItemId[item.itemId] : undefined;
        if (!product || (issue.isPickup && !item.inventoryId)) return false;
        const inventory = getEffectiveInventory({
            product,
            isPickup: issue.isPickup,
            storeInventoryId: item.inventoryId,
        });
        // An orderable site record with zero ATS gives conflicting availability signals.
        // Keep checkout blocked by the validator, but do not present a confirmed shortage.
        if (!issue.isPickup && inventory?.orderable === true && inventory.ats === 0) return false;
        return hasShortage(inventory, item.quantity, issue.isPickup ? 'stockLevel' : 'ats');
    });
}
