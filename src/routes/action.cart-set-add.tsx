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
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { findOrCreatePickupShipment } from '@/extensions/bopis/lib/api/shipment.server';
import { getStoreInventoryId } from '@/extensions/bopis/lib/api/stores.server';
import { rejectUnconfirmedStoreChange } from '@/extensions/bopis/lib/actions/store-context-guard.server';
import { validateDeliveryOptionCompatibility } from '@/extensions/bopis/lib/product-actions';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

/**
 * Server action to add multiple items to the cart (for product sets).
 */
export const action = createBasketAction(
    {
        method: 'POST',
        action: BasketAction.CartSetAdd,
        parse: (fd) => {
            const raw = fd.get('productItems') as string | null;
            return raw
                ? (JSON.parse(raw) as {
                      productId: string;
                      quantity: number;
                      inventoryId?: string | null;
                      storeId?: string | null;
                  }[])
                : null;
        },
    },
    async ({ input, basketId, basket, context, clients, logger, signal }) => {
        if (!input) {
            logger.warn('CartSetAdd: missing productItems in form data');
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.REQUIRED_FIELD,
                        message: 'productItems missing from form data',
                    }),
                },
                { status: 400 }
            );
        }

        const items = (() => {
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            const committedFulfillment = getCommittedAddFulfillment(context, basket);
            if (committedFulfillment) return input.map((item) => ({ ...item, ...committedFulfillment }));
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            return input;
        })();

        logger.debug('CartSetAdd: starting addMultipleItemsToCart', { itemCount: items.length });

        const localInventoryId = getLocalInventoryContext(context)?.inventoryId;
        const fulfillment = { shipmentId: 'me', inventoryId: undefined as string | undefined };

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        const fulfillmentItems = items.map((item) => ({
            storeId: item.storeId?.trim(),
            inventoryId: item.inventoryId?.trim(),
            hasPickupIdentifiers: item.storeId != null || item.inventoryId != null,
        }));
        const hasIncompletePickupItem = fulfillmentItems.some(
            (item) => item.hasPickupIdentifiers && (!item.storeId || !item.inventoryId)
        );
        const pickupItems = fulfillmentItems.filter((item) => item.storeId && item.inventoryId);

        if (hasIncompletePickupItem || (pickupItems.length > 0 && pickupItems.length !== items.length)) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: 'Set items must all use delivery or all use pickup fulfillment',
                    }),
                },
                { status: 400 }
            );
        }

        const firstPickupItem = pickupItems[0];
        if (
            firstPickupItem &&
            pickupItems.some(
                (item) => item.storeId !== firstPickupItem.storeId || item.inventoryId !== firstPickupItem.inventoryId
            )
        ) {
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: 'Pickup identifiers must be consistent across all set items',
                    }),
                },
                { status: 409 }
            );
        }

        const pickupStoreId = firstPickupItem?.storeId;
        const pickupInventoryId = firstPickupItem?.inventoryId;
        if (pickupStoreId) {
            const confirmationRequired = rejectUnconfirmedStoreChange(context, pickupStoreId);
            if (confirmationRequired) return confirmationRequired;
        }
        const deliveryValidation = validateDeliveryOptionCompatibility(basket, pickupStoreId, context);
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
        if (pickupStoreId && pickupInventoryId) {
            const storeInventoryId = await getStoreInventoryId(context, pickupStoreId);
            if (!storeInventoryId || storeInventoryId !== pickupInventoryId) {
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
            fulfillment.inventoryId = storeInventoryId;
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
        await assertLocalBasketStock(
            context,
            basket,
            [
                ...(basket.productItems ?? []),
                ...items.map((item) => ({
                    productId: item.productId,
                    quantity: item.quantity,
                    inventoryId: fulfillment.inventoryId ?? localInventoryId,
                })),
            ],
            { signal }
        );
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        if (pickupStoreId && fulfillment.inventoryId) {
            const pickupShipment = await findOrCreatePickupShipment(basket, context, pickupStoreId);
            fulfillment.shipmentId = pickupShipment.shipmentId;
        }
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        await initializeSelectedFulfillment(context, basket, fulfillment.shipmentId);

        const { data: updatedBasket } = await clients.shopperBasketsV2.addItemToBasket({
            params: {
                path: { basketId },
            },
            body: items.map((item) => ({
                productId: item.productId,
                quantity: item.quantity,
                ...(fulfillment.inventoryId
                    ? { inventoryId: fulfillment.inventoryId }
                    : localInventoryId
                      ? { inventoryId: localInventoryId }
                      : {}),
                shipmentId: fulfillment.shipmentId,
            })),
        });
        return updatedBasket;
    }
);
