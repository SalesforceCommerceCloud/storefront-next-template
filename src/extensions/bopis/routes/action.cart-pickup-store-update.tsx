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
// React Router
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import type { Route } from './+types/action.cart-pickup-store-update';
import { data } from 'react-router';
import { rejectUnconfirmedStoreChange } from '@/extensions/bopis/lib/actions/store-context-guard.server';

// Middlewares
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';

// Utils
import { fetchProductsByIds } from '@/lib/api/products.server';
import { createBasketSuccessResponse, type BasketActionResponse } from '@/routes/types/action-responses';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';

import { applyFulfillmentAssignments } from '@/lib/cart/fulfillment-change.server';
import { preparePickupDestination } from '@/extensions/bopis/lib/api/pickup-destination.server';
import { isStoreOutOfStock } from '@/lib/product/inventory-utils';
import { getPickupShipment, getPickupProductItemsForStore } from '@/extensions/bopis/lib/basket-utils';
import { pickupStoreUpdateSchema, parsePickupStoreUpdateFromFormData } from '@/lib/cart/basket-schemas';
import { getStoreInventoryId } from '@/extensions/bopis/lib/api/stores.server';

/**
 * Server action for changing the pickup store for all pickup items in the basket.
 *
 * This action handles changing the pickup store for all items currently set for store pickup.
 * It performs the following operations:
 * - Validates the request method (PATCH only)
 * - Extracts store information from form data
 * - Validates inventory availability at the new store BEFORE updating the basket
 * - Updates the shipment with the new store ID (only if validation passes)
 * - Updates all pickup items in the basket with the new inventory ID
 * - Returns standardized success/error response
 *
 * Inventory validation:
 * - Fetches product data with the new store's inventory ID
 * - Checks if all pickup items (including bundle children) are in stock at the new store
 * - Returns an error if any items are out of stock, preventing basket update
 *
 * Used by the pickup store info card component when user changes the pickup store.
 *
 * @returns Promise resolving to BasketActionResponse
 * @returns success - Boolean indicating if the operation was successful
 * @returns basket - Updated basket object (on success)
 * @returns error - Error message string (on failure, including out-of-stock validation errors)
 *
 * @throws Response with 405 status if request method is not PATCH
 * @throws Error if form data validation fails (invalid storeId or inventoryId)
 * @throws Error if no basket is found in the session
 * @throws Error if any items are out of stock at the selected store
 */
export async function action({
    request,
    context,
}: Route.ActionArgs): Promise<ReturnType<typeof data<BasketActionResponse>>> {
    if (request.method !== 'PATCH') {
        return data(
            {
                success: false,
                error: createActionError({ code: ErrorCode.METHOD_NOT_ALLOWED, message: 'Method not allowed' }),
            },
            { status: 405 }
        );
    }

    // Whole-basket switches use the explicit confirmed workflow. Otherwise this
    // action owns only the pickup group and preserves the browsing qualification.
    const confirmationRequired = rejectUnconfirmedStoreChange(context);
    if (confirmationRequired) return confirmationRequired;

    const basketResource = await getBasket(context);
    const basket = basketResource.current;
    const basketId = basket?.basketId ?? basketResource.snapshot?.basketId;

    if (!basketId) {
        return data(
            { success: false, error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'No basket found' }) },
            { status: 404 }
        );
    }

    let originalStoreId = '';
    let pickupShipmentId = '';

    try {
        const formData = await request.formData();

        // Parse and validate form data for pickup store update
        const rawData = parsePickupStoreUpdateFromFormData(formData);
        const validationResult = pickupStoreUpdateSchema.safeParse(rawData);

        if (!validationResult.success) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.REQUIRED_FIELD,
                        message: validationResult.error.issues[0]?.message || 'Store ID and inventory ID are required',
                    }),
                },
                { status: 400 }
            );
        }

        // Extract the validated fields
        const { storeId, inventoryId, storeName } = validationResult.data;

        const authoritativeInventoryId = await getStoreInventoryId(context, storeId);
        if (!authoritativeInventoryId || authoritativeInventoryId !== inventoryId) {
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

        if (!basket) {
            return data(
                { success: false, error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'No basket found' }) },
                { status: 404 }
            );
        }

        // Resolve the current pickup group before preparing the destination.
        // Validate that there's an existing pickup store before allowing change
        const pickupShipment = getPickupShipment(basket);
        if (!pickupShipment?.shipmentId || !pickupShipment?.c_fromStoreId) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.NOT_FOUND,
                        message: 'No pickup shipment found. Cannot change pickup store.',
                    }),
                },
                { status: 404 }
            );
        }
        originalStoreId = pickupShipment.c_fromStoreId as string;
        pickupShipmentId = pickupShipment.shipmentId;

        // Get pickup items from the current basket that belong to the original store
        // Since a basket has a single store pickup shipment, get items for that store
        const currentPickupItems = getPickupProductItemsForStore(basket, originalStoreId);
        const movingIds = new Set(currentPickupItems?.map((item) => item.itemId));
        const conflictingPickup = basket.shipments?.some(
            (group) =>
                group.c_fromStoreId &&
                group.c_fromStoreId !== storeId &&
                basket.productItems?.some((item) => item.shipmentId === group.shipmentId && !movingIds.has(item.itemId))
        );
        if (conflictingPickup) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: 'Pickup shipment assigned to a different store',
                    }),
                },
                { status: 409 }
            );
        }

        // Validate inventory availability before updating
        if (currentPickupItems && currentPickupItems.length > 0) {
            // Collect all product IDs (parent products only - bundles have their own inventory)
            const productIds = currentPickupItems
                .map((item) => item.productId)
                .filter((id): id is string => Boolean(id));

            const currency = (context.get(siteContext) as SiteContext).currency;

            // Fetch products with the new store's inventory ID to validate availability.
            // fetchProductsByIds dedupes the IDs and batches them under SCAPI's 24-ID getProducts
            // limit, so pickup baskets with more than 24 distinct products still validate.
            const productsArray = await fetchProductsByIds(
                context,
                productIds,
                {
                    allImages: true,
                    perPricebook: true,
                    inventoryIds: [inventoryId], // Include new store's inventory
                    ...(currency ? { currency } : {}),
                },
                { inventorySource: 'native' }
            );
            if (productsArray.length > 0) {
                const productsMap = new Map(productsArray.map((product) => [product.id, product]));

                // Validate each pickup item's inventory.
                // isStoreOutOfStock handles all product types:
                // - Regular items: checks product's own inventory
                // - Product sets: automatically checks all setProducts
                // - Bundles: checks bundle product's own inventory (bundle has its own inventory)
                const outOfStockItems: string[] = [];
                const quantities = new Map<string, number>();
                for (const item of currentPickupItems) {
                    if (item.productId)
                        quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + (item.quantity ?? 1));
                }
                for (const [productId, quantity] of quantities) {
                    const product = productsMap.get(productId);

                    if (!product) {
                        outOfStockItems.push(productId);
                        continue;
                    }

                    if (isStoreOutOfStock(product, inventoryId, quantity)) {
                        outOfStockItems.push(productId);
                    }
                }

                // If any items are out of stock, return error
                if (outOfStockItems.length > 0) {
                    // Use store name from form data, fall back to storeId if not provided
                    const displayStoreName = storeName || storeId;
                    return data(
                        {
                            success: false,
                            error: createActionError({
                                code: ErrorCode.OUT_OF_STOCK,
                                message: `Some items are out of stock at ${displayStoreName}`,
                            }),
                        },
                        { status: 422 }
                    );
                }
            }
        }

        const destination = await preparePickupDestination(context, {
            basket,
            storeId,
            shipmentId: pickupShipmentId,
            signal: request.signal,
        });
        const result = await applyFulfillmentAssignments(context, {
            basket,
            signal: request.signal,
            destinations: [destination],
            assignments: (currentPickupItems ?? [])
                .filter((item) => !item.bonusProductLineItem)
                .map((item) => {
                    if (!item.itemId || !item.productId || !item.quantity)
                        throw new StoreCartError('STORE_CART_UNVERIFIED', 409);
                    return {
                        itemId: item.itemId,
                        productId: item.productId,
                        quantity: item.quantity,
                        shipmentId: pickupShipmentId,
                        inventoryId,
                    };
                }),
            bonusDestination: {
                shipmentId: pickupShipmentId,
                inventoryId,
                sourceShipmentId: pickupShipmentId,
                requireAvailable: true,
            },
        });
        const updatedBasket = result.basket;

        // Update the basket cache to reflect the changes
        updateBasketResource(context, updatedBasket);

        return data(createBasketSuccessResponse(updatedBasket));
    } catch (error) {
        // A failed response may follow a committed move. Fresh-state reconciliation owns repair;
        // never retarget the shipment back while item assignments may already have changed.
        return data(
            { success: false, error: createActionError({ error }, context) },
            { status: error instanceof StoreCartError ? error.status : 500 }
        );
    }
}
