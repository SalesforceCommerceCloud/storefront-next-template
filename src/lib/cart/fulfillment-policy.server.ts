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
import type { Middleware, ShopperBasketsV2 } from '@/scapi';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { violatesFulfillmentPolicy } from '@/lib/cart/fulfillment-policy';

type Basket = ShopperBasketsV2.schemas['Basket'];
type Context = Readonly<RouterContextProvider>;

export function fulfillmentPolicyFailure(context: Context): Response {
    const { t } = getTranslation(context);
    const detail = t('cart:mixedFulfillmentRestricted');
    return Response.json(
        {
            success: false,
            code: 'MIXED_FULFILLMENT_RESTRICTED',
            detail,
            error: { code: 'MIXED_FULFILLMENT_RESTRICTED', message: detail },
        },
        { status: 409, headers: { 'Cache-Control': 'private, no-store' } }
    );
}

/** Checks merged/legacy baskets without removing or converting any items. */
export function assertBasketFulfillmentPolicy(context: Context, basket?: Basket | null): void {
    if (violatesFulfillmentPolicy(basket, getConfig(context)?.pages?.cart?.allowMixedFulfillment)) {
        // oxlint-disable-next-line typescript/only-throw-error -- React Router preserves this localized 409 response.
        throw fulfillmentPolicyFailure(context);
    }
}

/** Merchant policy at native item/payment/order boundaries. A fresh read is a preflight, not a concurrent-write fence.
 * Reads, removals and shipment writes remain available for repair and sequential whole-basket switching.
 * Custom payment integrations must perform this check before authorizing externally.
 */
export function createFulfillmentPolicyGuard(
    context: Context,
    client: string,
    readBasket: (basketId: string, signal: AbortSignal) => Promise<Basket>
): Middleware {
    return {
        async onRequest({ request }) {
            if (getConfig(context)?.pages?.cart?.allowMixedFulfillment !== false) return;
            const method = request.method.toUpperCase();
            const path = new URL(request.url).pathname;
            const items =
                client === 'shopperBasketsV2' && ['POST', 'PATCH'].includes(method)
                    ? /\/baskets\/([^/]+)\/items(?:\/([^/]+))?$/.exec(path)
                    : null;
            const payment =
                client === 'shopperBasketsV2' && ['POST', 'PATCH', 'PUT'].includes(method)
                    ? /\/baskets\/([^/]+)\/payment-instruments(?:\/[^/]+)?$/.exec(path)
                    : null;
            const order = client === 'shopperOrders' && method === 'POST' && path.endsWith('/orders');
            if (!items && !payment && !order) return;
            const body: Record<string, unknown> | Array<Record<string, unknown>> = await request.clone().json();
            const basketMatch = items ?? payment;
            const basketId = basketMatch
                ? decodeURIComponent(basketMatch[1])
                : !Array.isArray(body) && typeof body.basketId === 'string'
                  ? body.basketId
                  : undefined;
            if (!basketId) return;
            const changes = Array.isArray(body) ? body : [body];
            // Quantity/inventory/variant-only writes cannot introduce a new mode. Keep repairs usable.
            if (items && method === 'PATCH' && !changes.some((item) => typeof item.shipmentId === 'string')) return;
            const basket = await readBasket(basketId, request.signal);
            if (!items) {
                if (violatesFulfillmentPolicy(basket, false)) return fulfillmentPolicyFailure(context);
                return;
            }
            const projected = structuredClone(basket);
            if (method === 'POST') {
                projected.productItems = [
                    ...(basket.productItems ?? []),
                    ...changes.map((item) => ({
                        shipmentId: typeof item.shipmentId === 'string' ? item.shipmentId : 'me',
                    })),
                ];
            } else {
                projected.productItems = basket.productItems?.map((item) => {
                    const change = changes.find(
                        (entry) => (items[2] ? decodeURIComponent(items[2]) : entry.itemId) === item.itemId
                    );
                    return change && typeof change.shipmentId === 'string'
                        ? { ...item, shipmentId: change.shipmentId }
                        : item;
                });
                // Commerce owns gift eligibility and can add/remove gifts during calculation. A whole
                // purchased-basket move may leave gifts on their old group until reconciliation.
                // Only this complete batch may introduce that intermediate state; payment/order
                // boundaries still inspect every native line, including the gifts.
                const purchased = (basket.productItems ?? []).filter((item) => !item.bonusProductLineItem);
                const purchasedProjection = projected.productItems?.filter((item) => !item.bonusProductLineItem);
                const movedAllPurchased =
                    !items[2] &&
                    purchased.length > 0 &&
                    purchased.every((item) =>
                        changes.some((entry) => entry.itemId === item.itemId && typeof entry.shipmentId === 'string')
                    ) &&
                    new Set(purchasedProjection?.map((item) => item.shipmentId)).size === 1;
                if (
                    movedAllPurchased &&
                    !violatesFulfillmentPolicy({ ...projected, productItems: purchasedProjection }, false)
                )
                    return;
                // A pre-existing mix may be repaired incrementally; the final payment/order checks still block it.
                if (violatesFulfillmentPolicy(basket, false)) return;
            }
            if (violatesFulfillmentPolicy(projected, false)) return fulfillmentPolicyFailure(context);
        },
    };
}

/** Attach policy before stateful auth/logging middleware can acquire response cleanup state. */
export function registerFulfillmentPolicyGuards(
    context: Context,
    clients: readonly { key: string; client: { use(middleware: Middleware): void } }[],
    readBasket: (basketId: string, signal: AbortSignal) => Promise<Basket>
): void {
    if (getConfig(context)?.pages?.cart?.allowMixedFulfillment !== false) return;
    for (const { key, client } of clients)
        if (key === 'shopperBasketsV2' || key === 'shopperOrders')
            client.use(createFulfillmentPolicyGuard(context, key, readBasket));
}
