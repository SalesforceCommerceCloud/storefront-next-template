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
import { data, type ActionFunctionArgs } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getLocalInventoryContext, LocalInventoryError } from '@/lib/product/local-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { createApiClients } from '@/lib/api-clients.server';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { getBasket, updateBasketResource, basketMetadataContext } from '@/middlewares/basket.server';
import { fetchProductsByIds } from '@/lib/api/products.server';
import { getEffectiveStockLevel, hasDeferredAvailability } from '@/lib/product/inventory-utils';
import type { ReorderActionResponse, AdjustedOrderItem, SkippedOrderItem } from '@/routes/types/action-responses';
import { parseOriginalLineSelector, selectOriginalOrderLine, canonicalOptions } from '@/lib/cart/original-order-items';
import {
    ApiError,
    InventoryQuantityError,
    aggregateInventoryQuantities,
    type ShopperBasketsV2,
    type ShopperProducts,
} from '@/scapi';
import { fetchOriginalReorderOrder, OriginalOrderAccessError } from '@/lib/cart/original-reorder-order.server';
import { getLogger } from '@/lib/logger.server';
import { getNativeQuantityRules as getQuantityRules, isValidQuantity, normalizeQuantity } from '@/lib/product/quantity';

export type ReorderQuantityMode = 'exact' | 'available';

/**
 * Server action for reordering a previous order by order number.
 *
 * Fetches the original order, checks real-time inventory for each line item,
 * and adds all orderable items to the basket in one SCAPI call.
 * Items that can't be fulfilled are returned in `skippedItems`; items added at
 * a reduced quantity (when `quantityMode=available`) are returned in `adjustedItems`.
 */
export const createReorderAction = () => async (args: ActionFunctionArgs) => {
    const { request, context } = args;
    const logger = getLogger(context);
    if (request.method !== 'POST')
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.METHOD_NOT_ALLOWED, message: 'Expected POST' }),
            },
            { status: 405 }
        );
    if (!(getConfig(context).pages.orderDetail?.allowReorders ?? false)) {
        logger.warn('Order access audit', {
            category: 'order-audit',
            action: 'reorder',
            outcome: 'denied',
            actor: 'shopper',
            target: 'orders',
            reason: 'disabled',
            timestamp: new Date().toISOString(),
        });
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.NOT_ORDERABLE, message: 'Reordering is disabled' }),
            },
            { status: 403 }
        );
    }
    let fd: FormData;
    try {
        fd = await request.formData();
    } catch {
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.INVALID_INPUT, message: 'Invalid form data' }),
            },
            { status: 400 }
        );
    }
    const rawOrderNo = fd.get('orderNo');
    const orderNo = typeof rawOrderNo === 'string' ? rawOrderNo : '';
    if (!orderNo)
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.REQUIRED_FIELD, message: 'orderNo is required' }),
            },
            { status: 400 }
        );
    let order;
    try {
        order = await fetchOriginalReorderOrder(request, context, orderNo);
    } catch (error) {
        const status =
            error instanceof CommerceContextError
                ? error.status
                : error instanceof InventoryQuantityError
                  ? 400
                  : error instanceof LocalInventoryError
                    ? error.status
                    : error instanceof ApiError
                      ? error.status
                      : error instanceof OriginalOrderAccessError
                        ? error.status
                        : 500;
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'The order is unavailable' }),
            },
            { status }
        );
    }
    const rawMode = fd.get('quantityMode');
    const lineRequested = fd.has('orderItem');
    const orderItem = lineRequested ? parseOriginalLineSelector(fd.get('orderItem')) : undefined;
    const quantityMode: ReorderQuantityMode = !lineRequested && rawMode === 'available' ? 'available' : 'exact';
    const clients = createApiClients(context);
    try {
        const local = getLocalInventoryContext(context);

        // Promotional bonus awards must be re-evaluated by the new basket, never bought as ordinary lines.
        const originalItems = order?.productItems ?? [];
        let productItems = originalItems.filter((item) => !item.bonusProductLineItem);
        if (lineRequested) {
            const selected = orderItem ? selectOriginalOrderLine(originalItems, orderItem) : undefined;
            if (!selected || selected.bonusProductLineItem) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: 'The original order line is unavailable or ambiguous',
                        }),
                    },
                    { status: 400 }
                );
            }
            productItems = [selected];
        }
        if (productItems.length === 0) {
            return data<ReorderActionResponse>({ success: true, skippedItems: [] });
        }

        // Every original line targets the default shipment. Combine the complete native
        // product/options request before applying today's grid, stock or basket-merge rules.
        const requestGroups = new Map<string, typeof productItems>();
        for (const [index, item] of productItems.entries()) {
            const identity = canonicalOptions(item.optionItems);
            const key =
                item.productId && identity !== undefined
                    ? JSON.stringify([item.productId, identity])
                    : JSON.stringify(['invalid', index]);
            const group = requestGroups.get(key) ?? [];
            group.push(item);
            requestGroups.set(key, group);
        }
        productItems = [...requestGroups.values()].map((group) => {
            const first = group[0];
            if (group.length === 1 || !first.productId) return first;
            return { ...first, quantity: aggregateInventoryQuantities(group).get(first.productId) };
        });

        // 2. Fetch real-time product data with availability
        const productIds = productItems
            .map((item) => item.productId)
            .filter((id): id is string => typeof id === 'string');
        const products = await fetchProductsByIds(context, productIds, { expand: ['availability', 'options'] });
        const productsById: Record<string, ShopperProducts.schemas['Product']> = Object.fromEntries(
            products.map((p) => [p.id, p])
        );

        // 3. Partition items into orderable / skipped / adjusted
        const skippedItems: SkippedOrderItem[] = [];
        const adjustedItems: AdjustedOrderItem[] = [];
        const payload: ShopperBasketsV2.schemas['ProductItem'][] = [];

        for (const item of productItems) {
            const productId = item.productId;
            if (!productId) continue;

            const savedOptions = item.optionItems?.map(({ optionId, optionValueId }) => ({
                optionId,
                optionValueId,
            }));
            // Grocery repeats use only the verified original Commerce document.
            const requestedQuantity = item.quantity;
            if (typeof requestedQuantity !== 'number' || !Number.isFinite(requestedQuantity)) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: 'The original order quantity is unavailable',
                        }),
                    },
                    { status: 400 }
                );
            }
            const productName = item.productName ?? undefined;
            const product = productsById[productId];

            if (!product) {
                skippedItems.push({ productId, productName, requestedQuantity, reason: ErrorCode.NOT_FOUND });
                continue;
            }

            // Never silently discard an old option or substitute today's default for the saved choice.
            const optionIds = new Set<string>();
            const optionsValid = (savedOptions ?? []).every(({ optionId, optionValueId }) => {
                if (!optionId || !optionValueId || optionIds.has(optionId)) return false;
                optionIds.add(optionId);
                return product.options?.some(
                    (option) => option.id === optionId && option.values?.some((value) => value.id === optionValueId)
                );
            });
            if (!optionsValid) {
                skippedItems.push({ productId, productName, requestedQuantity, reason: ErrorCode.NOT_ORDERABLE });
                continue;
            }

            if (!isValidQuantity(requestedQuantity, getQuantityRules(product))) {
                skippedItems.push({ productId, productName, requestedQuantity, reason: ErrorCode.NOT_ORDERABLE });
                logger.info('CartReorder: saved amount no longer matches the catalog', {
                    productId,
                    requestedQuantity,
                });
                continue;
            }

            if (!product.inventory?.orderable) {
                skippedItems.push({ productId, productName, requestedQuantity, reason: ErrorCode.NOT_ORDERABLE });
                continue;
            }

            const stockLevel = getEffectiveStockLevel({ product, isPickup: false, variant: null });
            const deferred = !local && hasDeferredAvailability(product.inventory);

            if (stockLevel <= 0 && !deferred) {
                skippedItems.push({ productId, productName, requestedQuantity, reason: ErrorCode.OUT_OF_STOCK });
                continue;
            }

            if (!deferred && stockLevel < requestedQuantity) {
                if (quantityMode === 'exact') {
                    skippedItems.push({
                        productId,
                        productName,
                        requestedQuantity,
                        reason: ErrorCode.INSUFFICIENT_QUANTITY,
                    });
                    continue;
                }
                const availableRules = getQuantityRules(product, stockLevel);
                const addedQuantity = normalizeQuantity(stockLevel, availableRules);
                if (!isValidQuantity(addedQuantity, availableRules)) {
                    skippedItems.push({
                        productId,
                        productName,
                        requestedQuantity,
                        reason: ErrorCode.INSUFFICIENT_QUANTITY,
                    });
                    continue;
                }
                adjustedItems.push({ productId, productName, requestedQuantity, addedQuantity });
                payload.push({
                    productId,
                    quantity: addedQuantity,
                    shipmentId: 'me',
                    ...(savedOptions ? { optionItems: savedOptions } : {}),
                });
                continue;
            }

            payload.push({
                productId,
                quantity: requestedQuantity,
                shipmentId: 'me',
                ...(savedOptions ? { optionItems: savedOptions } : {}),
            });
        }

        // If every line was skipped, return without touching the basket
        if (payload.length === 0) {
            return data<ReorderActionResponse>({ success: true, skippedItems, adjustedItems });
        }

        // Authorize and validate saved quantities/options before basket hydration can create anything.
        const resource = await getBasket(context, { ensureBasket: false });
        let basket = resource.current;
        if (!basket) {
            const existingId = resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
            basket = { productItems: [] };
            if (existingId) {
                try {
                    basket = (await clients.shopperBasketsV2.getBasket({ params: { path: { basketId: existingId } } }))
                        .data;
                } catch (error) {
                    // Confirmed missing only: native hydration recovers after validation below.
                    if (!(error instanceof ApiError && error.status === 404)) throw error;
                }
            }
        }
        const validateMergedBasket = (targetBasket: ShopperBasketsV2.schemas['Basket']) => {
            const pickupShipmentIds = new Set<string>();
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            for (const shipment of targetBasket.shipments ?? []) {
                if (shipment.shipmentId && shipment.c_fromStoreId) pickupShipmentIds.add(shipment.shipmentId);
            }
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
            // SCAPI merges matching product/options into the default shipment. Validate the resulting
            // line, including prior basket quantities and multiple original lines, before the one write.
            const accepted: typeof payload = [];
            for (const item of payload) {
                const productId = item.productId;
                if (!productId) continue;
                const product = productsById[productId];
                const identity = canonicalOptions(item.optionItems);
                const merged = [...(targetBasket.productItems ?? []), ...accepted]
                    .filter(
                        (existing) =>
                            !existing.bonusProductLineItem &&
                            existing.productId === item.productId &&
                            (existing.shipmentId ?? 'me') === 'me' &&
                            canonicalOptions(existing.optionItems) === identity
                    )
                    .reduce((sum, existing) => sum + (existing.quantity ?? Number.NaN), item.quantity ?? 0);
                const targetInventoryId = local?.inventoryId ?? product.inventory?.id;
                let inventoryAmbiguous = pickupShipmentIds.has('me') && !local;
                const existingDemand = (targetBasket.productItems ?? []).filter((existing) => {
                    if (existing.productId !== productId) return false;
                    const pickup = Boolean(existing.shipmentId && pickupShipmentIds.has(existing.shipmentId));
                    if (existing.inventoryId && targetInventoryId) {
                        if (existing.inventoryId === targetInventoryId) return true;
                        if (pickup) return false;
                        inventoryAmbiguous = true;
                        return false;
                    }
                    if (existing.inventoryId || pickup) {
                        inventoryAmbiguous = true;
                        return false;
                    }
                    // A delivery line without an inventory override uses the native site inventory.
                    return true;
                });
                const allSkuQuantity = [...existingDemand, ...accepted, item]
                    .filter((existing) => existing.productId === productId)
                    .reduce((sum, existing) => sum + (existing.quantity ?? Number.NaN), 0);
                const stock = getEffectiveStockLevel({ product, isPickup: false, variant: null });
                const deferred = !local && hasDeferredAvailability(product.inventory);
                const reason =
                    inventoryAmbiguous || !isValidQuantity(merged, getQuantityRules(product))
                        ? ErrorCode.NOT_ORDERABLE
                        : !deferred && (!Number.isFinite(allSkuQuantity) || allSkuQuantity > stock + 1e-8)
                          ? ErrorCode.INSUFFICIENT_QUANTITY
                          : undefined;
                if (reason) {
                    skippedItems.push({
                        productId,
                        productName: product.name,
                        requestedQuantity: item.quantity ?? 0,
                        reason,
                    });
                    const adjustmentIndex = adjustedItems.findIndex(
                        (entry) => entry.productId === productId && entry.addedQuantity === item.quantity
                    );
                    if (adjustmentIndex >= 0) adjustedItems.splice(adjustmentIndex, 1);
                } else accepted.push(item);
            }
            payload.splice(0, payload.length, ...accepted);
        };
        validateMergedBasket(basket);
        if (!payload.length) return data<ReorderActionResponse>({ success: true, skippedItems, adjustedItems: [] });

        // Validate the full SKU budget before any write, then use the trusted preparing list.
        await assertLocalBasketStock(context, basket, [...(basket.productItems ?? []), ...payload], {
            signal: request.signal,
        });
        if (local)
            payload.forEach((item) => {
                item.inventoryId = local.inventoryId;
            });

        // Create a missing basket only after every read and validation has completed.
        let basketId = basket.basketId;
        if (!basketId) {
            const recovered = (await getBasket(context)).current;
            if (recovered?.basketId) {
                // Native quota recovery may return an existing basket rather than an empty one.
                // Recheck its actual quantities/options/inventory before the only add call.
                basket = recovered;
                validateMergedBasket(basket);
                if (!payload.length)
                    return data<ReorderActionResponse>({ success: true, skippedItems, adjustedItems: [] });
                await assertLocalBasketStock(context, basket, [...(basket.productItems ?? []), ...payload], {
                    signal: request.signal,
                });
                basketId = basket.basketId;
            }
        }
        if (!basketId)
            return data(
                {
                    success: false,
                    error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'Basket unavailable' }),
                },
                { status: 404 }
            );
        // 4. Add all orderable items in one SCAPI call
        const { data: updatedBasket } = await clients.shopperBasketsV2.addItemToBasket({
            params: { path: { basketId } },
            body: payload,
        });

        // Sync only the native basket returned by the single add call.
        updateBasketResource(context, updatedBasket);
        logger.info('CartReorder: items added', {
            addedItemCount: payload.length,
            skippedItemCount: skippedItems.length,
        });

        return data<ReorderActionResponse>({ success: true, basket: updatedBasket, skippedItems, adjustedItems });
    } catch (error) {
        const status =
            error instanceof CommerceContextError
                ? error.status
                : error instanceof InventoryQuantityError
                  ? 400
                  : error instanceof LocalInventoryError
                    ? error.status
                    : error instanceof ApiError
                      ? error.status
                      : error instanceof OriginalOrderAccessError
                        ? error.status
                        : 500;
        logger.warn('CartReorder: failed', { status });
        // Preserve the native basket-action handoff, including store confirmation metadata.
        if (error instanceof CommerceContextError) {
            return data(
                { ...(error.change ?? { success: false, code: error.code }), error: createActionError({ error }) },
                { status: error.status, headers: { 'Cache-Control': 'private, no-store' } }
            );
        }
        return data({ success: false, error: createActionError({ error }) }, { status });
    }
};
