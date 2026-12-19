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
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { scaleInventoryQuantity } from '@/scapi';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getActiveDeliveryShipments, getSingleDeliveryShipment } from '@/lib/cart/shipments';
import { applyFulfillmentAssignments } from '@/lib/cart/fulfillment-change.server';
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';
import { randomUUID } from 'node:crypto';
import { PickupShipmentStoreConflictError } from '@/extensions/bopis/lib/api/shipment.server';
import { getStoreInventoryId } from '@/extensions/bopis/lib/api/stores.server';
import { createBasketSuccessResponse, type BasketActionResponse } from '@/routes/types/action-responses';
import { data, type RouterContextProvider } from 'react-router';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { getLogger } from '@/lib/logger.server';
import { isSiteOutOfStock, isStoreOutOfStock } from '@/lib/product/inventory-utils';
import { rejectUnconfirmedStoreChange } from '@/extensions/bopis/lib/actions/store-context-guard.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getBasketFulfillmentModes, wouldMixFulfillment } from '@/lib/cart/fulfillment-policy';
import type { CartItemUpdateData } from '@/lib/cart/basket-schemas';

type DeliveryOptionResponse = ReturnType<typeof data<BasketActionResponse>>;

/**
 * Handles delivery option changes for cart items.
 * Moves shipment or updates delivery option based on provided data.
 * Returns a response if the delivery option is handled, or null to fall back to default handler.
 */
export async function handleCartItemDeliveryOptionChange(
    input: CartItemUpdateData,
    context: Readonly<RouterContextProvider>
): Promise<DeliveryOptionResponse | null> {
    const { itemId, productId, quantity, deliveryOption } = input;
    const storeId = input.storeId?.trim();
    const requestedInventoryId = input.inventoryId?.trim();
    let inventoryId = requestedInventoryId;

    if (!deliveryOption) return null;
    const confirmationRequired = rejectUnconfirmedStoreChange(context);
    if (confirmationRequired) return confirmationRequired;

    try {
        const basketResource = await getBasket(context);
        const freshBasket = basketResource.current;
        if (!freshBasket?.basketId) {
            return data(
                {
                    success: false,
                    error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'Basket ID is required.' }),
                },
                { status: 404 }
            );
        }
        const existingItem = freshBasket.productItems?.find((item) => item.itemId === itemId);
        if (!existingItem || !existingItem.productId) {
            return data(
                {
                    success: false,
                    error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'Cart item not found.' }),
                },
                { status: 404 }
            );
        }
        // Existing mixed baskets can be repaired one line at a time. Reject introducing a mix
        // before shipment helpers can create or retarget anything.
        if (
            getConfig(context)?.pages?.cart?.allowMixedFulfillment === false &&
            getBasketFulfillmentModes(freshBasket).size < 2 &&
            wouldMixFulfillment(freshBasket, deliveryOption, itemId)
        ) {
            const { t } = getTranslation(context);
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: t('cart:mixedFulfillmentRestricted'),
                    }),
                },
                { status: 409 }
            );
        }
        const local = getLocalInventoryContext(context);
        if (deliveryOption === 'delivery') inventoryId = local?.inventoryId;
        const clients = createApiClients(context);
        if (deliveryOption === 'pickup') {
            if (!storeId || !requestedInventoryId) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.REQUIRED_FIELD,
                            message: 'Store and inventory ID required for pickup.',
                        }),
                    },
                    { status: 400 }
                );
            }
            const storeInventoryId = await getStoreInventoryId(context, storeId);
            if (!storeInventoryId || storeInventoryId !== requestedInventoryId) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: 'Pickup store and inventory do not match',
                        }),
                    },
                    { status: 400 }
                );
            }
            inventoryId = storeInventoryId;
        }

        // Reject a write that would exceed available stock before it reaches the basket. SCAPI does not enforce
        // inventory on updateItemInBasket, so an over-quantity line stays in the basket and only fails later at
        // order creation with a generic error. A fulfillment swap is over-stock even at the same quantity: moving a
        // line to pickup at a store that stocks fewer units than the line quantity breaches store stock, and the
        // client dropdown cannot catch it (it renders before a store is selected). Check the pool the swap targets:
        // store inventory for pickup, site ats for delivery.
        const targetProductId = productId || existingItem?.productId;
        const logger = getLogger(context);
        if (targetProductId && !local) {
            let stockLookupFailed = false;
            let product;
            try {
                const { data: productsData } = await clients.shopperProducts.getProducts({
                    params: {
                        query: {
                            ids: [targetProductId],
                            expand: ['availability'],
                            // A pickup line is bound to a store's inventory, not site ats. Request the store's
                            // inventory record so isStoreOutOfStock can read its stockLevel.
                            ...(deliveryOption === 'pickup' && inventoryId ? { inventoryIds: [inventoryId] } : {}),
                        },
                    },
                });
                product = productsData?.data?.[0];
            } catch (error) {
                // A transient product-service failure must not block a fulfillment change SCAPI would otherwise
                // accept. Fail open: log and fall through to the write. The place-order backstop still catches a
                // genuine out-of-stock at checkout.
                stockLookupFailed = true;
                logger.warn('CartItemDeliveryOption: availability lookup failed, allowing update', {
                    itemId,
                    targetProductId,
                    error,
                });
            }
            const outOfStock =
                deliveryOption === 'pickup'
                    ? isStoreOutOfStock(product, inventoryId, quantity)
                    : isSiteOutOfStock(product, quantity);
            // A missing product document (empty result for a delisted/unknown SKU) is also a reject: we must not
            // write an unchecked quantity that only fails later at order creation. A set/bundle parent carries no
            // top-level inventory block, so isSiteOutOfStock would treat it as out of stock — leave that to SCAPI.
            const isMissingProduct = !stockLookupFailed && !product;
            const isBundleWithoutSiteInventory = deliveryOption === 'delivery' && !!product && !product.inventory;
            if (!stockLookupFailed && (isMissingProduct || (!isBundleWithoutSiteInventory && outOfStock))) {
                logger.info('CartItemDeliveryOption: rejected over-stock fulfillment change', {
                    itemId,
                    targetProductId,
                    quantity,
                    deliveryOption,
                });
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.OUT_OF_STOCK,
                            message:
                                deliveryOption === 'pickup'
                                    ? 'Requested quantity exceeds available store stock'
                                    : 'Requested quantity exceeds available stock',
                        }),
                    },
                    { status: 422 }
                );
            }
        }

        await assertLocalBasketStock(
            context,
            freshBasket,
            (freshBasket.productItems ?? []).map((item) =>
                item.itemId === itemId
                    ? {
                          ...item,
                          productId: productId || item.productId,
                          quantity,
                          inventoryId,
                          bundledProductItems: item.bundledProductItems?.map((child) => ({
                              ...child,
                              inventoryId,
                              quantity: scaleInventoryQuantity(child.quantity ?? 0, quantity, item.quantity ?? 0),
                          })),
                      }
                    : item
            )
        );

        const destinations = [];
        let targetShipmentId: string;
        if (deliveryOption === 'pickup' && storeId) {
            const pickupGroups = (freshBasket.shipments ?? []).filter(
                (group) =>
                    group.c_fromStoreId ||
                    (group.shipmentId === 'pickup' &&
                        !freshBasket.productItems?.some(
                            (item) => item.shipmentId === group.shipmentId && item.itemId !== itemId
                        ))
            );
            const hasConflictingStore = pickupGroups.some(
                (group) =>
                    group.c_fromStoreId &&
                    group.c_fromStoreId !== storeId &&
                    freshBasket.productItems?.some(
                        (item) => item.shipmentId === group.shipmentId && item.itemId !== itemId
                    )
            );
            if (hasConflictingStore) throw new PickupShipmentStoreConflictError();
            const pickup =
                pickupGroups.find((group) => group.c_fromStoreId === storeId) ??
                pickupGroups.find((group) => group.shipmentId === existingItem.shipmentId) ??
                pickupGroups[0];
            targetShipmentId =
                pickup?.shipmentId ??
                (freshBasket.shipments?.some((group) => group.shipmentId === 'pickup')
                    ? `Shipment_${randomUUID().replaceAll('-', '')}`
                    : 'pickup');
            destinations.push(
                await preparePickupDestination(context, {
                    basket: freshBasket,
                    storeId,
                    shipmentId: targetShipmentId,
                    create: !pickup,
                })
            );
        } else {
            const requestedTarget = input.targetShipmentId?.trim();
            const createNew = input.deliveryDestination === 'new';
            const explicitTarget = requestedTarget
                ? freshBasket.shipments?.find((group) => group.shipmentId === requestedTarget && !group.c_fromStoreId)
                : undefined;
            if (requestedTarget && (!explicitTarget || createNew)) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: getTranslation(context).t('extBopis:cart.chooseDeliveryDestination'),
                        }),
                    },
                    { status: 400 }
                );
            }
            if (!createNew && !explicitTarget && getActiveDeliveryShipments(freshBasket).length > 1) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.CONFLICT,
                            message: getTranslation(context).t('extBopis:cart.chooseDeliveryDestination'),
                        }),
                    },
                    { status: 409 }
                );
            }
            const delivery = createNew ? undefined : (explicitTarget ?? getSingleDeliveryShipment(freshBasket));
            targetShipmentId = delivery?.shipmentId ?? `Shipment_${randomUUID().replaceAll('-', '')}`;
            destinations.push({ shipmentId: targetShipmentId, create: !delivery });
        }
        const result = await applyFulfillmentAssignments(context, {
            basket: freshBasket,
            destinations,
            assignments: [
                {
                    itemId,
                    productId: productId || existingItem.productId,
                    quantity,
                    shipmentId: targetShipmentId,
                    ...(inventoryId ? { inventoryId } : {}),
                },
            ],
        });
        const basket = { data: result.basket };
        updateBasketResource(context, basket.data);
        return data(createBasketSuccessResponse(basket.data));
    } catch (error) {
        if (error instanceof PickupShipmentStoreConflictError) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: error.message,
                    }),
                },
                { status: 409 }
            );
        }
        if (error instanceof StoreCartError) {
            const stale = error.code === 'STORE_CART_STALE';
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: stale ? ErrorCode.CONFLICT : ErrorCode.OPERATION_FAILED,
                        message: getTranslation(context).t('errors:genericTryAgain'),
                    }),
                },
                { status: stale ? 409 : 500 }
            );
        }
        return data({ success: false, error: createActionError({ error }, context) }, { status: 500 });
    }
}
