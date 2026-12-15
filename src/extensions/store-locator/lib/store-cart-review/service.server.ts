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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import type { RouterContextProvider } from 'react-router';
import { StoreCartError, type StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import { createStoreCartAssessmentReader, type StoreCartSnapshot } from '@/lib/cart/store-cart/assessment.server';
import { createApiClients } from '@/lib/api-clients.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId } from '@/lib/auth/session-customer-id.server';
import { readVerifiedStoreCartContext } from '@/extensions/store-locator/lib/store-selection.server';

type Context = Readonly<RouterContextProvider>;

/** Server-owned active basket/context only. Never accept a browser basket/store/inventory revision. */
export async function readCurrentStoreCartSnapshot(context: Context, signal?: AbortSignal): Promise<StoreCartSnapshot> {
    signal?.throwIfAborted();
    const verified = await readVerifiedStoreCartContext(context, signal);
    const auth = getAuth(context);
    const clients = createApiClients(context, { readCache: 'bypass' });
    const customerId = getSessionCustomerId(context, clients);
    const resource = await getBasket(context, { ensureBasket: false });
    const basketId =
        resource.current?.basketId ?? resource.snapshot?.basketId ?? context.get(basketMetadataContext)?.lookupBasketId;
    if (!basketId) throw new StoreCartError('STORE_CART_NO_BASKET', 404);
    const { data: basket } = await clients.shopperBasketsV2.getBasket({
        params: { path: { basketId } },
        ...(signal ? { signal } : {}),
    });
    if (!customerId || basket.customerInfo?.customerId !== customerId || basket.temporaryBasket)
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const current = verified.shoppingContext;
    if (!current.preparingStoreId || !current.inventoryId || !current.fulfillmentMode)
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    return {
        basket,
        nativeContext: verified.nativeContext,
        identity: JSON.stringify([auth.usid, customerId, auth.userType, auth.authMode]),
        selection: {
            siteId: current.siteId,
            storeId: current.preparingStoreId,
            inventoryId: current.inventoryId,
            contextRevision: current.contextRevision,
            fulfillmentMode: current.fulfillmentMode,
        },
    };
}

const readers = new WeakMap<Context, ReturnType<typeof createStoreCartAssessmentReader>>();
/** Share overlapping reads only within this request's read phase.
 * Callers await assessment before a native write; subsequent calls reread after that write.
 * Never overlap this shared reader with a mutation in the same request.
 */
export function assessCurrentStoreCart(context: Context, signal?: AbortSignal): Promise<StoreCartAssessment> {
    let reader = readers.get(context);
    if (!reader) {
        reader = createStoreCartAssessmentReader({
            readSnapshot: (readSignal) => readCurrentStoreCartSnapshot(context, readSignal),
            availability: createApiClients(context, { readCache: 'bypass' }).shopperAvailability,
        });
        readers.set(context, reader);
    }
    return reader(signal);
}
