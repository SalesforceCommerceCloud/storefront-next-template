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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { selectedStoreContext } from '@/extensions/store-locator/middlewares/selected-store.server';
import { parsePendingAdd } from '@/extensions/store-locator/lib/pending-add';
import {
    getCommittedAddFulfillment,
    initializeSelectedFulfillment,
} from '@/extensions/store-locator/lib/initial-fulfillment.server';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { assertLocalBasketStock } from '@/lib/cart/local-inventory.server';
import { BasketAction, createBasketAction } from '@/lib/cart/basket-action.server';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { cartItemAddSchema } from '@/lib/cart/basket-schemas';
import { isValidQuantity } from '@/lib/product/quantity';
import { getCartQuantityRules, needsCartQuantityRules } from '@/lib/product/cart-quantity-policy';
import type { ShopperProducts } from '@/scapi';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { findOrCreatePickupShipment } from '@/extensions/bopis/lib/api/shipment.server';
import { getStoreInventoryId } from '@/extensions/bopis/lib/api/stores.server';
import { rejectUnconfirmedStoreChange } from '@/extensions/bopis/lib/actions/store-context-guard.server';
import { validateDeliveryOptionCompatibility } from '@/extensions/bopis/lib/product-actions';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

/**
 * Server action to add a single item to the cart.
 */
export const action = createBasketAction(
    {
        method: 'POST',
        action: BasketAction.CartItemAdd,
        parse: (fd) => {
            const raw = fd.get('productItem') as string | null;
            try {
                return raw ? (JSON.parse(raw) as unknown) : null;
            } catch {
                return null;
            }
        },
    },
    async ({ input, basket, context, basketId, clients, logger, signal }) => {
        const parsed = cartItemAddSchema.safeParse(input);
        if (!parsed.success) {
            logger.warn('CartItemAdd: missing productItem in form data');
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.REQUIRED_FIELD,
                        message: parsed.error.issues[0]?.message || 'Invalid product item',
                    }),
                },
                { status: 400 }
            );
        }
        let item = parsed.data;

        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        const entryEnabled = getConfig(context).features.storeEntry?.enabled;
        if (entryEnabled) {
            const selection = context.get(selectedStoreContext);
            const validIntent = parsePendingAdd(item);
            if (!validIntent || !selection?.fulfillmentMode || !selection.inventoryId) {
                return data(
                    {
                        success: false,
                        error: createActionError({
                            code: ErrorCode.INVALID_INPUT,
                            message: 'Choose a store and fulfillment mode before adding items',
                        }),
                    },
                    { status: 422 }
                );
            }
            item = {
                ...validIntent,
                ...(getCommittedAddFulfillment(context, basket) ?? {
                    storeId: selection.fulfillmentMode === 'pickup' ? selection.id : null,
                    inventoryId: selection.fulfillmentMode === 'pickup' ? selection.inventoryId : null,
                }),
            };
        }
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        const storeId = item.storeId?.trim();
        const requestedInventoryId = item.inventoryId?.trim();
        const hasPickupIdentifiers = item.storeId != null || item.inventoryId != null;
        if (hasPickupIdentifiers && (!storeId || !requestedInventoryId)) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: 'Pickup fulfillment requires both storeId and inventoryId',
                    }),
                },
                { status: 400 }
            );
        }
        if (storeId) {
            const confirmationRequired = rejectUnconfirmedStoreChange(context, storeId);
            if (confirmationRequired) return confirmationRequired;
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // Native rules and request options are trusted only from the catalog, never from submitted metadata.
        let product: ShopperProducts.schemas['Product'] | undefined;
        const validateNativeRules = needsCartQuantityRules(item.quantity, Boolean(item.optionItems?.length));
        if (validateNativeRules)
            try {
                const { data: products } = await clients.shopperProducts.getProducts({
                    params: { query: { ids: [item.productId], expand: ['options'] } },
                });
                product = products?.data?.[0];
                if (!product)
                    return data(
                        {
                            success: false,
                            error: createActionError({
                                code: ErrorCode.INVALID_INPUT,
                                message: 'Product is unavailable',
                            }),
                        },
                        { status: 400 }
                    );
            } catch (error) {
                logger.warn('CartItemAdd: native product rules unavailable', { productId: item.productId, error });
                // Preserve existing integer-product availability behavior. Fractional or option requests cannot
                // be safely interpreted without their catalog contract and fail closed.
                if (validateNativeRules) {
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
            }
        if (validateNativeRules && !isValidQuantity(item.quantity, getCartQuantityRules(product))) {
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
        logger.debug('CartItemAdd: starting addToCart', {
            productId: item.productId,
            quantity: item.quantity,
            ...(item.optionItems ? { optionItems: item.optionItems } : {}),
        });

        const localInventoryId = getLocalInventoryContext(context)?.inventoryId;
        const fulfillment = {
            shipmentId: 'me',
            inventoryId: undefined as string | undefined,
        };

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        const deliveryValidation = validateDeliveryOptionCompatibility(basket, storeId, context);
        if (!deliveryValidation.valid) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: deliveryValidation.errorMessage,
                    }),
                },
                { status: 409 }
            );
        }
        if (storeId && requestedInventoryId) {
            fulfillment.inventoryId = await getStoreInventoryId(context, storeId);
            if (!fulfillment.inventoryId || fulfillment.inventoryId !== requestedInventoryId) {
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
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
        await assertLocalBasketStock(
            context,
            basket,
            [
                ...(basket.productItems ?? []),
                {
                    productId: item.productId,
                    quantity: item.quantity,
                    inventoryId: fulfillment.inventoryId ?? localInventoryId,
                },
            ],
            { signal }
        );
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        if (storeId && fulfillment.inventoryId) {
            const pickupShipment = await findOrCreatePickupShipment(basket, context, storeId);
            fulfillment.shipmentId = pickupShipment.shipmentId;
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        await initializeSelectedFulfillment(context, basket, fulfillment.shipmentId);

        const payload = {
            productId: item.productId,
            quantity: item.quantity,
            ...(item.optionItems ? { optionItems: item.optionItems } : {}),
            ...(fulfillment.inventoryId
                ? { inventoryId: fulfillment.inventoryId }
                : localInventoryId
                  ? { inventoryId: localInventoryId }
                  : {}),
            shipmentId: fulfillment.shipmentId,
        };
        const { data: updatedBasket } = await clients.shopperBasketsV2.addItemToBasket({
            params: { path: { basketId } },
            body: [payload],
        });
        return updatedBasket;
    }
);
