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
import { createHash } from 'node:crypto';
import { createLogger, type Logger } from '@/lib/logger';
import {
    type Clients,
    type ShopperBasketsV2,
    type NativeShopperContext,
    fetchInventoryRecords,
    isShopperContextNotFoundError,
} from '@/scapi';
import {
    assessStoreCartItems,
    flattenStoreCartItems,
    StoreCartError,
    type StoreCartAssessment,
    type StoreCartSelection,
} from '@/lib/cart/store-cart/assessment';

export type StoreCartSnapshot = {
    basket: ShopperBasketsV2.schemas['Basket'];
    selection: StoreCartSelection;
    /** Server-only shopper/session binding, never serialized in the assessment. */
    identity: string;
    /** Authoritative native eligibility/context state, checked again after stock reads. */
    nativeContext: unknown;
};
/** Sort object keys without changing array/object identity or repeatedly escaping nested JSON. */
function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value)
                .filter(([, item]) => item !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, item]) => [key, canonicalize(item)])
        );
    return value;
}
const hash = (value: unknown) =>
    createHash('sha256')
        .update(JSON.stringify(canonicalize(value)))
        .digest('hex');

export type NativeStoreCartIdentity = { siteId: string; customerId: string; usid: string; userType: string };
export type NativeStoreCartReadback = {
    /** Server-only personalization/context. Do not serialize to the browser. */
    nativeContext: NativeShopperContext | null;
    basket: ShopperBasketsV2.schemas['Basket'] | null;
    /** Observation fingerprint, never an operation result, mutation lease or calculation proof. */
    version: string;
};

/**
 * Recover current native state using GETs only. A lost response is not proof that its write failed:
 * inspect actual context and the authenticated shopper's regular basket before deciding what remains.
 * Read the session-selected basket after verifying ownership. This does not claim the original operation completed,
 * attest repricing, inspect an inaccessible pre-login guest basket, replay writes or provide fencing.
 * Callers supply clients that bypass their request cache and must redact native personalization.
 */
export async function readNativeStoreCartState({
    clients,
    readIdentity,
    basketId,
    signal,
    logger = createLogger(),
}: {
    clients: Pick<Clients, 'shopperContext' | 'shopperCustomers' | 'shopperBasketsV2'>;
    readIdentity: () => NativeStoreCartIdentity;
    /** Active basket ID from the server session; never choose another owned basket implicitly. */
    basketId: string | undefined;
    signal?: AbortSignal;
    /** Supply the request logger to preserve correlation; payloads and raw identities are never logged. */
    logger?: Pick<Logger, 'info' | 'warn'>;
}): Promise<NativeStoreCartReadback> {
    signal?.throwIfAborted();
    const identity = structuredClone(readIdentity());
    if (
        !identity.siteId ||
        !identity.customerId ||
        !identity.usid ||
        !['guest', 'registered'].includes(identity.userType)
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const read = async () => {
        signal?.throwIfAborted();
        const readContext = async (): Promise<NativeShopperContext | null> => {
            try {
                const result = await clients.shopperContext.getShopperContext({
                    params: { path: { usid: identity.usid } },
                    signal,
                });
                return result.data;
            } catch (error) {
                if (!isShopperContextNotFoundError(error)) throw error;
                return null;
            }
        };
        // Context and ownership reads are independent; this is an observation, not a native write fence.
        const [nativeContext, { data }] = await Promise.all([
            readContext(),
            clients.shopperCustomers.getCustomerBaskets({
                params: { path: { customerId: identity.customerId } },
                signal,
            }),
        ]);
        const regular = (data.baskets ?? []).filter((basket) => !basket.temporaryBasket);
        if (regular.some((basket) => !basket.basketId)) throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
        if (basketId ? !regular.some((basket) => basket.basketId === basketId) : regular.length > 0)
            throw new StoreCartError('STORE_CART_STALE', 409);
        let basket: ShopperBasketsV2.schemas['Basket'] | null = null;
        if (basketId) {
            signal?.throwIfAborted();
            const result = await clients.shopperBasketsV2.getBasket({
                params: { path: { basketId } },
                signal,
            });
            basket = result.data;
            if (
                basket.basketId !== basketId ||
                basket.temporaryBasket ||
                basket.customerInfo?.customerId !== identity.customerId
            )
                throw new StoreCartError('STORE_CART_UNVERIFIED', 422);
        }
        return structuredClone({ nativeContext, basket });
    };
    const audit = { action: 'store-cart.read', actor: hash(identity), target: basketId ? hash(basketId) : null };
    try {
        const current = await read();
        signal?.throwIfAborted();
        if (hash(readIdentity()) !== hash(identity)) throw new StoreCartError('STORE_CART_STALE', 409);
        logger.info('Store cart read', { ...audit, outcome: 'success', timestamp: new Date().toISOString() });
        return { ...current, version: hash({ identity, ...current }) };
    } catch (error) {
        logger.warn('Store cart read', {
            ...audit,
            outcome: signal?.aborted ? 'cancelled' : 'failure',
            code: error instanceof StoreCartError ? error.code : 'NATIVE_READ_FAILED',
            timestamp: new Date().toISOString(),
        });
        throw error;
    }
}

/**
 * Read-only, current-shopper assessment. Re-read basket/context/identity after native availability so
 * concurrent edits/switches cannot return an assessment for a different cart. No session branching,
 * temporary basket, cookies, selection or inventory mutation. This is a snapshot, not a native writer
 * fence: checkout and substitution consumers must perform their own fresh server validation.
 */
export async function readStoreCartAssessment({
    readSnapshot,
    availability,
    signal,
    clock = Date.now,
}: {
    /** Must forward the supplied signal to native snapshot reads. */
    readSnapshot: (signal?: AbortSignal) => Promise<StoreCartSnapshot>;
    availability: Clients['shopperAvailability'];
    signal?: AbortSignal;
    clock?: () => number;
}): Promise<StoreCartAssessment> {
    signal?.throwIfAborted();
    const before = structuredClone(await readSnapshot(signal));
    const { basket, selection } = before;
    const snapshotFingerprint = hash(before);
    if (
        !before.identity ||
        !basket.basketId ||
        basket.temporaryBasket ||
        !selection.siteId ||
        !selection.storeId ||
        !selection.inventoryId ||
        !selection.contextRevision ||
        !['pickup', 'delivery'].includes(selection.fulfillmentMode)
    )
        throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
    const items = basket.productItems ?? [];
    // Validate before any request, including duplicate line IDs and unsupported identity/quantities.
    assessStoreCartItems(items, selection.inventoryId, new Map());
    signal?.throwIfAborted();
    const records = await fetchInventoryRecords(
        availability,
        flattenStoreCartItems(items).flatMap((item) => (item.productId ? [item.productId] : [])),
        selection.inventoryId,
        { signal }
    );
    signal?.throwIfAborted();
    const result = assessStoreCartItems(items, selection.inventoryId, records);
    const after = await readSnapshot(signal);
    signal?.throwIfAborted();
    if (snapshotFingerprint !== hash(after)) throw new StoreCartError('STORE_CART_STALE', 409);
    return {
        ...result,
        selection: { ...selection },
        basketId: basket.basketId,
        assessmentId: hash({ snapshotFingerprint, inventory: result }),
        observedAt: clock(),
    };
}

/** Coalesce overlapping assessment reads within one request/read phase and cancellation scope.
 * Settled results are never cached: a later call, including the next payment/order boundary, performs
 * fresh native reads. Create a reader per request; do not share it between shoppers or requests.
 * Do not reuse a pending reader across a commerce write. Await the current read phase before writing,
 * then start a fresh assessment after the write; results are never write authorization. Callers that
 * need overlapping reads and writes must use separate readers and validate the final native state.
 * Different AbortSignals remain independent so one cancelled consumer cannot cancel another.
 */
export function createStoreCartAssessmentReader(
    options: Omit<Parameters<typeof readStoreCartAssessment>[0], 'signal'>
) {
    const pending = new Map<AbortSignal | undefined, Promise<StoreCartAssessment>>();
    return (signal?: AbortSignal): Promise<StoreCartAssessment> => {
        if (signal?.aborted) return Promise.reject(signal.reason);
        const existing = pending.get(signal);
        if (existing) return existing;
        const result = readStoreCartAssessment({ ...options, signal }).finally(() => {
            if (pending.get(signal) === result) pending.delete(signal);
        });
        pending.set(signal, result);
        return result;
    };
}
