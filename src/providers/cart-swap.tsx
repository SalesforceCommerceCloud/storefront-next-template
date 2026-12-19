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
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { useFetchers, useNavigation } from 'react-router';
import type { ShopperBasketsV2 } from '@/scapi';
import { resourceRoutes } from '@/route-paths';
import { CartSwapContext, isCartSwapRefreshPending } from '@/hooks/use-cart-swap-pending';
type Basket = ShopperBasketsV2.schemas['Basket'];
type Result = { success?: boolean; basket?: Basket };
function isSwapRequest(request: { state: string; formMethod?: string; formAction?: string }) {
    return (
        request.state !== 'idle' &&
        request.formMethod?.toUpperCase() === 'POST' &&
        !!request.formAction &&
        new URL(request.formAction, 'https://storefront.invalid').pathname.endsWith(resourceRoutes.cartItemSubstitute)
    );
}
/** Shared Router mutation state covers submission and revalidation, including swaps in another cart surface. */
function CartSwapObserver({ basket, receive }: { basket?: Basket | null; receive: (pending: boolean) => void }) {
    const fetchers = useFetchers();
    const navigation = useNavigation();
    const pending =
        isSwapRequest(navigation) ||
        fetchers.some(
            (fetcher) =>
                isSwapRequest(fetcher) ||
                (fetcher.key.startsWith('cart-substitute:') &&
                    isCartSwapRefreshPending(fetcher.data as Result | undefined, basket))
        );
    useLayoutEffect(() => receive(pending), [pending, receive]);
    return null;
}
/** Keep broad router subscriptions in a leaf. Cart consumers receive only the changed swap boolean. */
export function CartSwapBoundary({ basket, children }: { basket?: Basket | null; children: ReactNode }) {
    const [pending, setPending] = useState(false);
    return (
        <CartSwapContext.Provider value={pending}>
            <CartSwapObserver basket={basket} receive={setPending} />
            {children}
        </CartSwapContext.Provider>
    );
}
