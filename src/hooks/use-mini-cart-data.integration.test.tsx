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
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { it, expect } from 'vitest';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig, mockSiteObject } from '@/test-utils/config';
import { AuthContext } from '@/providers/auth';
import BasketProvider, { useBasket, useBasketUpdater, useBasketSnapshot } from '@/providers/basket';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import { createSelectionCoordinator } from '@/extensions/store-locator/stores/selection-coordinator';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import { useMiniCartData, useMiniCartDataLoader } from '@/hooks/use-mini-cart-data';
import { miniCartReviewScope } from '@/extensions/store-locator/lib/mini-cart-review-prefetch';
import { useMiniCartReviewPrefetch } from '@/extensions/store-locator/hooks/use-mini-cart-review-prefetch';

it.each([
    'authVersion',
    'siteId',
    'localeId',
    'currency',
] as const)('separates the whole shared response when local %s changes', async (field) => {
    let resolveA!: (value: unknown) => void;
    let resolveB!: (value: unknown) => void;
    const pendingA = new Promise<unknown>((resolve) => {
        resolveA = resolve;
    });
    const pendingB = new Promise<unknown>((resolve) => {
        resolveB = resolve;
    });
    let reads = 0;
    let changeScope!: () => void;
    function Panel() {
        const data = useMiniCartData();
        return <output data-testid="scoped-product">{data.productsById.milk?.name ?? 'pending'}</output>;
    }
    function Header() {
        useMiniCartDataLoader();
        return <Panel />;
    }
    function App() {
        const [scope, setScope] = React.useState({
            authVersion: 'auth-A',
            siteId: 'site-A',
            localeId: 'en-GB',
            currency: 'GBP',
        });
        changeScope = () => setScope((current) => ({ ...current, [field]: `${current[field]}-B` }));
        return (
            <ConfigProvider config={mockConfig}>
                <SiteProvider
                    site={{ ...mockSiteObject, id: scope.siteId }}
                    locale={{ id: scope.localeId, preferredCurrency: scope.currency }}
                    currency={scope.currency}
                    language="en-GB">
                    <AuthContext.Provider value={{ userType: 'guest', authContextVersion: scope.authVersion }}>
                        <BasketProvider
                            snapshot={{
                                basketId: 'basket',
                                totalItemCount: 1,
                                uniqueProductCount: 1,
                                lastModified: '',
                            }}>
                            <Header />
                        </BasketProvider>
                    </AuthContext.Provider>
                </SiteProvider>
            </ConfigProvider>
        );
    }
    const router = createMemoryRouter([
        { path: '/', element: <App /> },
        { path: '/resource/basket-products', loader: () => (++reads === 1 ? pendingA : pendingB) },
    ]);
    const view = render(<RouterProvider router={router} />);
    const response = (name: string) => ({
        basket: {
            basketId: 'basket',
            lastModified: '2026-12-01T12:00:00Z',
            productItems: [{ itemId: 'line', productId: 'milk', quantity: 1 }],
        },
        productsById: { milk: { id: 'milk', name } },
    });
    try {
        await waitFor(() => expect(reads).toBe(1));
        act(changeScope);
        await waitFor(() => expect(reads).toBe(2));
        await act(async () => {
            resolveA(response('old scope'));
            await pendingA;
        });
        expect(screen.getByTestId('scoped-product')).toHaveTextContent('pending');
        await act(async () => {
            resolveB(response('new scope'));
            await pendingB;
        });
        expect(screen.getByTestId('scoped-product')).toHaveTextContent('new scope');
        expect(reads).toBe(2);
        expect(router.state.fetchers.size).toBeLessThanOrEqual(1);
    } finally {
        view.unmount();
        router.dispose();
    }
});
it.each([
    '2026-12-01T12:00:00Z',
    '2026-12-01T12:01:00Z',
])('fences A mini-cart response at %s and accepts fresh B data with real enabled policy', async (lastModified) => {
    const store = createStoreLocatorStore({
        identityScope: 'guest',
        contextRevision: 'opaque-A',
        selectedStoreInfo: { id: 'A', inventoryId: 'IA', fulfillmentMode: 'pickup' },
    });
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const config = {
        ...mockConfig,
        features: {
            ...mockConfig.features,
            shopperContext: {
                ...mockConfig.features.shopperContext,
                confirmedChangesEnabled: true,
                storeSelection: undefined,
            },
        },
    };
    let resolveA!: (x: unknown) => void;
    let resolveB!: (x: unknown) => void;
    let reads = 0;
    let updateBasket!: ReturnType<typeof useBasketUpdater>;
    const delayedA = new Promise<unknown>((done) => (resolveA = done));
    const delayedB = new Promise<unknown>((done) => (resolveB = done));
    let setPanel!: (value: boolean) => void;
    const scopes: string[] = [];
    function Panel() {
        const data = useMiniCartData();
        return (
            <>
                <output data-testid="accepted-review">{String(!!data.storeCartReview)}</output>
                <output data-testid="mini-total">{data.basket?.orderTotal ?? 'pending'}</output>
                <output data-testid="product">{data.productsById.milk?.name}</output>
            </>
        );
    }
    function Header() {
        useMiniCartDataLoader();
        const policy = useMiniCartReviewPrefetch();
        expect(policy.enabled).toBe(true);
        scopes.push(policy.scope);
        const [open, setOpen] = React.useState(true);
        setPanel = setOpen;
        return open ? <Panel /> : null;
    }
    function Observe() {
        const b = useBasket();
        const snapshot = useBasketSnapshot();
        updateBasket = useBasketUpdater();
        return (
            <>
                <output data-testid="total">{b?.orderTotal ?? 'pending'}</output>
                <output data-testid="count">{snapshot?.totalItemCount}</output>
            </>
        );
    }
    const router = createMemoryRouter([
        { path: '/resource/basket-products', loader: () => (++reads === 1 ? delayedA : delayedB) },
        {
            path: '/',
            element: (
                <ConfigProvider config={config}>
                    <SiteProvider
                        site={{ ...mockSiteObject, id: 'site' }}
                        locale={{ id: 'en-GB', preferredCurrency: 'GBP' }}
                        currency="GBP"
                        language="en-GB">
                        <AuthContext.Provider value={{ userType: 'guest', authContextVersion: 'auth-v1' }}>
                            <StoreLocatorContext.Provider value={store}>
                                <BasketProvider
                                    basket={{
                                        basketId: 'completed-cart',
                                        lastModified: '2026-12-01T11:59:59Z',
                                        orderTotal: 10,
                                        productItems: [{ itemId: 'line-1', productId: 'milk', quantity: 2 }],
                                    }}
                                    snapshot={{
                                        basketId: 'completed-cart',
                                        totalItemCount: 2,
                                        uniqueProductCount: 1,
                                        lastModified: '2026-12-01T11:59:59Z',
                                    }}>
                                    <Header />
                                    <Observe />
                                </BasketProvider>
                            </StoreLocatorContext.Provider>
                        </AuthContext.Provider>
                    </SiteProvider>
                </ConfigProvider>
            ),
        },
    ]);
    const view = render(<RouterProvider router={router} />);
    try {
        await waitFor(() => expect(reads).toBe(1));
        act(() => setPanel(false)); // Close A mini cart; header keeps the shared fetcher alive.
        act(() => {
            const op = coordinator.begin('B', 0);
            if (!op?.operationId) throw new Error('Expected confirmed selection operation');
            const completed = completedChangeFixture();
            completed.storeChange.operationId = op.operationId;
            coordinator.complete(op.id, completed);
        });
        expect(screen.getByTestId('total')).toHaveTextContent('20');
        expect(screen.getByTestId('count')).toHaveTextContent('1');
        expect(scopes).toContain(miniCartReviewScope('auth-v1', 'site', 'en-GB', 'GBP', 'opaque-A'));
        expect(scopes.at(-1)).toBe(miniCartReviewScope('auth-v1', 'site', 'en-GB', 'GBP', 'opaque-B'));
        act(() =>
            updateBasket({
                ...completedChangeFixture('A', 10).storeChange.basket,
                lastModified: '2026-12-01T12:00:00Z',
            })
        );
        expect(screen.getByTestId('total')).toHaveTextContent('20');
        expect(screen.getByTestId('count')).toHaveTextContent('1');
        act(() => setPanel(true)); // Reopen after B completes, while the A response is still pending.
        await waitFor(() => expect(reads).toBe(2));
        const fixtureA = completedChangeFixture('A', 10);
        const basketA = { ...fixtureA.storeChange.basket, lastModified };
        await act(
            async () =>
                await Promise.resolve(
                    resolveA({
                        basket: basketA,
                        productsById: { milk: { id: 'milk', name: 'Store A milk' } },
                        storeCartReviewPrefetch: {
                            scope: miniCartReviewScope('auth-v1', 'site', 'en-GB', 'GBP', 'opaque-A'),
                            issuedAt: Date.now(),
                            response: { success: true, assessment: fixtureA.storeChange.cartAssessment },
                        },
                    })
                )
        );
        await waitFor(() => expect(reads).toBe(2)); // B refresh is pending separately, so observed A is not a repeated mocked B response.
        expect(screen.getByTestId('accepted-review')).toHaveTextContent('false'); // The A response cannot seed the B assessment either.
        expect(screen.getByTestId('total')).toHaveTextContent('20');
        expect(screen.getByTestId('count')).toHaveTextContent('1');
        expect(screen.getByTestId('mini-total')).toHaveTextContent('pending');
        expect(screen.getByTestId('product')).toBeEmptyDOMElement();
        const fixtureB = completedChangeFixture('B', 30);
        await act(
            async () =>
                await Promise.resolve(
                    resolveB({
                        basket: { ...fixtureB.storeChange.basket, lastModified: '2026-12-01T12:02:00Z' },
                        productsById: { milk: { id: 'milk', name: 'Store B milk' } },
                        storeCartReviewPrefetch: {
                            scope: miniCartReviewScope('auth-v1', 'site', 'en-GB', 'GBP', 'opaque-B'),
                            issuedAt: Date.now(),
                            response: { success: true, assessment: fixtureB.storeChange.cartAssessment },
                        },
                    })
                )
        );
        await waitFor(() => expect(screen.getByTestId('total')).toHaveTextContent('30'));
        expect(screen.getByTestId('mini-total')).toHaveTextContent('30');
        expect(screen.getByTestId('accepted-review')).toHaveTextContent('true');
        expect(screen.getByTestId('product')).toHaveTextContent('Store B milk');
        act(() => setPanel(false));
        act(() => setPanel(true));
        expect(reads).toBe(2);
    } finally {
        view.unmount();
        router.dispose();
    }
});
