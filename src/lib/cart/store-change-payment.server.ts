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
import { getResettableCardInstrument } from '@/lib/payment/basket-payment-selection.server';
import { stableHash } from '@/lib/stable-hash.server';
import { nativeCartContentVersion } from '@/lib/cart/store-cart/basket-version.server';
import type { ShopperBasketsV2 } from '@/scapi';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import type { RouterContextProvider } from 'react-router';
type Basket = ShopperBasketsV2.schemas['Basket'];
export class StoreChangePaymentBlocked extends Error {
    constructor() {
        super('STORE_CHANGE_PAYMENT_BLOCKED');
    }
}
export class StoreChangePaymentResetRequired extends Error {
    constructor(
        public readonly version: string,
        public readonly storeName: string
    ) {
        super('STORE_CHANGE_PAYMENT_RESET_REQUIRED');
    }
}
/** Prepare only the currently eligible basket card for an explicit same-origin confirmation.
 * The reviewed native version detects stale state; it is not a token or write authorization.
 * The caller owns shopper/site validation, candidate validation and the protected POST boundary.
 */
export async function prepareStoreChangePaymentReset(
    context: Readonly<RouterContextProvider>,
    input: {
        basket: Basket;
        version: string;
        candidate: { id: string; name?: string; fulfillmentMode?: string; inventoryId?: string };
        confirmed?: boolean;
        reviewedVersion?: string;
        onWriteAttempt?: () => void;
        signal?: AbortSignal;
    }
): Promise<null | ((read: () => Promise<{ basket: Basket | null; nativeContext: unknown }>) => Promise<Basket>)> {
    input.signal?.throwIfAborted();
    if (!input.basket.paymentInstruments?.length) return null;
    const policy =
        getConfig(context).features.shopperContext.storeSelection?.confirmedChanges?.unsubmittedCardProcessors;
    if (!policy || !Object.keys(policy).length) throw new StoreChangePaymentBlocked();
    const clients = createApiClients(context, { readCache: 'bypass' });
    const basketId = input.basket.basketId;
    if (!basketId) throw new StoreChangePaymentBlocked();
    const { data: methods } = await clients.shopperBasketsV2.getPaymentMethodsForBasket({
        params: { path: { basketId } },
        signal: input.signal,
    });
    input.signal?.throwIfAborted();
    const instrument = getResettableCardInstrument(
        input.basket.paymentInstruments,
        methods.applicablePaymentMethods ?? [],
        policy
    );
    if (!instrument?.paymentInstrumentId) throw new StoreChangePaymentBlocked();
    const reviewedVersion = stableHash({
        basketVersion: input.version,
        paymentInstrumentId: instrument.paymentInstrumentId,
        destination: {
            storeId: input.candidate.id,
            inventoryId: input.candidate.inventoryId,
            mode: input.candidate.fulfillmentMode,
        },
    });
    if (input.confirmed !== true || input.reviewedVersion !== reviewedVersion)
        throw new StoreChangePaymentResetRequired(reviewedVersion, input.candidate.name ?? input.candidate.id);
    const paymentInstrumentId = instrument.paymentInstrumentId;
    return async (read) => {
        const before = await read();
        if (!before.basket || nativeCartContentVersion(before.basket) !== nativeCartContentVersion(input.basket))
            throw new StoreCartError('STORE_CART_STALE', 409);
        const { data: currentMethods } = await clients.shopperBasketsV2.getPaymentMethodsForBasket({
            params: { path: { basketId } },
            signal: input.signal,
        });
        const currentInstrument = getResettableCardInstrument(
            before.basket.paymentInstruments ?? [],
            currentMethods.applicablePaymentMethods ?? [],
            policy
        );
        if (
            !currentInstrument ||
            currentInstrument.paymentInstrumentId !== paymentInstrumentId ||
            stableHash({ ...currentInstrument, amount: undefined }) !== stableHash({ ...instrument, amount: undefined })
        )
            throw new StoreCartError('STORE_CART_STALE', 409);
        input.signal?.throwIfAborted();
        let failure: unknown;
        input.onWriteAttempt?.();
        try {
            await clients.shopperBasketsV2.removePaymentInstrumentFromBasket({
                params: { path: { basketId, paymentInstrumentId } },
                signal: input.signal,
            });
        } catch (error) {
            failure = error;
        }
        const after = await read();
        if (
            !after.basket ||
            after.basket.paymentInstruments?.length ||
            stableHash(after.nativeContext) !== stableHash(before.nativeContext) ||
            nativeCartContentVersion({ ...after.basket, paymentInstruments: [] }) !==
                nativeCartContentVersion({ ...input.basket, paymentInstruments: [] })
        )
            throw failure instanceof Error ? failure : new StoreCartError('STORE_CART_UNVERIFIED', 503);
        return after.basket;
    };
}
