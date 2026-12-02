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

/**
 * Module-scoped external store for the "added to cart" toast notification.
 * One notification at a time — a new add replaces any pending notification.
 * Follows the same pattern as `mini-cart-store.ts`: no provider, reachable from
 * both inside and outside the React tree, server snapshot always null.
 */

export type AddedToCartProduct = {
    name: string;
    imageUrl: string | null;
    /** Monotonically incrementing sequence number — used as React `key` to force live-region
     *  re-announcement when the same product is added twice within the dismiss window. */
    seq: number;
};

let state: AddedToCartProduct | null = null;
let _seq = 0;

const listeners = new Set<() => void>();

const notify = (): void => {
    for (const listener of listeners) {
        listener();
    }
};

/** Publish a new add-to-cart notification. Replaces any pending one. */
export const notifyProductAdded = ({ name, imageUrl }: Omit<AddedToCartProduct, 'seq'>): void => {
    state = { name, imageUrl, seq: ++_seq };
    notify();
};

/** Clear the current notification (called by the toast after auto-dismiss). */
export const clearAddedToCart = (): void => {
    if (state === null) return;
    state = null;
    notify();
};

/** Subscribe for `useSyncExternalStore`. */
export const subscribeAddedToCart = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** Client snapshot for `useSyncExternalStore`. */
export const getAddedToCartState = (): AddedToCartProduct | null => state;

/** Server snapshot for `useSyncExternalStore` — always null so SSR HTML carries no notification. */
export const getAddedToCartServerState = (): null => null;
