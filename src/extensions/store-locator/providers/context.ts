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
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import type { StoreApi, StoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';

export const StoreLocatorContext = createContext<StoreApi<StoreLocatorStore> | undefined>(undefined);

const subscribeInactive = () => () => {
    /* No selection provider to unsubscribe. */
};
const notPending = () => false;

/** An unresolved native write stays blocked through later preflight failures and consent cancellation. */
export function isStoreQualificationPending(
    state: Pick<StoreLocatorStore, 'selectionPending' | 'unverifiedStoreChange' | 'selectionError'> | undefined
): boolean {
    return (
        !!state &&
        (state.selectionPending || !!state.unverifiedStoreChange || state.selectionError === 'outcome_unknown')
    );
}

/** Financial resource leaves must not publish retained data during an unsettled store change. */
export function useStoreQualificationPending(enabled: boolean): boolean {
    const store = useContext(StoreLocatorContext);
    const getSnapshot = useCallback(() => isStoreQualificationPending(store?.getState()), [store]);
    return useSyncExternalStore(
        enabled && store ? store.subscribe : subscribeInactive,
        enabled ? getSnapshot : notPending,
        notPending
    );
}

const commerceKeys = [
    'wholeBasketSwitchEnabled',
    'identityScope',
    'generation',
    'selectionRevision',
    'contextRevision',
    'selectionPending',
    'unverifiedStoreChange',
    'selectionError',
    'selectedStoreInfo',
    'completedChange',
] as const;
type CommerceState = Pick<StoreLocatorStore, (typeof commerceKeys)[number]>;
/** Subscribe only to commerce state. Search results, dialog visibility and locator input do not
 * invalidate basket callbacks or financial consumers. Keep a stable snapshot until a selected field changes.
 */
export function useStoreCommerceState() {
    const store = useContext(StoreLocatorContext);
    const getSnapshot = useMemo(() => {
        let previous: CommerceState | undefined;
        return () => {
            const state = store?.getState();
            if (!state) return undefined;
            if (previous && commerceKeys.every((key) => Object.is(previous?.[key], state[key]))) return previous;
            previous = Object.fromEntries(commerceKeys.map((key) => [key, state[key]])) as CommerceState;
            return previous;
        };
    }, [store]);
    return useSyncExternalStore(store?.subscribe ?? subscribeInactive, getSnapshot, getSnapshot);
}

/** Local presentation scope only; never an ordering or write-protection guarantee. */
export function getCommercePresentationScope(
    state:
        | (Pick<StoreLocatorStore, 'identityScope' | 'generation' | 'selectionRevision' | 'contextRevision'> &
              Partial<Pick<StoreLocatorStore, 'wholeBasketSwitchEnabled'>>)
        | undefined
) {
    return state
        ? JSON.stringify([
              state.identityScope,
              state.generation,
              state.wholeBasketSwitchEnabled ? state.selectionRevision : undefined,
              state.contextRevision,
          ])
        : undefined;
}
