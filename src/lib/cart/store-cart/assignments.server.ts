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
import { stableHash as hash } from '@/lib/stable-hash.server';
import { createLogger, type Logger } from '@/lib/logger';
import {
    type Clients,
    type ShopperBasketsV2,
    aggregateInventoryQuantities,
    fetchInventoryRecords,
    hasInventoryStock,
} from '@/scapi';
import { StoreCartError, assessStoreCartItems, flattenStoreCartItems } from '@/lib/cart/store-cart/assessment';
function requireValue<T>(value: T | undefined | null): T {
    if (value === undefined || value === null) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    return value;
}
type Basket = ShopperBasketsV2.schemas['Basket'];
type Item = ShopperBasketsV2.schemas['ProductItem'];
type Shipment = ShopperBasketsV2.schemas['Shipment'];
export type BasketAssignmentDestination = {
    shipmentId: string;
    /** Creation is explicit; the ID must have been selected server-side before entry. */
    create?: boolean;
    attributes?: Record<`c_${string}`, string | null>;
    /** PUT semantics: {} explicitly clears ordinary address fields. Omission preserves. */
    shippingAddress?: ShopperBasketsV2.schemas['OrderAddress'];
    shippingMethodId?: string;
};
export type BasketItemAssignment = {
    itemId: string;
    productId: string;
    quantity: number;
    shipmentId: string;
    /** Omission preserves the native assignment; it does not clear pickup inventory. */
    inventoryId?: string;
};
/** Native writes may omit fields returned by GET. Compare supplied response fields, while the
 * authoritative readback independently checks owner, payments and purchased content against source. */
function matchesReadback(expected: unknown, actual: unknown): boolean {
    if (expected === null || typeof expected !== 'object') return expected === actual;
    if (Array.isArray(expected))
        return (
            Array.isArray(actual) &&
            expected.length === actual.length &&
            expected.every((value, index) => matchesReadback(value, actual[index]))
        );
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    return Object.entries(expected)
        .filter(([, value]) => value !== undefined)
        .every(([key, value]) => matchesReadback(value, (actual as Record<string, unknown>)[key]));
}
const custom = (value: object) => Object.fromEntries(Object.entries(value).filter(([k]) => k.startsWith('c_')));
const lineIdentity = (item: Item): unknown => ({
    itemId: item.itemId,
    productId: item.productId,
    quantity: item.quantity,
    itemText: item.itemText,
    productListItem: item.productListItem,
    gift: item.gift,
    giftMessage: item.giftMessage,
    options: [...(item.optionItems ?? [])]
        .sort((a, b) => a.optionId.localeCompare(b.optionId) || a.optionValueId.localeCompare(b.optionValueId))
        .map((option) => ({
            optionId: option.optionId,
            optionValueId: option.optionValueId,
            content: lineIdentity(option),
        })),
    custom: custom(item),
    bonusProductLineItem: item.bonusProductLineItem,
    bundledProductItems: item.bundledProductItems?.map(lineIdentity),
});
function validFamily(item: Item): boolean {
    return (
        !!item.productId &&
        Number.isFinite(item.quantity) &&
        (item.quantity ?? 0) > 0 &&
        !item.optionItems?.some((o) => !o.optionId || o.optionValueId === undefined) &&
        (item.bundledProductItems ?? []).every(validFamily)
    );
}
/** Children are native-owned: only the requested root assignment may propagate through the family. */
function familyAssignmentsAllowed(
    item: Item,
    original: Item,
    move?: BasketItemAssignment,
    inheritedInventory?: string
): boolean {
    return (
        [original.shipmentId, ...(move ? [move.shipmentId] : [])].includes(item.shipmentId) &&
        [
            original.inventoryId ?? null,
            ...(original.inventoryId === undefined && inheritedInventory ? [inheritedInventory] : []),
            ...(move?.inventoryId !== undefined ? [move.inventoryId] : []),
        ].includes(item.inventoryId ?? null) &&
        (item.bundledProductItems ?? []).every((child, index) => {
            const prior = original.bundledProductItems?.[index];
            return !!prior && familyAssignmentsAllowed(child, prior, move, original.inventoryId ?? inheritedInventory);
        })
    );
}
function familyAssigned(item: Item, original: Item, move: BasketItemAssignment, nested = false): boolean {
    return (
        (item.shipmentId === move.shipmentId ||
            (nested && item.shipmentId === undefined && original.shipmentId === undefined)) &&
        (move.inventoryId === undefined ||
            item.inventoryId === move.inventoryId ||
            (nested && item.inventoryId === undefined && original.inventoryId === undefined)) &&
        (item.bundledProductItems ?? []).every((child, index) => {
            const prior = original.bundledProductItems?.[index];
            return !!prior && familyAssigned(child, prior, move, true);
        })
    );
}
// OrderAddress.fullName is native-derived from name fields; id is native-owned. Compare writable fields only.
const addressFields = [
    'address1',
    'address2',
    'city',
    'companyName',
    'countryCode',
    'firstName',
    'jobTitle',
    'lastName',
    'phone',
    'postBox',
    'postalCode',
    'salutation',
    'secondName',
    'stateCode',
    'suffix',
    'suite',
    'title',
] as const;
const blank = (value: unknown) => value === undefined || value === null || value === '';
function addressMatches(
    actual: Shipment['shippingAddress'],
    expected: NonNullable<Shipment['shippingAddress']>
): boolean {
    // Commerce can retain an empty address object/ID after PUT {}. Never use vacuous every({}) matching.
    return (
        addressFields.every((k) => (blank(expected[k]) ? blank(actual?.[k]) : actual?.[k] === expected[k])) &&
        Object.entries(custom(expected)).every(([k, v]) => actual?.[k] === v)
    );
}
function attributesMatch(actual: Shipment, expected: BasketAssignmentDestination['attributes']) {
    return Object.entries(expected ?? {}).every(([k, v]) => (v === null ? blank(actual[k]) : actual[k] === v));
}
const shipmentIdentity = (shipment: Shipment) => ({
    id: shipment.shipmentId,
    address: shipment.shippingAddress,
    method: shipment.shippingMethod?.id,
    custom: custom(shipment),
});
const basketIdentity = (basket: Basket) => ({
    id: basket.basketId,
    currency: basket.currency,
    customer: basket.customerInfo,
    billing: basket.billingAddress,
    coupons: [...(basket.couponItems ?? [])].map((c) => [c.couponItemId, c.code]).sort(),
    gifts: basket.giftCertificateItems,
    payments: basket.paymentInstruments,
    custom: custom(basket),
});
export type BasketAssignmentPlan = {
    basket: Basket;
    destinations: readonly BasketAssignmentDestination[];
    assignments: readonly BasketItemAssignment[];
    removeEmptyShipmentIds?: readonly string[];
};
/** Pure preflight for callers which change qualification before applying the basket plan.
 */
export function assertBasketAssignmentPlan({
    basket: source,
    destinations: targets,
    assignments: moves,
    removeEmptyShipmentIds = [],
}: BasketAssignmentPlan): void {
    const invalid = (): never => {
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    };
    const ordinary = (source.productItems ?? []).filter((i) => !i.bonusProductLineItem);
    const sourceItems = new Map(ordinary.map((i) => [i.itemId, i]));
    const sourceShipments = new Map((source.shipments ?? []).map((s) => [s.shipmentId, s]));
    const targetMap = new Map(targets.map((t) => [t.shipmentId, t]));
    const moveMap = new Map(moves.map((m) => [m.itemId, m]));
    if (
        source.temporaryBasket ||
        ordinary.some((i) => !i.itemId || !validFamily(i)) ||
        sourceShipments.size !== (source.shipments ?? []).length ||
        targets.some((t) => Object.keys(t.attributes ?? {}).some((k) => !k.startsWith('c_')))
    )
        invalid();
    if (
        !source.basketId ||
        !source.currency ||
        sourceItems.size !== (source.productItems ?? []).filter((i) => !i.bonusProductLineItem).length ||
        targetMap.size !== targets.length ||
        moveMap.size !== moves.length ||
        targets.some(
            (t) => !t.shipmentId || (t.create ? sourceShipments.has(t.shipmentId) : !sourceShipments.has(t.shipmentId))
        ) ||
        removeEmptyShipmentIds.some((id) => id === 'me' || targetMap.has(id) || !sourceShipments.has(id))
    )
        invalid();
    for (const move of moves) {
        const original = sourceItems.get(move.itemId);
        if (
            !original ||
            !move.itemId ||
            !move.productId ||
            original.productId !== move.productId ||
            !Number.isFinite(move.quantity) ||
            move.quantity <= 0 ||
            original.quantity !== move.quantity ||
            !targetMap.has(move.shipmentId) ||
            (move.inventoryId !== undefined && !move.inventoryId)
        )
            invalid();
    }
}
/**
 * Apply an already authorized, request-local assignment plan using existing native lines.
 *
 * @remarks This is a native write primitive, not a confirmation endpoint. Never pass a browser plan
 * as authorization. The caller must verify owner, active basket/version, eligibility and any required
 * consent. Supply fresh bypass-cache basket reads that reject ownership/identity drift; check global
 * context and eligibility before assignment and before publishing completion. The caller also owns
 * destination policy, aggregate stock preflight and payment restrictions. This helper performs no pricing rules, Shopper Context,
 * payment, order or account writes and does not persist a resume journal. Fresh reads detect observed
 * conflicts, not concurrent-write fencing. A lost response is inspected once, never blindly replayed.
 * Logs attribute the operation to the native basket owner, which the caller must match to its session.
 * Actor/basket/shipment identifiers are hashed; item counts refer to root product lines, not quantities.
 */
export async function applyBasketAssignments({
    clients,
    basket,
    destinations,
    assignments,
    readBasket,
    signal,
    removeEmptyShipmentIds = [],
    logger = createLogger(),
}: {
    clients: Pick<Clients, 'shopperBasketsV2'>;
    basket: Basket;
    destinations: readonly BasketAssignmentDestination[];
    assignments: readonly BasketItemAssignment[];
    readBasket: () => Promise<Basket>;
    signal?: AbortSignal;
    removeEmptyShipmentIds?: readonly string[];
    /** Pass the request logger for correlation. Log only redacted targets and operation outcomes. */
    logger?: Pick<Logger, 'debug' | 'info' | 'warn'>;
}): Promise<{
    basket: Basket;
    calculation: 'verified';
}> {
    const invalid = (): never => {
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    };
    const stale = (): never => {
        throw new StoreCartError('STORE_CART_STALE', 409);
    };
    assertBasketAssignmentPlan({ basket, destinations, assignments, removeEmptyShipmentIds });
    const source = structuredClone(basket);
    const logContext = {
        actor: source.customerInfo?.customerId ? hash(source.customerInfo.customerId) : null,
        target: hash(source.basketId),
    };
    const targets = structuredClone(destinations);
    const moves = structuredClone(assignments);
    const sourceItems = new Map(
        (source.productItems ?? []).filter((i) => !i.bonusProductLineItem).map((i) => [i.itemId, i])
    );
    const sourceShipments = new Map((source.shipments ?? []).map((s) => [s.shipmentId, s]));
    const targetMap = new Map(targets.map((t) => [t.shipmentId, t]));
    const moveMap = new Map(moves.map((m) => [m.itemId, m]));
    const creating = new Set<string>(),
        removed = new Set<string>();
    const verify = (current: Basket) => {
        if (hash(basketIdentity(current)) !== hash(basketIdentity(source))) stale();
        const ordinary = (current.productItems ?? []).filter((i) => !i.bonusProductLineItem);
        if (ordinary.length !== sourceItems.size || new Set(ordinary.map((i) => i.itemId)).size !== ordinary.length)
            stale();
        for (const item of ordinary) {
            const original = sourceItems.get(item.itemId),
                move = moveMap.get(item.itemId ?? '');
            if (!original) return stale();
            if (hash(lineIdentity(item)) !== hash(lineIdentity(original))) stale();
            if (!familyAssignmentsAllowed(item, original, move)) stale();
        }
        const actual = new Map((current.shipments ?? []).map((s) => [s.shipmentId, s]));
        if (actual.size !== (current.shipments ?? []).length) stale();
        for (const [id, original] of sourceShipments) {
            const shipment = actual.get(id),
                target = targetMap.get(id);
            if (!shipment) {
                if (!removed.has(id)) stale();
                continue;
            }
            if (!target) {
                if (hash(shipmentIdentity(shipment)) !== hash(shipmentIdentity(original))) stale();
                continue;
            }
            if (
                hash(shipment.shippingAddress) !== hash(original.shippingAddress) &&
                (target.shippingAddress === undefined ||
                    !addressMatches(shipment.shippingAddress, target.shippingAddress))
            )
                stale();
            if (
                shipment.shippingMethod?.id !== original.shippingMethod?.id &&
                shipment.shippingMethod?.id !== target.shippingMethodId
            )
                stale();
            const allKeys = new Set([
                ...Object.keys(custom(original)),
                ...Object.keys(custom(shipment)),
                ...Object.keys(target.attributes ?? {}),
            ]);
            for (const k of allKeys) {
                if (shipment[k] === original[k]) continue;
                const planned = target.attributes?.[k as `c_${string}`];
                if (planned === undefined || (planned === null ? !blank(shipment[k]) : shipment[k] !== planned))
                    stale();
            }
        }
        for (const [id, shipment] of actual) {
            if (sourceShipments.has(id)) continue;
            const target = targetMap.get(id);
            if (!target?.create || !creating.has(id)) return stale();
            if (
                shipment.shippingAddress !== undefined &&
                (target.shippingAddress === undefined ||
                    !addressMatches(shipment.shippingAddress, target.shippingAddress))
            )
                stale();
            if (shipment.shippingMethod?.id !== undefined && shipment.shippingMethod.id !== target.shippingMethodId)
                stale();
            for (const [k, v] of Object.entries(custom(shipment))) {
                const planned = target.attributes?.[k as `c_${string}`];
                if (planned === undefined || (planned === null ? !blank(v) : v !== planned)) stale();
            }
        }
        return current;
    };
    const read = async () => {
        signal?.throwIfAborted();
        const observed = await readBasket();
        signal?.throwIfAborted();
        return verify(observed);
    };
    let current = await read();
    let verifiedWrites = 0;
    const writeAndInspect = async (
        write: () => Promise<unknown>,
        matches: (state: Basket) => boolean,
        action = 'basket.assignment.update',
        details: { itemCount?: number; shipmentId?: string } = {}
    ) => {
        let failure: unknown;
        try {
            signal?.throwIfAborted();
            await write();
        } catch (e) {
            failure = e;
        }
        const audit = {
            ...logContext,
            action,
            attemptedItemCount: details.itemCount ?? 0,
            ...(details.shipmentId === undefined ? {} : { shipmentTarget: hash(details.shipmentId) }),
        };
        try {
            current = await read();
            if (!matches(current)) {
                if (failure instanceof Error) throw failure;
                invalid();
            }
            verifiedWrites++;
            logger.debug('Basket assignment write', {
                ...audit,
                outcome: 'verified',
                affectedItemCount: details.itemCount ?? 0,
                timestamp: new Date().toISOString(),
            });
        } catch (error) {
            logger.warn('Basket assignment write', {
                ...audit,
                outcome: 'unverified',
                timestamp: new Date().toISOString(),
            });
            throw error;
        }
    };
    const client = clients.shopperBasketsV2;
    for (const target of targets) {
        const path = { basketId: requireValue(source.basketId), shipmentId: target.shipmentId };
        if (target.create) {
            creating.add(target.shipmentId);
            await writeAndInspect(
                () =>
                    client.createShipmentForBasket({
                        params: { path: { basketId: requireValue(source.basketId) } },
                        body: { shipmentId: target.shipmentId },
                        signal,
                    }),
                (state) => !!state.shipments?.some((s) => s.shipmentId === target.shipmentId)
            );
        }
        const lookup = () =>
            requireValue(requireValue(current.shipments).find((s) => s.shipmentId === target.shipmentId));
        if (!attributesMatch(lookup(), target.attributes))
            await writeAndInspect(
                () =>
                    client.updateShipmentForBasket({
                        params: { path },
                        body: { shipmentId: target.shipmentId, ...target.attributes },
                        signal,
                    }),
                (state) =>
                    attributesMatch(
                        requireValue(requireValue(state.shipments).find((s) => s.shipmentId === target.shipmentId)),
                        target.attributes
                    )
            );
        if (target.shippingAddress !== undefined && !addressMatches(lookup().shippingAddress, target.shippingAddress))
            await writeAndInspect(
                () =>
                    client.updateShippingAddressForShipment({
                        params: { path, query: { useAsBilling: false } },
                        body: requireValue(target.shippingAddress),
                        signal,
                    }),
                (state) =>
                    addressMatches(
                        requireValue(requireValue(state.shipments).find((s) => s.shipmentId === target.shipmentId))
                            .shippingAddress,
                        requireValue(target.shippingAddress)
                    )
            );
        if (target.shippingMethodId) {
            const { data: methods } = await client.getShippingMethodsForShipment({ params: { path }, signal });
            if (!methods.applicableShippingMethods?.some((m) => m.id === target.shippingMethodId)) invalid();
            current = await read();
            if (lookup().shippingMethod?.id !== target.shippingMethodId)
                await writeAndInspect(
                    () =>
                        client.updateShippingMethodForShipment({
                            params: { path },
                            body: { id: requireValue(target.shippingMethodId) },
                            signal,
                        }),
                    (state) =>
                        requireValue(state.shipments).find((s) => s.shipmentId === target.shipmentId)?.shippingMethod
                            ?.id === target.shippingMethodId
                );
        }
    }
    const assigned = (state: Basket, move: BasketItemAssignment) =>
        state.productItems?.some((i) => {
            const original = sourceItems.get(move.itemId);
            return i.itemId === move.itemId && !!original && familyAssigned(i, original, move);
        }) === true;
    const pending = moves.filter((m) => !assigned(current, m));
    if (pending.length)
        await writeAndInspect(
            () =>
                client.updateItemsInBasket({
                    params: { path: { basketId: requireValue(source.basketId) } },
                    body: pending.map((m) => ({ ...m })),
                    signal,
                }),
            (state) => moves.every((m) => assigned(state, m)),
            'basket.assignment.update',
            { itemCount: pending.length }
        );
    for (const id of removeEmptyShipmentIds) {
        current = await read();
        const occupied =
            (current.productItems ?? []).some((i) => i.shipmentId === id) ||
            (current.giftCertificateItems ?? []).some((i) => i.shipmentId === id);
        if (occupied || !current.shipments?.some((s) => s.shipmentId === id)) continue;
        removed.add(id);
        await writeAndInspect(
            () =>
                client.removeShipmentFromBasket({
                    params: { path: { basketId: requireValue(source.basketId), shipmentId: id } },
                    signal,
                }),
            (state) => !state.shipments?.some((s) => s.shipmentId === id),
            'basket.shipment.remove',
            { shipmentId: id }
        );
    }
    const targetsMatch = (state: Basket) =>
        targets.every((target) => {
            const shipment = state.shipments?.find((s) => s.shipmentId === target.shipmentId);
            return (
                !!shipment &&
                attributesMatch(shipment, target.attributes) &&
                (target.shippingAddress === undefined ||
                    addressMatches(shipment.shippingAddress, target.shippingAddress)) &&
                (target.shippingMethodId === undefined || shipment.shippingMethod?.id === target.shippingMethodId)
            );
        });
    current = await read();
    if (!targetsMatch(current) || !moves.every((m) => assigned(current, m))) stale();
    let calculated: Basket;
    try {
        ({ data: calculated } = await client.updateBasket({
            params: { path: { basketId: requireValue(source.basketId) } },
            body: { currency: source.currency },
            signal,
        }));
    } catch (error) {
        // Inspect for conflict, but GET cannot attest a calculation whose response was lost.
        await read();
        throw error;
    }
    current = await read();
    if (
        calculated.basketId !== source.basketId ||
        !matchesReadback(calculated, current) ||
        !targetsMatch(current) ||
        !moves.every((m) => assigned(current, m))
    )
        stale();
    logger.info('Basket assignment completed', {
        ...logContext,
        action: 'basket.assignment',
        outcome: 'verified',
        affectedItemCount: pending.length,
        removedShipmentTargets: [...removed].map((id) => hash(id)),
        verifiedWrites,
        timestamp: new Date().toISOString(),
    });
    return { basket: current, calculation: 'verified' };
}

/** Reconcile only Commerce-owned bonus lines after ordinary assignment/calculation. Never select a new gift.
 * Native promotion calculation may add/remove bonus lines; purchased lines, coupons, payments and
 * shopper-entered basket data must remain unchanged. Unknown writes are inspected once, never replayed.
 */
export async function reconcileBasketBonusAssignments({
    clients,
    basket,
    readBasket,
    destination,
    sourceShipmentId,
    requireAvailable = false,
    logger = createLogger(),
    removeEmptyShipmentIds = [],
    signal,
}: {
    clients: Pick<Clients, 'shopperBasketsV2' | 'shopperAvailability'>;
    basket: Basket;
    readBasket: () => Promise<Basket>;
    destination: { shipmentId: string; inventoryId: string };
    /** Omission reconciles the whole basket. A source limits writes to that group's native gifts. */
    sourceShipmentId?: string;
    /** Fail before gift writes when target stock cannot cover every scoped gift and existing target demand. */
    requireAvailable?: boolean;
    /** Use the request logger through nested assignment and cleanup writes. */
    logger?: Pick<Logger, 'debug' | 'info' | 'warn'>;
    removeEmptyShipmentIds?: readonly string[];
    signal?: AbortSignal;
}): Promise<{ basket: Basket; calculation: 'verified' }> {
    if (sourceShipmentId !== undefined && !basket.shipments?.some((group) => group.shipmentId === sourceShipmentId))
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const scopedGiftIds = new Set(
        (basket.productItems ?? [])
            .filter((line) => line.bonusProductLineItem && line.shipmentId === sourceShipmentId)
            .map((line) => line.itemId)
    );
    const scopedGift = (line: Item) =>
        !!line.bonusProductLineItem &&
        (sourceShipmentId === undefined || line.shipmentId === sourceShipmentId || scopedGiftIds.has(line.itemId));
    const giftContent = (line: Item) => hash([lineIdentity(line), line.bonusDiscountLineItemId]);
    const scopedGiftContent = new Map(
        (basket.productItems ?? []).filter(scopedGift).map((line) => [line.itemId, giftContent(line)])
    );
    const ordinary = (value: Basket) => (value.productItems ?? []).filter((line) => !line.bonusProductLineItem);
    // Financial fields can change during native gift calculation, so purchased identity/assignment
    // is checked separately from prices and adjustments.
    const content = (value: Basket) =>
        hash([
            basketIdentity(value),
            ordinary(value).map((line) => [
                lineIdentity(line),
                line.shipmentId,
                line.inventoryId,
                flattenStoreCartItems(line.bundledProductItems ?? []).map((child) => [
                    lineIdentity(child),
                    child.inventoryId,
                    child.shipmentId,
                ]),
            ]),
            ...(sourceShipmentId === undefined
                ? []
                : [
                      (value.productItems ?? [])
                          .filter((line) => line.bonusProductLineItem && !scopedGift(line))
                          .map((line) => [
                              lineIdentity(line),
                              line.bonusDiscountLineItemId,
                              line.shipmentId,
                              line.inventoryId,
                          ]),
                      (value.shipments ?? [])
                          .filter(
                              (group) =>
                                  group.shipmentId !== sourceShipmentId && group.shipmentId !== destination.shipmentId
                          )
                          .map(shipmentIdentity),
                  ]),
        ]);
    const expected = content(basket);
    const read = async () => {
        signal?.throwIfAborted();
        const value = await readBasket();
        if (
            content(value) !== expected ||
            !value.shipments?.some((group) => group.shipmentId === destination.shipmentId)
        )
            throw new StoreCartError('STORE_CART_STALE', 409);
        for (const line of value.productItems ?? [])
            if (scopedGift(line)) {
                if (
                    sourceShipmentId !== undefined &&
                    scopedGiftContent.has(line.itemId) &&
                    scopedGiftContent.get(line.itemId) !== giftContent(line)
                )
                    throw new StoreCartError('STORE_CART_STALE', 409);
                scopedGiftIds.add(line.itemId);
                scopedGiftContent.set(line.itemId, giftContent(line));
            }
        return value;
    };
    let current = await read();
    // Scoped changes consume target inventory only for lines already assigned to it and gifts being moved.
    // Native child quantities are totals and inherit inventory only when their own assignment is omitted.
    const demandItems = (items: readonly Item[], inherited?: string): Item[] =>
        items.flatMap((line) => {
            const inventoryId = line.inventoryId ?? inherited;
            return [
                ...(sourceShipmentId === undefined || inventoryId === destination.inventoryId || scopedGift(line)
                    ? [line]
                    : []),
                ...demandItems(line.bundledProductItems ?? [], inventoryId),
            ];
        });
    const demand = demandItems(current.productItems ?? []);
    const quantities = aggregateInventoryQuantities(demand);
    const records = await fetchInventoryRecords(
        clients.shopperAvailability,
        demand.map((line) => line.productId ?? ''),
        destination.inventoryId
    );
    const gifts = (current.productItems ?? []).filter(scopedGift);
    const assessment = assessStoreCartItems(
        sourceShipmentId === undefined ? (current.productItems ?? []) : gifts,
        destination.inventoryId,
        records
    );
    if (assessment.status === 'unverified') throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const assertGiftEntitlement = (line: Item, state: Basket) => {
        if (
            line.bonusDiscountLineItemId &&
            !state.bonusDiscountLineItems?.some((entitlement) => entitlement.id === line.bonusDiscountLineItemId)
        )
            throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
        if (line.bonusDiscountLineItemId) {
            const entitlement = state.bonusDiscountLineItems?.find((item) => item.id === line.bonusDiscountLineItemId);
            const chosen = (state.productItems ?? [])
                .filter(
                    (item) => item.bonusProductLineItem && item.bonusDiscountLineItemId === line.bonusDiscountLineItemId
                )
                .reduce((sum, item) => sum + (item.quantity ?? 0), 0);
            if (!Number.isFinite(entitlement?.maxBonusItems) || chosen > (entitlement?.maxBonusItems ?? 0))
                throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
        }
    };
    const moves = (current.productItems ?? [])
        .filter(scopedGift)
        .map((line) => {
            if (!line.itemId || !line.productId || !line.quantity || line.bundledProductItems?.length)
                throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            assertGiftEntitlement(line, current);
            const status = assessment.lines.find((item) => item.itemId === line.itemId)?.status;
            const available =
                (status === 'available' || status === 'needs-inventory-update') &&
                hasInventoryStock(records.get(line.productId), quantities.get(line.productId) ?? 0);
            if (requireAvailable && !available) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            return {
                itemId: line.itemId,
                productId: line.productId,
                options: hash(line.optionItems),
                quantity: line.quantity,
                shipmentId: destination.shipmentId,
                inventoryId: available ? destination.inventoryId : (line.inventoryId ?? destination.inventoryId),
            };
        })
        .filter((move) => {
            const line = current.productItems?.find((item) => item.itemId === move.itemId);
            return line?.shipmentId !== move.shipmentId || line.inventoryId !== move.inventoryId;
        });
    for (const move of moves) {
        current = await read();
        const gift = current.productItems?.find((line) => line.itemId === move.itemId);
        if (!gift) continue; // Native recalculation can remove a no-longer-earned gift.
        if (
            !gift.bonusProductLineItem ||
            gift.quantity !== move.quantity ||
            gift.productId !== move.productId ||
            hash(gift.optionItems) !== move.options
        )
            throw new StoreCartError('STORE_CART_STALE', 409);
        let failure: unknown;
        try {
            await clients.shopperBasketsV2.updateItemInBasket({
                params: { path: { basketId: requireValue(current.basketId), itemId: move.itemId } },
                body: { quantity: move.quantity, shipmentId: move.shipmentId, inventoryId: move.inventoryId },
                signal,
            });
        } catch (error) {
            failure = error;
        }
        current = await read();
        const observed = current.productItems?.find((line) => line.itemId === move.itemId);
        if (observed && (observed.shipmentId !== move.shipmentId || observed.inventoryId !== move.inventoryId))
            throw failure instanceof Error ? failure : new StoreCartError('STORE_CART_UNVERIFIED', 503);
    }
    current = await read();
    // Reuse ordinary native calculation and safe empty-group cleanup. This never removes a
    // group occupied by a newly generated gift or a gift-certificate purchase.
    const result = await applyBasketAssignments({
        clients,
        basket: current,
        destinations: [],
        assignments: [],
        readBasket: read,
        logger,
        removeEmptyShipmentIds: removeEmptyShipmentIds.filter(
            (id) =>
                id !== 'me' &&
                (sourceShipmentId === undefined || id === sourceShipmentId) &&
                id !== destination.shipmentId &&
                current.shipments?.some((group) => group.shipmentId === id)
        ),
        signal,
    });
    if (sourceShipmentId !== undefined)
        for (const line of result.basket.productItems ?? [])
            if (scopedGift(line)) assertGiftEntitlement(line, result.basket);
    const finalQuantities = aggregateInventoryQuantities(demandItems(result.basket.productItems ?? []));
    if (
        result.basket.productItems?.some(
            (line) =>
                scopedGift(line) &&
                (line.shipmentId !== destination.shipmentId ||
                    !line.inventoryId ||
                    (requireAvailable &&
                        (line.inventoryId !== destination.inventoryId ||
                            !line.productId ||
                            !hasInventoryStock(records.get(line.productId), finalQuantities.get(line.productId) ?? 0))))
        )
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    return result;
}
