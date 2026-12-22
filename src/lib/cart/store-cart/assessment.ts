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
import {
    type ShopperBasketsV2,
    type InventoryRecord,
    aggregateInventoryQuantities,
    hasInventoryStock,
    hasUsableInventoryStock,
} from '@/scapi';

type Item = ShopperBasketsV2.schemas['ProductItem'];
export type StoreCartSelection = {
    siteId: string;
    storeId: string;
    inventoryId: string;
    fulfillmentMode: 'pickup' | 'delivery';
    contextRevision: string;
};
export type StoreCartLineStatus =
    | 'available'
    | 'unavailable'
    | 'insufficient-quantity'
    | 'needs-inventory-update'
    | 'unverified';
export type StoreCartComponent = {
    itemId?: string;
    productId: string;
    name: string;
    quantity: number;
    skuQuantity: number;
    availableQuantity?: number;
    inventoryMatches: boolean;
    status: StoreCartLineStatus;
    options: { optionId: string; value: string }[];
    /** Native nested lines; quantities are already extended by their parent quantity. */
    components?: StoreCartComponent[];
};
export type StoreCartLine = StoreCartComponent & { itemId: string };
export type StoreCartInventoryAssessment = {
    status: 'ready' | 'needs-attention' | 'unverified';
    /** Stock/inventory readiness only. Never a checkout authorization or a mutation lease. */
    inventoryReady: boolean;
    lines: StoreCartLine[];
};
export type StoreCartAssessment = StoreCartInventoryAssessment & {
    selection: StoreCartSelection;
    basketId: string;
    assessmentId: string;
    observedAt: number;
};
/** Presentation association only: compare a server assessment with the visible native basket/selection.
 * A match is not a write lease, financial verification or checkout authorization.
 */
export function isStoreCartAssessmentForBasket(
    assessment: StoreCartAssessment,
    basket: ShopperBasketsV2.schemas['Basket'],
    selection: StoreCartSelection
): boolean {
    const items = basket.productItems ?? [];
    if (
        !assessment ||
        !assessment.assessmentId ||
        !basket.basketId ||
        assessment.basketId !== basket.basketId ||
        !Array.isArray(items) ||
        !Array.isArray(assessment.lines) ||
        items.some((item) => !item) ||
        assessment.lines.some((line) => !line) ||
        assessment.lines.length !== items.length ||
        !assessment.selection ||
        !(['siteId', 'storeId', 'inventoryId', 'fulfillmentMode', 'contextRevision'] as const).every(
            (key) => !!selection[key] && assessment.selection[key] === selection[key]
        ) ||
        new Set(items.map((item) => item.itemId)).size !== items.length ||
        new Set(assessment.lines.map((line) => line.itemId)).size !== assessment.lines.length
    )
        return false;
    const matches = (item: Item, line: StoreCartComponent, inherited?: string): boolean => {
        const children = item.bundledProductItems ?? [];
        const components = line.components ?? [];
        return (
            line.itemId === item.itemId &&
            line.productId === item.productId &&
            line.quantity === item.quantity &&
            line.inventoryMatches === storeCartItemInventoryMatches(item, selection.inventoryId, inherited) &&
            Array.isArray(components) &&
            components.length === children.length &&
            children.every(
                (child, index) =>
                    !!components[index] && matches(child, components[index], item.inventoryId ?? inherited)
            ) &&
            Array.isArray(line.options) &&
            line.options.every((option) => !!option && !!option.optionId && typeof option.value === 'string') &&
            (item.optionItems ?? []).every(
                (option) => !!option && !!option.optionId && typeof option.optionValueId === 'string'
            ) &&
            JSON.stringify(line.options.map((option) => JSON.stringify([option.optionId, option.value])).sort()) ===
                JSON.stringify(
                    (item.optionItems ?? [])
                        .map((option) => JSON.stringify([option.optionId, option.optionValueId]))
                        .sort()
                )
        );
    };
    return (
        assessment.inventoryReady ===
            assessment.lines.every((line) => line.status === 'available' && line.inventoryMatches) &&
        items.every((item) => assessment.lines.some((line) => !!item.itemId && matches(item, line)))
    );
}

/** A failed current-cart verification. Consumers must handle unknown codes as unverified state.
 */
export class StoreCartError extends Error {
    constructor(
        public readonly code: string,
        public readonly status: number
    ) {
        super(code);
        this.name = 'StoreCartError';
    }
}

/** Native child quantities are cart totals, not per-parent multipliers. Include parents when they have native stock records.
 */
export function flattenStoreCartItems(items: readonly Item[]): Item[] {
    return items.flatMap((item) => [item, ...flattenStoreCartItems(item.bundledProductItems ?? [])]);
}

/** Omitted child inventory inherits from its native parent; explicit child assignments must also match. */
function storeCartItemInventoryMatches(item: Item, inventoryId: string, inherited?: string): boolean {
    const assigned = item.inventoryId ?? inherited;
    const children = item.bundledProductItems ?? [];
    return (
        (children.length ? !assigned || assigned === inventoryId : assigned === inventoryId) &&
        children.every((child) => storeCartItemInventoryMatches(child, inventoryId, assigned))
    );
}

/**
 * Assess each owned root against one destination. Native bundle components share the aggregate SKU
 * budget with ordinary lines and other bundles. A shortage retains the whole family; no ingredient
 * quantities, prices or substitutions are invented. Missing parent stock is allowed only for a native
 * bundle with verified components; every leaf requires authoritative destination stock.
 */
export function assessStoreCartItems(
    items: readonly Item[],
    inventoryId: string,
    records: ReadonlyMap<string, InventoryRecord>
): StoreCartInventoryAssessment {
    const all = flattenStoreCartItems(items);
    const ids = all.flatMap((item) => (item.itemId ? [item.itemId] : []));
    if (
        !inventoryId ||
        items.some((item) => !item.itemId) ||
        new Set(ids).size !== ids.length ||
        all.some(
            (item) =>
                !item.productId ||
                !Number.isFinite(item.quantity) ||
                (item.quantity ?? 0) <= 0 ||
                item.optionItems?.some((option) => !option.optionId || option.optionValueId === undefined)
        )
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
    const quantities = aggregateInventoryQuantities(all);
    const severity: StoreCartLineStatus[] = [
        'available',
        'needs-inventory-update',
        'insufficient-quantity',
        'unavailable',
        'unverified',
    ];
    const assess = (item: Item, inherited?: string): StoreCartComponent => {
        if (!item.productId || item.quantity === undefined) throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
        const assigned = item.inventoryId ?? inherited;
        const children = item.bundledProductItems ?? [];
        const components = children.map((child) => assess(child, assigned));
        const skuQuantity = quantities.get(item.productId);
        if (skuQuantity === undefined) throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
        const record = records.get(item.productId);
        const invalid =
            record &&
            (record.id !== inventoryId ||
                typeof record.orderable !== 'boolean' ||
                !Number.isFinite(record.stockLevel) ||
                (record.stockLevel ?? -1) < 0 ||
                (record.ats !== undefined && (!Number.isFinite(record.ats) || record.ats < 0)));
        const availableQuantity =
            record && !invalid && record.stockLevel !== undefined
                ? record.orderable
                    ? Math.min(record.stockLevel, record.ats ?? record.stockLevel)
                    : 0
                : undefined;
        const inventoryMatches = storeCartItemInventoryMatches(item, inventoryId, inherited);
        const ownStatus: StoreCartLineStatus = invalid
            ? 'unverified'
            : !record && children.length
              ? inventoryMatches
                  ? 'available'
                  : 'needs-inventory-update'
              : !record || !hasUsableInventoryStock(record)
                ? 'unavailable'
                : !hasInventoryStock(record, skuQuantity)
                  ? 'insufficient-quantity'
                  : !inventoryMatches
                    ? 'needs-inventory-update'
                    : 'available';
        const status = [ownStatus, ...components.map((child) => child.status)].reduce((worst, next) =>
            severity.indexOf(next) > severity.indexOf(worst) ? next : worst
        );
        return {
            ...(item.itemId ? { itemId: item.itemId } : {}),
            productId: item.productId,
            name: item.productName || item.productId,
            quantity: item.quantity,
            skuQuantity,
            availableQuantity: components.length && status !== 'available' ? undefined : availableQuantity,
            inventoryMatches,
            status,
            options: (item.optionItems ?? []).map((option) => {
                if (!option.optionId || option.optionValueId === undefined)
                    throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
                return { optionId: option.optionId, value: option.optionValueId };
            }),
            ...(components.length ? { components } : {}),
        };
    };
    const lines = items.map((item): StoreCartLine => {
        if (!item.itemId) throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
        return { ...assess(item), itemId: item.itemId };
    });
    const inventoryReady = lines.every((line) => line.status === 'available');
    return {
        inventoryReady,
        status: lines.some((line) => line.status === 'unverified')
            ? 'unverified'
            : inventoryReady
              ? 'ready'
              : 'needs-attention',
        lines,
    };
}
