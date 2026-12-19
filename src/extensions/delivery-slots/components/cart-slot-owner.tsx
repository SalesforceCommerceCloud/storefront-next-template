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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import {
    getCartSlotPanel,
    getServerCartSlotPanel,
    retainCartSlotOwner,
    subscribeCartSlotPanel,
} from './cart-slot-owner-context';

const LazyStoreSlotPanel = lazy(() => import('./StoreSlotPanel'));

/** Own an opened cart picker above both the cart and checkout route lifetimes. */
export function CartSlotOwner({ children }: { children?: ReactNode }) {
    const panel = useSyncExternalStore(subscribeCartSlotPanel, getCartSlotPanel, getServerCartSlotPanel);
    useEffect(retainCartSlotOwner, []);
    return (
        <>
            {children}
            {panel && (
                <Suspense fallback={null}>
                    <LazyStoreSlotPanel {...panel} />
                </Suspense>
            )}
        </>
    );
}

export default CartSlotOwner;
