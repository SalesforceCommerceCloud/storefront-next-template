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

import { randomUUID } from 'node:crypto';
import { getLogger } from '@/lib/logger.server';
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import {
    applyBasketAssignments,
    reconcileBasketBonusAssignments,
    assertBasketAssignmentPlan,
    type BasketAssignmentDestination,
    type BasketItemAssignment,
} from '@/lib/cart/store-cart/assignments.server';
import { StoreCartError, assessStoreCartItems, flattenStoreCartItems } from '@/lib/cart/store-cart/assessment';
import { type ShopperBasketsV2, type ShopperProducts, fetchInventoryRecords } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { assertBasketFulfillmentPolicy } from '@/lib/cart/fulfillment-policy.server';
import { assertAssignedBasketStock } from '@/lib/cart/assigned-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { getSingleDeliveryShipment, getActiveDeliveryShipments } from '@/lib/cart/shipments';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';
type SelectedStoreInfo = { id: string; inventoryId?: string; fulfillmentMode?: 'pickup' | 'delivery' };

type Basket = ShopperBasketsV2.schemas['Basket'];
type Context = Readonly<RouterContextProvider>;
export type FulfillmentAssignmentInput = {
    basket: Basket;
    destinations: BasketAssignmentDestination[];
    assignments: BasketItemAssignment[];
    signal?: AbortSignal;
    removeEmptyShipmentIds?: string[];
    /** Only trusted whole-basket orchestration can retain shortages for explicit resolution. */
    allowUnavailable?: boolean;
    /** Native recalculated gifts follow this destination; a source limits the move to one existing group. */
    bonusDestination?: {
        shipmentId: string;
        inventoryId: string;
        sourceShipmentId?: string;
        requireAvailable?: boolean;
    };
    /** Fresh owner/identity/basket validation; the caller checks context at its write boundaries. */
    readVerifiedBasket?: () => Promise<Basket>;
};

/** Shared request-local assignment execution. No operation journal or automatic replay. */
export async function applyFulfillmentAssignments(context: Context, input: FulfillmentAssignmentInput) {
    const identity = () =>
        JSON.stringify([
            getAuth(context).customerId,
            getAuth(context).usid,
            getAuth(context).userType,
            getAuth(context).authMode,
            context.get(siteContext),
        ]);
    const original = identity();
    const clients = createApiClients(context, { readCache: 'bypass' });
    const customerId = getSessionCustomerId(context, clients);
    if (
        !customerId ||
        input.basket.customerInfo?.customerId !== customerId ||
        input.basket.temporaryBasket ||
        !input.basket.basketId
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    const basketId = input.basket.basketId;
    const readBasket = async () => {
        input.signal?.throwIfAborted();
        const data = input.readVerifiedBasket
            ? await input.readVerifiedBasket()
            : (
                  await clients.shopperBasketsV2.getBasket({
                      params: { path: { basketId } },
                      signal: input.signal,
                  })
              ).data;
        if (
            identity() !== original ||
            data.basketId !== basketId ||
            data.customerInfo?.customerId !== customerId ||
            data.temporaryBasket
        )
            throw new StoreCartError('STORE_CART_STALE', 409);
        return data;
    };
    // Omission preserves native inventory. Resolve delivery's concrete site list instead of
    // accidentally carrying a pickup list into delivery when local inventory is disabled.
    const assignments = input.assignments.map((a) => ({ ...a }));
    const unresolved = assignments.filter((a) => {
        const destination = input.destinations.find((d) => d.shipmentId === a.shipmentId);
        const prior = input.basket.shipments?.find((s) => s.shipmentId === a.shipmentId);
        const root = input.basket.productItems?.find((item) => item.itemId === a.itemId);
        const source = input.basket.shipments?.find((s) => s.shipmentId === root?.shipmentId);
        const targetStore =
            destination?.attributes && 'c_fromStoreId' in destination.attributes
                ? destination.attributes.c_fromStoreId
                : prior?.c_fromStoreId;
        return a.inventoryId === undefined && !!source?.c_fromStoreId && !targetStore;
    });
    const nativeFamilies = new Map(
        unresolved.map((assignment) => {
            const root = input.basket.productItems?.find((item) => item.itemId === assignment.itemId);
            if (!root || root.productId !== assignment.productId)
                throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
            return [assignment.itemId, root];
        })
    );
    type NativeLine = NonNullable<Basket['productItems']>[number];
    const flattenFamily = (line: NativeLine): NativeLine[] => [
        line,
        ...(line.bundledProductItems ?? []).flatMap(flattenFamily),
    ];
    const ids = [
        ...new Set(
            [...nativeFamilies.values()]
                .flatMap(flattenFamily)
                .map((line) => line.productId)
                .filter((id): id is string => !!id)
        ),
    ];
    const nativeProducts = new Map<string, ShopperProducts.schemas['Product']>();
    for (let offset = 0; offset < ids.length; offset += 24) {
        const { data } = await clients.shopperProducts.getProducts({
            params: { query: { ids: ids.slice(offset, offset + 24), expand: ['availability'] } },
            signal: input.signal,
        });
        for (const product of data.data ?? []) nativeProducts.set(product.id, product);
    }
    for (const assignment of unresolved) {
        const root = nativeFamilies.get(assignment.itemId);
        if (!root) throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
        const inventories = new Set<string>();
        for (const line of flattenFamily(root)) {
            const product = nativeProducts.get(line.productId ?? '');
            if (!product) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            const inventoryId = product.inventory?.id;
            // Only an actual native bundle family permits an inventory-less parent.
            // Every leaf still requires its own concrete site assignment, and all components must agree.
            if (!inventoryId && !line.bundledProductItems?.length)
                throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            if (inventoryId) inventories.add(inventoryId);
        }
        if (inventories.size !== 1) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
        assignment.inventoryId = [...inventories][0];
    }
    input = { ...input, assignments };
    if (
        input.bonusDestination &&
        ((!input.allowUnavailable && !input.bonusDestination.sourceShipmentId) ||
            !input.destinations.some((destination) => destination.shipmentId === input.bonusDestination?.shipmentId))
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    const proposed = structuredClone(input.basket);
    for (const destination of input.destinations) {
        const prior = proposed.shipments?.find((s) => s.shipmentId === destination.shipmentId);
        if (prior) Object.assign(prior, destination.attributes);
        else
            proposed.shipments = [
                ...(proposed.shipments ?? []),
                { shipmentId: destination.shipmentId, ...destination.attributes },
            ];
    }
    proposed.productItems = proposed.productItems?.map((item) => {
        const change = input.assignments.find((a) => a.itemId === item.itemId);
        if (!change)
            return input.bonusDestination &&
                item.bonusProductLineItem &&
                (!input.bonusDestination.sourceShipmentId ||
                    item.shipmentId === input.bonusDestination.sourceShipmentId)
                ? { ...item, shipmentId: input.bonusDestination.shipmentId }
                : item;
        const projectFamily = (line: NativeLine): NativeLine => ({
            ...line,
            shipmentId: change.shipmentId,
            inventoryId: change.inventoryId ?? line.inventoryId,
            ...(line.bundledProductItems ? { bundledProductItems: line.bundledProductItems.map(projectFamily) } : {}),
        });
        return { ...projectFamily(item), ...change };
    });
    // Permit incremental repair of an existing mix; final commerce guards still enforce policy.
    const { violatesFulfillmentPolicy } = await import('@/lib/cart/fulfillment-policy');
    if (!violatesFulfillmentPolicy(input.basket, getConfig(context).pages.cart.allowMixedFulfillment))
        assertBasketFulfillmentPolicy(context, proposed);
    if (!input.allowUnavailable) {
        if (getConfig(context).features?.localInventory?.enabled)
            await assertLocalBasketStock(
                context,
                input.basket,
                proposed.productItems,
                { readCache: 'bypass', signal: input.signal },
                proposed
            );
        else
            await assertAssignedBasketStock(
                context,
                input.basket,
                undefined,
                proposed.productItems,
                {
                    readCache: 'bypass',
                    signal: input.signal,
                },
                proposed
            );
    }
    assertBasketAssignmentPlan(input);
    const result = await applyBasketAssignments({
        clients,
        basket: input.basket,
        destinations: input.destinations,
        assignments: input.assignments,
        readBasket,
        signal: input.signal,
        logger: getLogger(context),
        removeEmptyShipmentIds: input.removeEmptyShipmentIds,
    });
    return input.bonusDestination && result.basket.productItems?.some((line) => line.bonusProductLineItem)
        ? reconcileBasketBonusAssignments({
              clients,
              basket: result.basket,
              readBasket,
              destination: input.bonusDestination,
              sourceShipmentId: input.bonusDestination.sourceShipmentId,
              requireAvailable: input.bonusDestination.requireAvailable,
              removeEmptyShipmentIds: input.removeEmptyShipmentIds,
              signal: input.signal,
              logger: getLogger(context),
          })
        : result;
}

/** Read-only whole-basket preflight. The caller changes/validates native context separately. */
export async function prepareWholeBasketFulfillment(
    context: Context,
    input: {
        basket: Basket;
        candidate: SelectedStoreInfo;
        operationId?: string;
        signal?: AbortSignal;
        allowPaymentReset?: boolean;
    }
): Promise<FulfillmentAssignmentInput> {
    const { basket, candidate, signal } = input;
    if (
        !basket.basketId ||
        (basket.paymentInstruments?.length && !input.allowPaymentReset) ||
        !candidate.inventoryId ||
        !candidate.fulfillmentMode
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
    if (getActiveDeliveryShipments(basket).length > 1)
        throw new StoreCartError('STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS', 409);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const config = getConfig(context);
    const method =
        config.features.shopperContext.storeSelection?.confirmedChanges?.shippingMethodsByCurrency[
            basket.currency ?? ''
        ]?.[candidate.fulfillmentMode];
    if (!method) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    let target: ShopperBasketsV2.schemas['Shipment'] | undefined;
    if (candidate.fulfillmentMode === 'delivery') {
        target = getSingleDeliveryShipment(basket);
    } else
        target =
            basket.shipments?.find((s) => s.c_fromStoreId === candidate.id) ??
            basket.shipments?.find(
                (s) =>
                    s.c_fromStoreId &&
                    !(basket.productItems ?? []).some((i) => i.shipmentId === s.shipmentId) &&
                    !(basket.giftCertificateItems ?? []).some((i) => i.shipmentId === s.shipmentId)
            );
    let destination: BasketAssignmentDestination = {
        shipmentId: target?.shipmentId ?? `Shipment_${(input.operationId ?? randomUUID()).replaceAll('-', '')}`,
        create: !target,
        attributes: { c_fromStoreId: candidate.fulfillmentMode === 'pickup' ? candidate.id : null },
    };
    if (candidate.fulfillmentMode === 'pickup') {
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        destination = await preparePickupDestination(context, {
            basket,
            storeId: candidate.id,
            inventoryId: candidate.inventoryId,
            shipmentId: destination.shipmentId,
            create: destination.create,
            shippingMethodId: method,
            signal,
        });
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
        if (!destination.shippingAddress) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    } else {
        const { data } = await clients.shopperStores.getStores({ params: { query: { ids: candidate.id } }, signal });
        if (!data.data?.some((store) => store.id === candidate.id && store.inventoryId === candidate.inventoryId))
            throw new StoreCartError('STORE_CART_STALE', 409);
        if (!target?.shippingMethod?.id) destination.shippingMethodId = method;
    }
    // Delivery keeps its own address/method. New delivery groups follow ordinary checkout.
    const records = await fetchInventoryRecords(
        clients.shopperAvailability,
        flattenStoreCartItems(basket.productItems ?? []).map((i) => i.productId ?? ''),
        candidate.inventoryId,
        { signal }
    );
    const assessment = assessStoreCartItems(basket.productItems ?? [], candidate.inventoryId, records);
    if (assessment.status === 'unverified') throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const assignments = (basket.productItems ?? [])
        .filter((item) => !item.bonusProductLineItem)
        .map((item) => {
            if (!item.itemId || !item.productId || !item.quantity)
                throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
            return {
                itemId: item.itemId,
                productId: item.productId,
                quantity: item.quantity,
                shipmentId: destination.shipmentId,
                ...(['available', 'needs-inventory-update'].includes(
                    assessment.lines.find((line) => line.itemId === item.itemId)?.status ?? ''
                )
                    ? { inventoryId: candidate.inventoryId }
                    : item.inventoryId
                      ? { inventoryId: item.inventoryId }
                      : {}),
            };
        });
    const prepared = {
        basket,
        destinations: [destination],
        assignments,
        signal,
        allowUnavailable: true,
        bonusDestination: { shipmentId: destination.shipmentId, inventoryId: candidate.inventoryId },
        removeEmptyShipmentIds: (basket.shipments ?? [])
            .map((s) => s.shipmentId)
            .filter((id) => id !== 'me' && id !== destination.shipmentId),
    };
    assertBasketAssignmentPlan(prepared);
    return prepared;
}
