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

/* oxlint-disable react-refresh/only-export-components -- provider and hook are co-located by design */
import { createContext, useContext, type PropsWithChildren, type ReactElement } from 'react';
import type { ShopperStores } from '@/scapi';

/**
 * Per-store data made available to whatever renders inside the
 * `<UITarget targetId="sfcc.storeLocator.store.map" />` boundary.
 * `UITarget` cannot carry props, so a merchant component that replaces the
 * default map image reads the store through `useStoreMap()` instead.
 */
export type StoreMapContextValue = ShopperStores.schemas['Store'];

const StoreMapContext = createContext<StoreMapContextValue | null>(null);

/**
 * Returns the store the map target is currently rendering for, or `null`
 * when called outside a `StoreMapProvider`.
 */
export function useStoreMap(): StoreMapContextValue | null {
    return useContext(StoreMapContext);
}

/**
 * Provides the per-store map data to the `sfcc.storeLocator.store.map` target.
 *
 * @param props.store - Store returned by Shopper Stores `searchStores`
 */
export function StoreMapProvider({
    store,
    children,
}: PropsWithChildren<{ store: StoreMapContextValue }>): ReactElement {
    return <StoreMapContext.Provider value={store}>{children}</StoreMapContext.Provider>;
}
