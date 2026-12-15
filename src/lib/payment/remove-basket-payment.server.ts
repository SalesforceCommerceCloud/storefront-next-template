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

import type { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createApiClients } from '@/lib/api-clients.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { getAuth } from '@/middlewares/auth.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { stableHash } from '@/lib/stable-hash.server';
import { nativeCartContentVersion } from '@/lib/cart/store-cart/basket-version.server';
import { getResettableCardInstrument } from '@/lib/payment/basket-payment-selection.server';
import type { ShopperBasketsV2 } from '@/scapi';

type Basket = ShopperBasketsV2.schemas['Basket'];
const protectedContent = (basket: Basket) =>
    stableHash([
        nativeCartContentVersion(basket),
        (basket.productItems ?? [])
            .filter((item) => !item.bonusProductLineItem)
            .map((item) => [item.itemId, item.inventoryId])
            .sort(),
        (basket.shipments ?? [])
            .map((shipment) => [shipment.shipmentId, shipment.c_fromStoreId, shipment.shippingMethod?.id])
            .sort(),
    ]);
export class BasketPaymentSelectionError extends Error {
    constructor(
        public readonly code:
            | 'PAYMENT_SELECTION_STALE'
            | 'PAYMENT_SELECTION_PROTECTED'
            | 'PAYMENT_SELECTION_UNVERIFIED',
        public readonly status: number
    ) {
        super(code);
    }
}

/**
 * Review/remove a native unsubmitted BASIC_CREDIT basket selection after explicit shopper consent.
 * Saved account cards and provider payments are never modified. This does not cancel authorizations.
 * The version binds the reviewed basket and authenticated scope; it is not a signed capability.
 * The caller must enforce same-origin authenticated POST and validate the confirmation fields.
 */
export async function removeBasketPaymentSelection(
    context: Readonly<RouterContextProvider>,
    input: { intent: 'review' | 'remove'; reviewedVersion?: string; signal?: AbortSignal }
): Promise<{ version: string; removed: boolean; basket?: Basket }> {
    const clients = createApiClients(context, { readCache: 'bypass' });
    const scope = () => {
        const auth = getAuth(context);
        return stableHash([
            auth.usid,
            getSessionCustomerId(context, clients),
            auth.userType,
            auth.authMode,
            context.get(siteContext),
        ]);
    };
    const originalScope = scope();
    input.signal?.throwIfAborted();
    const resource = await getBasket(context, { ensureBasket: false });
    const basketId =
        resource.current?.basketId ?? resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
    if (!basketId) throw new BasketPaymentSelectionError('PAYMENT_SELECTION_STALE', 409);
    const read = async (signal?: AbortSignal) => {
        const { data: basket } = await clients.shopperBasketsV2.getBasket({ params: { path: { basketId } }, signal });
        const owner = getSessionCustomerId(context, clients);
        if (
            !owner ||
            basket.customerInfo?.customerId !== owner ||
            basket.basketId !== basketId ||
            basket.temporaryBasket ||
            scope() !== originalScope
        )
            throw new BasketPaymentSelectionError('PAYMENT_SELECTION_STALE', 409);
        return basket;
    };
    const basket = await read(input.signal);
    const version = stableHash([originalScope, basket]);
    if (!basket.paymentInstruments?.length) return { version, removed: true, basket };
    if (input.intent === 'remove' && input.reviewedVersion !== version)
        throw new BasketPaymentSelectionError('PAYMENT_SELECTION_STALE', 409);
    const { data: methods } = await clients.shopperBasketsV2.getPaymentMethodsForBasket({
        params: { path: { basketId } },
        signal: input.signal,
    });
    const instrument = getResettableCardInstrument(basket.paymentInstruments, methods.applicablePaymentMethods ?? [], {
        CREDIT_CARD: 'BASIC_CREDIT',
    });
    if (!instrument?.paymentInstrumentId) throw new BasketPaymentSelectionError('PAYMENT_SELECTION_PROTECTED', 409);
    if (input.intent === 'review') return { version, removed: false };
    // The methods read can overlap another basket edit. Recheck immediately before the only DELETE.
    const before = await read(input.signal);
    if (stableHash([originalScope, before]) !== version)
        throw new BasketPaymentSelectionError('PAYMENT_SELECTION_STALE', 409);
    input.signal?.throwIfAborted();
    try {
        await clients.shopperBasketsV2.removePaymentInstrumentFromBasket({
            params: { path: { basketId, paymentInstrumentId: instrument.paymentInstrumentId } },
            signal: input.signal,
        });
    } catch {
        // Inspect a potentially completed write once. Never replay an uncertain DELETE.
    }
    // Readback intentionally survives an interrupted request to inspect the dispatched write.
    const after = await read();
    if (after.paymentInstruments?.length || protectedContent(after) !== protectedContent(basket))
        throw new BasketPaymentSelectionError('PAYMENT_SELECTION_UNVERIFIED', 503);
    return { version: stableHash([originalScope, after]), removed: true, basket: after };
}
