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
import type { ShopperBasketsV2 } from '@/scapi';
import { getBonusProductType } from '@/lib/product/product-utils';

/** Bounds the selection payload while supporting large carts in one operation. */
export const MAX_BULK_REMOVE_ITEMS = 1000;
const MAX_ITEM_ID_LENGTH = 256;

export class BulkRemoveInputError extends Error {}

/** Parse repeated opaque line IDs without accepting file values or silent coercion. */
export function parseBulkRemoveItemIds(formData: FormData): string[] {
    const values = formData.getAll('itemId');
    if (
        values.length === 0 ||
        values.length > MAX_BULK_REMOVE_ITEMS ||
        values.some(
            (value) =>
                typeof value !== 'string' ||
                value.length === 0 ||
                value.length > MAX_ITEM_ID_LENGTH ||
                value.trim() !== value ||
                Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
        )
    ) {
        throw new BulkRemoveInputError('Invalid item selection');
    }
    const ids = values as string[];
    if (new Set(ids).size !== ids.length) throw new BulkRemoveInputError('Duplicate item selection');
    return ids;
}

/**
 * Restrict removal to unambiguous top-level lines in the authenticated basket.
 * Nested bundle children cannot be removed independently. Send only IDs/zero
 * quantities so gifts, measured amounts and unselected line fields stay native.
 */
export function getBulkRemovalItems(basket: ShopperBasketsV2.schemas['Basket'], itemIds: readonly string[]) {
    const currentIds = new Map<string, number>();
    const automaticBonusIds = new Set<string>();
    for (const item of basket.productItems ?? []) {
        if (item.itemId) currentIds.set(item.itemId, (currentIds.get(item.itemId) ?? 0) + 1);
        if (item.itemId && getBonusProductType(item, basket.bonusDiscountLineItems) === 'auto') {
            automaticBonusIds.add(item.itemId);
        }
    }
    if (itemIds.length === 0 || itemIds.some((id) => currentIds.get(id) !== 1 || automaticBonusIds.has(id))) {
        throw new BulkRemoveInputError('Selected items are no longer available');
    }
    return itemIds.map((itemId) => ({ itemId, quantity: 0 }));
}
