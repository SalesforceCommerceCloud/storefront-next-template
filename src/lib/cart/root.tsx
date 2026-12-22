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
import { type PropsWithChildren, useEffect, useRef } from 'react';
import { useRevalidator } from 'react-router';
import BasketProvider, { BasketCookieReconciler } from '@/providers/basket';
import { HybridBasketReconciler } from '@/hooks/use-hybrid-basket-refresh';
import { CartMutationToastWatcher } from '@/components/cart/cart-mutation-toast-watcher';
import { BasketHandoffWarning } from '@/components/cart/basket-handoff-warning';
import type { BasketSnapshot } from '@/lib/basket/cookie';

export function RootCommerceProvider({
    children,
    data,
}: PropsWithChildren<{ data: { basketSnapshot: BasketSnapshot | null } }>) {
    return <BasketProvider snapshot={data.basketSnapshot}>{children}</BasketProvider>;
}

/** Keep basket subscriptions in leaves so their transitions do not rerender the shell. */
export function RootCommerceEffects({ hybridEnabled }: { hybridEnabled: boolean }) {
    return (
        <>
            <BasketCookieReconciler />
            {hybridEnabled && <HybridBasketReconciler />}
            <CartMutationToastWatcher />
            <BasketHandoffWarning />
            {hybridEnabled && <BackNavigationRevalidator />}
        </>
    );
}

/** Refresh once after a back/forward return from a hybrid storefront. */
function BackNavigationRevalidator() {
    const revalidator = useRevalidator();
    const didRevalidateRef = useRef(false);
    useEffect(() => {
        if (didRevalidateRef.current) return;
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        if (nav?.type === 'back_forward' && revalidator.state === 'idle') {
            didRevalidateRef.current = true;
            void revalidator.revalidate();
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
}
