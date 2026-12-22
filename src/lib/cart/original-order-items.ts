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
import type { ShopperOrders } from '@/scapi';

type OrderItem = NonNullable<ShopperOrders.schemas['Order']['productItems']>[number];
export type OriginalLineSelector = {
    itemId?: string;
    productId: string;
    optionItems?: { optionId: string; optionValueId: string }[];
};

export function canonicalOptions(value: unknown): string | undefined {
    if (value === undefined) return '[]';
    if (!Array.isArray(value)) return undefined;
    const ids = new Set<string>();
    const pairs: [string, string][] = [];
    for (const option of value) {
        if (
            !option ||
            typeof option !== 'object' ||
            typeof option.optionId !== 'string' ||
            !option.optionId ||
            typeof option.optionValueId !== 'string' ||
            !option.optionValueId ||
            ids.has(option.optionId)
        )
            return undefined;
        ids.add(option.optionId);
        pairs.push([option.optionId, option.optionValueId]);
    }
    return JSON.stringify(pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function parseOriginalLineSelector(raw: FormDataEntryValue | null): OriginalLineSelector | undefined {
    if (typeof raw !== 'string') return undefined;
    try {
        const value: unknown = JSON.parse(raw);
        if (
            !value ||
            typeof value !== 'object' ||
            !('productId' in value) ||
            typeof value.productId !== 'string' ||
            !value.productId
        )
            return undefined;
        if ('itemId' in value && (typeof value.itemId !== 'string' || !value.itemId)) return undefined;
        const optionItems = 'optionItems' in value ? value.optionItems : undefined;
        if (canonicalOptions(optionItems) === undefined) return undefined;
        return value as OriginalLineSelector;
    } catch {
        return undefined;
    }
}

/** Resolve only an exact native ID or one unambiguous product/options identity from the owned original order. */
export function selectOriginalOrderLine(items: OrderItem[], selector: OriginalLineSelector): OrderItem | undefined {
    const options = canonicalOptions(selector.optionItems);
    if (options === undefined) return undefined;
    const matchesIdentity = (item: OrderItem) =>
        item.productId === selector.productId && canonicalOptions(item.optionItems) === options;
    const exactIds = selector.itemId ? items.filter((item) => item.itemId === selector.itemId) : [];
    if (exactIds.length) return exactIds.length === 1 && matchesIdentity(exactIds[0]) ? exactIds[0] : undefined;
    // An enriched line ID may differ from the original. Resolve only a unique regular line identity.
    const candidates = items.filter((item) => !item.bonusProductLineItem && matchesIdentity(item));
    return candidates.length === 1 ? candidates[0] : undefined;
}

/** A new basket would disclose these saved fields; guest repeat requires the merchant to allow them. */
export function hasGuestReorderFields(allowedFields: readonly string[]): boolean {
    return [
        'productItems.productId',
        'productItems.quantity',
        'productItems.optionItems.optionId',
        'productItems.optionItems.optionValueId',
        'productItems.bonusProductLineItem',
    ].every((field) => allowedFields.some((path) => field === path || field.startsWith(`${path}.`)));
}
