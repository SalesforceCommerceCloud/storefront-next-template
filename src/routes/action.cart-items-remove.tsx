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
import { BasketAction, createBasketAction } from '@/lib/cart/basket-action.server';
import { BulkRemoveInputError, getBulkRemovalItems, parseBulkRemoveItemIds } from '@/lib/cart/bulk-remove.server';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { stableHash } from '@/lib/stable-hash.server';

/** Remove selected top-level lines with a single native multi-item PATCH. */
export const action = createBasketAction(
    {
        method: 'POST',
        action: BasketAction.CartItemsRemove,
        parse: parseBulkRemoveItemIds,
    },
    async ({ input, basket, basketId, clients, logger }) => {
        const audit = {
            action: 'basket.bulk-remove',
            actor: basket.customerInfo?.customerId ? stableHash(basket.customerInfo.customerId) : null,
            target: stableHash(basketId),
        };
        let body;
        try {
            body = getBulkRemovalItems(basket, input);
        } catch (error) {
            if (!(error instanceof BulkRemoveInputError)) throw error;
            logger.warn('CartItemsRemove: selection rejected', {
                ...audit,
                timestamp: new Date().toISOString(),
                selectedCount: input.length,
                outcome: 'rejected',
                code: ErrorCode.INVALID_INPUT,
            });
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.INVALID_INPUT,
                        message: error.message,
                    }),
                },
                { status: 400 }
            );
        }
        const { data: updatedBasket } = await clients.shopperBasketsV2
            .updateItemsInBasket({
                params: { path: { basketId } },
                body,
            })
            .catch((error: unknown) => {
                logger.warn('CartItemsRemove: removal outcome unconfirmed', {
                    ...audit,
                    timestamp: new Date().toISOString(),
                    selectedCount: input.length,
                    outcome: 'unconfirmed',
                });
                throw error;
            });
        const selectedIds = new Set(input);
        if (
            updatedBasket.basketId !== basketId ||
            updatedBasket.productItems?.some((item) => item.itemId && selectedIds.has(item.itemId))
        ) {
            logger.warn('CartItemsRemove: removal not confirmed', {
                ...audit,
                timestamp: new Date().toISOString(),
                selectedCount: input.length,
                outcome: 'unconfirmed',
                code: ErrorCode.CONFLICT,
            });
            return data(
                {
                    success: false,
                    error: createActionError({
                        code: ErrorCode.CONFLICT,
                        message: 'The basket response did not confirm removal of all selected items',
                    }),
                },
                { status: 409 }
            );
        }
        logger.info('CartItemsRemove: selected lines removed', {
            ...audit,
            timestamp: new Date().toISOString(),
            selectedCount: input.length,
            outcome: 'succeeded',
        });
        return updatedBasket;
    }
);
