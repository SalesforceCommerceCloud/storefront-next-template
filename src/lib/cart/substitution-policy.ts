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
    InventoryQuantityError,
    aggregateInventoryQuantities,
    hasInventoryStock,
    type ShopperBasketsV2,
    type ShopperProducts,
} from '@/scapi';

type Basket = ShopperBasketsV2.schemas['Basket'];
type Line = ShopperBasketsV2.schemas['ProductItem'];
type Product = Partial<ShopperProducts.schemas['Product']>;

/** The portable item PATCH contract covers variations of one native master.
 * Unrelated products require explicit merchant verification of the target tenant's behavior.
 */
export function canPatchCartReplacement(source: Product, candidate: Product, crossProductVerified = false): boolean {
    return (
        crossProductVerified ||
        !!(
            source.type?.variant &&
            candidate.type?.variant &&
            source.master?.masterId &&
            source.master.masterId === candidate.master?.masterId
        )
    );
}

/** Keep site delivery aligned with native ATS/orderability; explicit local lists require physical stock. */
export function hasSubstitutionStock(
    inventory: ShopperProducts.schemas['Inventory'] | null | undefined,
    quantity: number | undefined,
    explicitInventory = false
): boolean {
    if (!Number.isFinite(quantity) || (quantity ?? 0) <= 0) return false;
    if (explicitInventory) return hasInventoryStock(inventory, quantity);
    return !!(
        inventory?.orderable === true &&
        Number.isFinite(inventory.ats) &&
        (inventory.ats ?? -1) >= 0 &&
        (inventory.ats ?? 0) >= (quantity ?? 0)
    );
}

/** Native bundle quantities already include their parent quantity; inherit only inventory assignment. */
export function substitutionDemand(
    basket: Basket,
    source: Line,
    productId: string,
    defaultInventoryId?: string,
    wholeCart = false
) {
    const assigned = (
        items: Line[],
        inherited?: string
    ): { productId?: string; quantity?: number; inventoryId?: string }[] =>
        items.flatMap((item) => {
            const inventoryId = item.inventoryId ?? inherited;
            return [
                { productId: item.productId, quantity: item.quantity, inventoryId },
                ...assigned(item.bundledProductItems ?? [], inventoryId),
            ];
        });
    const others = assigned((basket.productItems ?? []).filter((item) => item.itemId !== source.itemId)).filter(
        (item) =>
            wholeCart ||
            (item.inventoryId ?? defaultInventoryId ?? '') === (source.inventoryId ?? defaultInventoryId ?? '')
    );
    return aggregateInventoryQuantities([...others, { productId, quantity: source.quantity }]).get(productId);
}

/** Use explicit native assignment or validated selected-store decoration; never fall back to another list. */
function substitutionInventory(source: Line, product: Product, selectedInventoryId?: string) {
    const inventoryId =
        selectedInventoryId ??
        (typeof product.c_localInventoryId === 'string' ? product.c_localInventoryId : source.inventoryId);
    return inventoryId
        ? (product.inventories?.find((record) => record.id === inventoryId) ??
              (product.inventory?.id === inventoryId ? product.inventory : undefined))
        : product.inventory;
}

/** Merchant policy: only supported lines with a known native stock shortage need replacement.
 * Missing stock is unknown, not an out-of-stock signal. Other cart verification UI handles that state.
 */
export function needsCartSubstitution(
    basket: Basket,
    source: Line | undefined,
    product: Product,
    selectedInventoryId?: string,
    verifiedRetainedLine = false
): boolean {
    if (
        !source?.itemId ||
        !source.productId ||
        product.id !== source.productId ||
        !(product.type?.item || product.type?.variant) ||
        product.type?.bundle ||
        product.type?.set ||
        product.options?.length ||
        source.optionItems?.length ||
        source.bonusProductLineItem ||
        source.bundledProductItems?.length ||
        !Number.isFinite(source.quantity) ||
        (source.quantity ?? 0) <= 0
    )
        return false;
    return hasCartStockShortage(basket, source, product, selectedInventoryId, verifiedRetainedLine);
}

/** A concrete native site-delivery assignment still uses ATS. Local/pickup pools require physical stock. */
export function isPhysicalSubstitutionInventory(
    basket: Basket,
    source: Line,
    product: Product,
    selectedInventoryId?: string
): boolean {
    if (selectedInventoryId || typeof product.c_localInventoryId === 'string') return true;
    if (basket.shipments?.some((shipment) => shipment.shipmentId === source.shipmentId && shipment.c_fromStoreId))
        return true;
    return !!source.inventoryId && source.inventoryId !== product.inventory?.id;
}

/** Known stock shortage only; source shape support is checked separately. */
export function hasCartStockShortage(
    basket: Basket,
    source: Line | undefined,
    product: Product,
    selectedInventoryId?: string,
    verifiedRetainedLine = false
): boolean {
    if (
        !source?.itemId ||
        !source.productId ||
        product.id !== source.productId ||
        !Number.isFinite(source.quantity) ||
        (source.quantity ?? 0) <= 0
    )
        return false;
    const localId =
        selectedInventoryId ??
        (typeof product.c_localInventoryId === 'string' ? product.c_localInventoryId : undefined);
    // Only a server-verified retained line or bound review assessment may bridge an old assignment.
    // This presentation predicate never authorizes a mutation; the server verifies native provenance.
    if (localId && source.inventoryId !== localId && !verifiedRetainedLine) return false;
    const physical = isPhysicalSubstitutionInventory(basket, source, product, localId);
    const inventory = physical ? substitutionInventory(source, product, localId) : product.inventory;
    if (
        !inventory ||
        typeof inventory.orderable !== 'boolean' ||
        (physical
            ? !Number.isFinite(inventory.stockLevel) || (inventory.ats !== undefined && !Number.isFinite(inventory.ats))
            : !Number.isFinite(inventory.ats))
    )
        return false;
    try {
        const demand = substitutionDemand(basket, source, source.productId, product.inventory?.id, !!localId);
        return !hasSubstitutionStock(inventory, demand, physical);
    } catch (error) {
        if (error instanceof InventoryQuantityError) return false;
        throw error;
    }
}

export class CartSubstitutionError extends Error {
    constructor(
        public readonly code: string,
        public readonly status: number
    ) {
        super(code);
        this.name = 'CartSubstitutionError';
    }
}
