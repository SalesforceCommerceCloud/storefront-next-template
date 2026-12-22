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
import { describe, expect, it, vi } from 'vitest';
import type { PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RouterContextProvider } from 'react-router';
import {
    loadRootCommerceData,
    rootCommerceMiddlewares,
    rootCommercePreferenceMiddlewares,
} from '@/lib/cart/root.server';
import { RootCommerceProvider, RootCommerceEffects } from '@/lib/cart/root';

import { basketResourceContext } from '@/middlewares/basket.server';
import type { BasketSnapshot } from '@/lib/basket/cookie';
import { shopperConfigurationsLoaderMiddleware } from '@/middlewares/shopper-configurations-loader.server';

vi.mock('@/providers/basket', () => ({
    default: ({ children, snapshot }: PropsWithChildren<{ snapshot: BasketSnapshot | null }>) => (
        <section data-basket={snapshot?.basketId}>{children}</section>
    ),
    BasketCookieReconciler: () => <span>cookie reconciler</span>,
}));
vi.mock('@/hooks/use-hybrid-basket-refresh', () => ({ HybridBasketReconciler: () => <span>hybrid reconciler</span> }));
vi.mock('@/components/cart/cart-mutation-toast-watcher', () => ({
    CartMutationToastWatcher: () => <span>mutation watcher</span>,
}));
vi.mock('@/components/cart/basket-handoff-warning', () => ({
    BasketHandoffWarning: () => <span>handoff warning</span>,
}));

describe('retail root commerce composition', () => {
    it('registers the basket lifecycle and lazy preference fallback', () => {
        expect(rootCommerceMiddlewares).toHaveLength(1);
        expect(rootCommercePreferenceMiddlewares).toEqual([shopperConfigurationsLoaderMiddleware]);
    });

    it('reads only the existing snapshot and seeds the provider without loading a basket', () => {
        const context = new RouterContextProvider();
        context.set(basketResourceContext, undefined);
        expect(loadRootCommerceData(context)).toEqual({ basketSnapshot: null });
        const snapshot = { basketId: 'existing', totalItemCount: 2, uniqueProductCount: 1, lastModified: 'revision' };
        const getBasket = vi.fn(() => {
            throw new Error('Root must not hydrate a basket');
        });
        context.set(basketResourceContext, {
            snapshot,
            hydrated: false,
            get current() {
                getBasket();
                return null;
            },
        });
        const data = loadRootCommerceData(context);
        expect((data as { basketSnapshot?: unknown }).basketSnapshot).toBe(snapshot);
        expect(
            renderToStaticMarkup(
                <RootCommerceProvider data={data}>
                    <RootCommerceEffects hybridEnabled={false} />
                </RootCommerceProvider>
            )
        ).toBe(
            '<section data-basket="existing"><span>cookie reconciler</span><span>mutation watcher</span><span>handoff warning</span></section>'
        );
        expect(getBasket).not.toHaveBeenCalled();
    });
});
