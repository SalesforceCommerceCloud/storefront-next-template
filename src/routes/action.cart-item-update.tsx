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
import { data } from 'react-router';
import { scaleInventoryQuantity, type ShopperProducts } from '@/scapi';
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { canResolveRetainedCartLine } from '@/lib/cart/retained-substitution.server';
import { keepRetainedCartItem } from '@/lib/cart/keep-retained-item.server';
import { CartSubstitutionError } from '@/lib/cart/substitution-policy';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { BasketAction, createBasketAction } from '@/lib/cart/basket-action.server';
import { createActionError } from '@/lib/action-error-helpers.server';
import { cartItemUpdateSchema } from '@/lib/cart/basket-schemas';
import { ErrorCode } from '@/lib/error-codes';
import { isSiteOutOfStock } from '@/lib/product/inventory-utils';
import { isValidQuantity } from '@/lib/product/quantity';
import { getCartQuantityRules, needsCartQuantityRules } from '@/lib/product/cart-quantity-policy';

// @sfdc-extension-line SFDC_EXT_BOPIS
import { handleCartItemDeliveryOptionChange } from '@/extensions/bopis/lib/actions/cart-item-delivery-option-handler.server';

/** Builds the 422 out-of-stock response the guard returns when a write would breach available stock. */
const rejectOutOfStock = (message: string) =>
    data(
        {
            success: false,
            error: createActionError({ code: ErrorCode.OUT_OF_STOCK, message }),
        },
        { status: 422 }
    );

/**
 * Server action for updating a cart item (variant and/or quantity).
 *
 * This action can update:
 * - Product variant (e.g., changing color, size)
 * - Quantity
 * - Both variant and quantity
 *
 * Used by cart edit modal and cart components for updating cart items.
 */
export const action = createBasketAction(
    {
        method: 'PATCH',
        action: BasketAction.CartItemUpdate,
        parse: (fd) => ({
            itemId: fd.get('itemId')?.toString() || '',
            productId: fd.get('productId')?.toString() || undefined,
            quantity: fd.get('quantity')?.toString() || '',
            optionItems: fd.get('optionItems')?.toString() || undefined,
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            deliveryOption: fd.get('deliveryOption')?.toString() || undefined,
            targetShipmentId: fd.get('targetShipmentId')?.toString() || undefined,
            deliveryDestination: fd.get('deliveryDestination')?.toString() || undefined,
            storeId: fd.get('storeId')?.toString() || undefined,
            inventoryId: fd.get('inventoryId')?.toString() || undefined,
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        }),
    },
    async ({ input, basket, basketId, context, clients, logger, signal }) => {
        const validationResult = cartItemUpdateSchema.safeParse(input);

        if (!validationResult.success) {
            logger.warn('CartItemUpdate: validation failed', { issues: validationResult.error.issues });
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: validationResult.error.issues[0]?.message || 'Invalid form data',
                    }),
                },
                { status: 400 }
            );
        }

        const { itemId, productId, quantity, optionItems } = validationResult.data;

        const changingFulfillment = { value: false };
        // @sfdc-extension-line SFDC_EXT_BOPIS
        changingFulfillment.value = Boolean(validationResult.data.deliveryOption);
        if (getLocalInventoryContext(context) && !changingFulfillment.value) {
            await assertLocalBasketStock(
                context,
                basket,
                (basket.productItems ?? []).map((item) =>
                    item.itemId === itemId
                        ? {
                              ...item,
                              productId: productId || item.productId,
                              quantity,
                              bundledProductItems: item.bundledProductItems?.map((child) => ({
                                  ...child,
                                  quantity: scaleInventoryQuantity(child.quantity ?? 0, quantity, item.quantity ?? 0),
                              })),
                          }
                        : item
                ),
                { signal }
            );
        }

        logger.debug('CartItemUpdate: updating item', { itemId, productId, quantity, basketId });

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        const response = await handleCartItemDeliveryOptionChange(validationResult.data, context);
        if (response) {
            return response;
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // Reject a write that would exceed available stock before it reaches the basket. SCAPI does not enforce
        // inventory on updateItemInBasket, so an over-quantity item stays in the basket and only fails later at order
        // creation with a generic error. We check availability on a quantity increase OR a variant swap: switching to
        // a different, out-of-stock variant at the same quantity breaches stock just as much as raising the quantity.
        // A pure decrease or no-op on the same variant can never breach stock, so it skips the lookup.
        const existingItem = basket.productItems?.find((item) => item.itemId === itemId);
        const targetProductId = productId || existingItem?.productId;
        let nativeProduct: ShopperProducts.schemas['Product'] | undefined;
        let nativeLookupFailed = false;
        const validateNativeRules = needsCartQuantityRules(quantity, Boolean(optionItems?.length));
        const isVariantSwap = !!productId && productId !== existingItem?.productId;
        const isQuantityIncrease = quantity > (existingItem?.quantity ?? 1);
        if (targetProductId && (validateNativeRules || isVariantSwap || isQuantityIncrease))
            try {
                const { data: products } = await clients.shopperProducts.getProducts({
                    params: { query: { ids: [targetProductId], expand: ['availability', 'options'] } },
                });
                nativeProduct = products?.data?.[0];
            } catch (error) {
                nativeLookupFailed = true;
                logger.warn('CartItemUpdate: native product rules unavailable', { targetProductId, error });
            }
        const savedOptions = existingItem?.optionItems?.flatMap((item) =>
            item.optionId && item.optionValueId ? [{ optionId: item.optionId, optionValueId: item.optionValueId }] : []
        );
        const requestedOptions =
            optionItems ??
            ((!productId || productId === existingItem?.productId) && quantity === existingItem?.quantity
                ? savedOptions
                : undefined);
        if (validateNativeRules && !nativeProduct) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: 'Product amount options are unavailable. Please try again.',
                    }),
                },
                { status: 400 }
            );
        }
        if (validateNativeRules && !isValidQuantity(quantity, getCartQuantityRules(nativeProduct))) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: 'Choose a quantity that matches the product minimum and increment',
                    }),
                },
                { status: 400 }
            );
        }
        if (
            !getLocalInventoryContext(context) &&
            existingItem &&
            targetProductId &&
            (isQuantityIncrease || isVariantSwap)
        ) {
            const isPickupItem = { value: false };
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            // A pickup line is bound to a store's inventory, not site ATS. The minicart stepper submits only
            // itemId + quantity (no deliveryOption), so the delivery-option handler above falls through to here.
            // Check the store's stock for a pickup line instead of site availability.
            const existingShipment = basket.shipments?.find(
                (shipment) => shipment.shipmentId === existingItem.shipmentId
            );
            isPickupItem.value = !!existingShipment?.c_fromStoreId;
            const pickupInventoryId = existingShipment?.c_fromStoreId ? existingItem.inventoryId : undefined;
            if (pickupInventoryId) {
                let pickupLookupFailed = false;
                let storeInventory;
                try {
                    const { data: pickupData } = await clients.shopperProducts.getProducts({
                        params: {
                            query: {
                                ids: [targetProductId],
                                inventoryIds: [pickupInventoryId],
                                expand: ['availability'],
                            },
                        },
                    });
                    storeInventory = pickupData?.data?.[0]?.inventories?.find((inv) => inv.id === pickupInventoryId);
                } catch (error) {
                    // A transient product-service failure must not block a pickup edit that SCAPI would otherwise
                    // accept. Fail open: log and fall through to the write. The place-order backstop still catches a
                    // genuine out-of-stock at checkout.
                    pickupLookupFailed = true;
                    logger.warn('CartItemUpdate: pickup availability lookup failed, allowing update', {
                        itemId,
                        targetProductId,
                        error,
                    });
                }
                // On a successful lookup, a missing store-inventory record means the store does not stock this line —
                // reject. On a failed lookup we have no signal, so we do not reject here.
                if (
                    !pickupLookupFailed &&
                    (!storeInventory || !storeInventory.orderable || (storeInventory.stockLevel ?? 0) < quantity)
                ) {
                    logger.info('CartItemUpdate: rejected over-quantity pickup increase', {
                        itemId,
                        targetProductId,
                        quantity,
                    });
                    return rejectOutOfStock('Requested quantity exceeds available store stock');
                }
            }
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
            // Check site availability. A pickup line (identified by its shipment c_fromStoreId) is bound to store
            // stock, not site ATS, so the site check does not apply to it.
            if (!isPickupItem.value) {
                const product = nativeProduct;
                const siteLookupFailed = nativeLookupFailed;
                // Reject when the product document is missing (empty result for a delisted/unknown SKU) or when its
                // site inventory shows insufficient stock. A product with no top-level `inventory` block (a set or
                // bundle, whose stock lives on its children) is left to SCAPI — isSiteOutOfStock would otherwise
                // reject it, and we do not resolve child inventory here.
                const isMissingProduct = !siteLookupFailed && !product;
                const hasSiteInventory = !!product?.inventory;
                if (isMissingProduct || (hasSiteInventory && isSiteOutOfStock(product, quantity))) {
                    logger.info('CartItemUpdate: rejected over-quantity increase', {
                        itemId,
                        targetProductId,
                        quantity,
                    });
                    return rejectOutOfStock('Requested quantity exceeds available stock');
                }
            }
        }

        const updateBody: {
            quantity: number;
            productId?: string;
            optionItems?: { optionId: string; optionValueId: string }[];
        } = {
            quantity,
            ...(requestedOptions ? { optionItems: requestedOptions } : {}),
        };
        if (productId) {
            updateBody.productId = productId;
        }

        const destination = getLocalInventoryContext(context);
        if (
            destination &&
            existingItem &&
            quantity < (existingItem.quantity ?? 0) &&
            !isVariantSwap &&
            !optionItems?.length &&
            !existingItem.optionItems?.length &&
            !existingItem.bonusProductLineItem &&
            !existingItem.bundledProductItems?.length &&
            !!existingItem.inventoryId &&
            existingItem.inventoryId !== destination.inventoryId &&
            (await canResolveRetainedCartLine(context, basket, existingItem))
        ) {
            try {
                return await keepRetainedCartItem(context, itemId, undefined, {
                    quantity,
                    expectedBasket: basket,
                });
            } catch (error) {
                // An intermediate reduction can still exceed B's stock. No write has occurred for this
                // refusal; retain the old assignment and let the normal quantity-only decrease proceed.
                if (!(error instanceof CartSubstitutionError)) throw error;
                if (error.code !== 'CART_SUBSTITUTION_UNAVAILABLE')
                    return data({ success: false, error: createActionError({ error }) }, { status: error.status });
            }
        }
        const { data: updatedBasket } = await clients.shopperBasketsV2.updateItemInBasket({
            params: {
                path: {
                    basketId,
                    itemId,
                },
            },
            body: updateBody,
        });
        return updatedBasket;
    }
);
