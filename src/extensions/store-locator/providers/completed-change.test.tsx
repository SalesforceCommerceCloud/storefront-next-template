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
import { useEffect, useLayoutEffect, useRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider, type ShouldRevalidateFunctionArgs } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import BasketProvider, {
    useBasket,
    useBasketUpdater,
    useBasketRefreshPublisher,
    useBasketLoader,
} from '@/providers/basket';
import { useStoreQualificationPending, StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { StoreChangeAnnouncement, SelectionFeedback } from '@/extensions/store-locator/providers/selection';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import { createSelectionCoordinator } from '@/extensions/store-locator/stores/selection-coordinator';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import { useScapiFetcher } from '@/hooks/use-scapi-fetcher';
import { RESOURCE_API_ROUTE } from '@/lib/scapi/resource-encoding';
import { shouldRevalidate as listing } from '@/lib/revalidation/routes/category';
import { shouldRevalidate as product } from '@/lib/revalidation/routes/product';
import { shouldRevalidate as cart } from '@/lib/revalidation/routes/cart';
import { shouldRevalidate as checkout } from '@/lib/revalidation/routes/checkout';
import { shouldRevalidate as root } from '@/lib/revalidation/routes/root';
import enGB from '@/extensions/store-locator/locales/en-GB/translations.json';
import frFR from '@/extensions/store-locator/locales/fr-FR/translations.json';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
const createStore = () =>
    createStoreLocatorStore({
        identityScope: 'guest:site:en-GB:GBP',
        wholeBasketSwitchEnabled: true,
        selectedStoreInfo: { id: 'A', inventoryId: 'IA', fulfillmentMode: 'pickup' },
    });

function beginSelection(coordinator: ReturnType<typeof createSelectionCoordinator>) {
    const operation = coordinator.begin('B', 0);
    if (!operation) throw new Error('Expected fixture operation');
    return operation;
}

describe('verified completed-change consumer (native response double)', () => {
    it('publishes context, selection and calculated basket in one store notification', () => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const op = beginSelection(coordinator);
        const observations: string[] = [];
        store.subscribe(() => {
            const state = store.getState();
            if (!state.selectionPending)
                observations.push(
                    `${state.selectedStoreInfo?.id}:${state.contextRevision}:${state.completedChange?.result.basket.orderTotal}`
                );
        });
        coordinator.complete(op.id, completedChangeFixture());
        expect(observations.length).toBeGreaterThan(0);
        expect(new Set(observations)).toEqual(new Set(['B:opaque-B:20']));
    });

    it('publishes a verified switch and its unresolved-item assessment together', () => {
        const store = createStore(),
            coordinator = createSelectionCoordinator(store);
        const operation = beginSelection(coordinator);
        const result = completedChangeFixture();
        const assessment = result.storeChange.cartAssessment;
        const item = result.storeChange.basket.productItems?.[0];
        if (!assessment || !item) throw new Error('Missing fixture');
        assessment.inventoryReady = false;
        assessment.status = 'needs-attention';
        assessment.lines[0].status = 'unavailable';
        assessment.lines[0].inventoryMatches = false;
        item.inventoryId = 'IA';
        coordinator.complete(operation.id, result);
        const current = store.getState();
        expect(current.selectedStoreInfo?.id).toBe('B');
        expect(current.contextRevision).toBe('opaque-B');
        expect(current.completedChange?.result.cartAssessment?.inventoryReady).toBe(false);
        expect(current.completedChange?.result.basket.productItems?.[0].inventoryId).toBe('IA');
        expect(current.unverifiedStoreChange).toBeNull();
    });

    it('publishes a verified native result even when the separate account save fails', () => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const operation = beginSelection(coordinator);
        coordinator.complete(operation.id, {
            ...completedChangeFixture(),
            success: false,
            code: 'PREFERRED_STORE_PERSISTENCE_FAILED',
        });
        expect(store.getState()).toMatchObject({
            selectedStoreInfo: { id: 'B' },
            contextRevision: 'opaque-B',
            selectionError: 'PREFERRED_STORE_PERSISTENCE_FAILED',
            completedChange: { result: { basket: { orderTotal: 20 } } },
        });
    });

    it('adopts the existing empty-basket selection revision without claiming a calculated result', () => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const operation = beginSelection(coordinator);
        const fixture = completedChangeFixture();
        coordinator.complete(operation.id, {
            success: true,
            selectedStoreInfo: fixture.selectedStoreInfo,
            shoppingContext: fixture.storeChange.shoppingContext,
            effects: fixture.effects,
        });
        expect(store.getState()).toMatchObject({
            selectedStoreInfo: { id: 'B' },
            contextRevision: 'opaque-B',
            completedChange: null,
        });
    });

    it.each(['recovering', 'mismatch'] as const)('withholds partial or mismatched publication: %s', (status) => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const op = beginSelection(coordinator);
        const result = completedChangeFixture();
        if (status === 'mismatch') result.storeChange.shoppingContext.preparingStoreId = 'C';
        coordinator.complete(
            op.id,
            status === 'mismatch'
                ? result
                : { ...result, storeChange: { status, operationId: 'completed-fixture-operation' } }
        );
        expect(store.getState()).toMatchObject({
            selectedStoreInfo: { id: 'A' },
            completedChange: null,
            selectionError: 'outcome_unknown',
        });
        // Ordinary preference reconciliation must not clear confirmed-operation recovery.
        expect(coordinator.retry(0)).toBeNull();
        expect(coordinator.begin('C', 0)).toBeNull();
        // An already-settled request cannot publish a later result. Recovery requires a fresh page/choice.
        coordinator.complete(op.id, completedChangeFixture());
        expect(store.getState().selectedStoreInfo?.id).toBe('A');
        expect(store.getState().completedChange).toBeNull();
        expect(store.getState().unverifiedStoreChange).not.toBeNull();
    });

    it('ignores a completed operation after an identity generation changes', () => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const op = beginSelection(coordinator);
        store.setState({ generation: 1, identityScope: 'registered', selectionPending: false });
        coordinator.complete(op.id, completedChangeFixture());
        expect(store.getState().completedChange).toBeNull();
        expect(store.getState().selectedStoreInfo?.id).toBe('A');
    });

    it('shows the calculated basket immediately and rejects a retained A updater, even with a later timestamp', async () => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        let lateUpdate!: ReturnType<typeof useBasketUpdater>;
        let update!: ReturnType<typeof useBasketUpdater>;
        let lateRefresh: ReturnType<typeof useBasketRefreshPublisher>;
        let hydrate!: ReturnType<typeof useBasketLoader>;
        let reads = 0;
        function Basket() {
            const basket = useBasket();
            update = useBasketUpdater();
            const publish = useBasketRefreshPublisher();
            hydrate = useBasketLoader();
            useLayoutEffect(() => {
                lateUpdate ??= update;
                lateRefresh ??= publish;
            }, [publish]);
            return <output data-testid="basket">{basket?.orderTotal ?? 'pending'}</output>;
        }
        const router = createMemoryRouter([
            {
                path: `${RESOURCE_API_ROUTE}/:resource`,
                loader: () => {
                    reads++;
                    return {
                        success: true,
                        data: completedChangeFixture().storeChange.basket,
                        contextRevision: 'opaque-B',
                    };
                },
            },
            {
                path: '/',
                element: (
                    <StoreLocatorContext.Provider value={store}>
                        <BasketProvider basket={{ basketId: 'completed-cart', orderTotal: 10 }}>
                            <Basket />
                        </BasketProvider>
                    </StoreLocatorContext.Provider>
                ),
            },
        ]);
        const view = render(<RouterProvider router={router} />);
        expect(screen.getByTestId('basket')).toHaveTextContent('10');
        let op!: NonNullable<ReturnType<typeof coordinator.begin>>;
        act(() => {
            op = beginSelection(coordinator);
        });
        expect(screen.getByTestId('basket')).toHaveTextContent('pending');
        act(() => {
            coordinator.complete(op.id, completedChangeFixture());
        });
        expect(screen.getByTestId('basket')).toHaveTextContent('20');
        const signal = vi.fn();
        window.addEventListener('sfnext:stale-commerce-response', signal);
        try {
            act(() => {
                lateUpdate({ basketId: 'completed-cart', orderTotal: 10, lastModified: '2099-01-01T00:00:00Z' });
            });
            expect(screen.getByTestId('basket')).toHaveTextContent('20');
            expect(signal).toHaveBeenCalledTimes(1);
            const cookieBefore = document.cookie;
            act(() => {
                lateRefresh?.({
                    success: true,
                    basketId: 'completed-cart',
                    basket: completedChangeFixture().storeChange.basket,
                    snapshot: null,
                    cookie: 'completed_stale_fixture=bad; path=/',
                });
            });
            expect(document.cookie).toBe(cookieBefore);
            expect((signal.mock.calls[0][0] as CustomEvent).detail).toEqual({
                surface: 'basket',
                reason: 'scope-changed',
            });
            act(() => {
                update({
                    ...completedChangeFixture().storeChange.basket,
                    orderTotal: 25,
                    lastModified: '2026-12-01T12:00:02Z',
                });
            });
            expect(screen.getByTestId('basket')).toHaveTextContent('25');
            await act(async () => {
                hydrate();
                await Promise.resolve();
            });
            await waitFor(() => expect(reads).toBe(1));
            expect(screen.getByTestId('basket')).toHaveTextContent('25');
            act(() => {
                store.setState({ generation: 1, identityScope: 'new-shopper', completedChange: null });
            });
            expect(screen.getByTestId('basket')).toHaveTextContent('pending');
        } finally {
            window.removeEventListener('sfnext:stale-commerce-response', signal);
            view.unmount();
            router.dispose();
        }
    });

    it.each([
        ['en-GB', enGB],
        ['fr-FR', frFR],
    ] as const)('announces completed switches that still require item review in %s', async (locale, dictionary) => {
        const store = createStore(),
            coordinator = createSelectionCoordinator(store);
        const i18n = createInstance();
        await i18n.init({
            lng: locale,
            fallbackLng: 'en-GB',
            resources: { 'en-GB': { extStoreLocator: enGB }, [locale]: { extStoreLocator: dictionary } },
        });
        const result = completedChangeFixture();
        const assessment = result.storeChange.cartAssessment;
        const item = result.storeChange.basket.productItems?.[0];
        if (!assessment || !item) throw new Error('Missing fixture');
        assessment.inventoryReady = false;
        assessment.status = 'needs-attention';
        assessment.lines[0].status = 'unavailable';
        assessment.lines[0].inventoryMatches = false;
        item.inventoryId = 'IA';
        render(
            <I18nextProvider i18n={i18n}>
                <StoreLocatorContext.Provider value={store}>
                    <StoreChangeAnnouncement />
                </StoreLocatorContext.Provider>
            </I18nextProvider>
        );
        act(() => {
            const operation = beginSelection(coordinator);
            coordinator.complete(operation.id, result);
        });
        expect(screen.getByRole('status')).toHaveTextContent(
            i18n.t('extStoreLocator:storeLocator.cartReview.attention', { count: 1, store: 'Store B' })
        );
    });

    it.each([
        ['en-GB', enGB, 'Store changed to Store B.'],
        ['fr-FR', frFR, 'Votre magasin est désormais Store B.'],
    ] as const)('announces verified completion accessibly in %s', async (locale, dictionary, message) => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const i18n = createInstance();
        await i18n.init({
            lng: locale,
            fallbackLng: 'en-GB',
            resources: { 'en-GB': { extStoreLocator: enGB }, [locale]: { extStoreLocator: dictionary } },
        });
        render(
            <I18nextProvider i18n={i18n}>
                <StoreLocatorContext.Provider value={store}>
                    <StoreChangeAnnouncement />
                    <SelectionFeedback
                        retry={() => {
                            coordinator.retry(0);
                        }}
                    />
                </StoreLocatorContext.Provider>
            </I18nextProvider>
        );
        expect(document.querySelector('[data-store-selection-status]')).toBeEmptyDOMElement();
        let op!: ReturnType<typeof beginSelection>;
        act(() => {
            op = beginSelection(coordinator);
        });
        expect(document.querySelector('[data-store-selection-status]')).toHaveAttribute('aria-live', 'polite');
        expect(document.querySelector('[data-store-selection-status]')).toHaveTextContent(
            i18n.t('extStoreLocator:storeLocator.selection.saving')
        );
        expect(document.querySelector('[data-store-selection-status]')).not.toHaveTextContent(message);
        act(() => {
            coordinator.complete(op.id, completedChangeFixture());
        });
        expect(screen.getByText(message).closest('[role="status"]')).toBeInTheDocument();
    });
});

describe('open panel response provenance', () => {
    it.each([
        false,
        true,
    ])('rejects delayed A across B, Back/Forward and an identity change (failure: %s)', async (failure) => {
        const store = createStore();
        const coordinator = createSelectionCoordinator(store);
        const old = deferred<unknown>();
        let requests = 0;
        function Panel() {
            const quote = useScapiFetcher('shopperSearch', 'getSearchSuggestions', {
                params: { query: { q: 'milk', expand: ['prices'] } },
            });
            const loaded = useRef(false);
            useEffect(() => {
                if (!loaded.current) {
                    loaded.current = true;
                    void quote.load();
                }
            }, [quote]);
            return (
                <output data-testid="quote">
                    {quote.data ? String((quote.data as { price?: number }).price) : quote.errors ? 'error' : 'pending'}
                </output>
            );
        }
        const router = createMemoryRouter([
            {
                path: '/',
                Component: () => (
                    <StoreLocatorContext.Provider value={store}>
                        <Panel />
                        <Outlet />
                    </StoreLocatorContext.Provider>
                ),
                children: [
                    { index: true, element: <p>Listing</p> },
                    { path: 'product', element: <p>PDP</p> },
                ],
            },
            {
                path: `${RESOURCE_API_ROUTE}/:resource`,
                loader: () => {
                    requests++;
                    if (requests === 1) return old.promise;
                    if (failure && requests === 2) return { success: false, errors: ['provider-unavailable'] };
                    return { success: true, data: { price: store.getState().generation ? 30 : 20 } };
                },
            },
        ]);
        try {
            render(<RouterProvider router={router} />);
            await waitFor(() => expect(requests).toBe(1));
            let op!: NonNullable<ReturnType<typeof coordinator.begin>>;
            act(() => {
                op = beginSelection(coordinator);
            });
            act(() => {
                coordinator.complete(op.id, completedChangeFixture());
            });
            await waitFor(() => expect(screen.getByTestId('quote')).toHaveTextContent(failure ? 'error' : '20'));
            await act(async () => {
                await router.navigate('/product');
                await router.navigate(-1);
                await router.navigate(1);
            });
            act(() => {
                old.resolve({ success: true, data: { price: 10 } });
            });
            await waitFor(() => expect(screen.getByTestId('quote')).not.toHaveTextContent('10'));
            act(() => {
                store.setState({ generation: 1, identityScope: 'registered', completedChange: null });
            });
            await waitFor(() => expect(screen.getByTestId('quote')).toHaveTextContent('30'));
            expect(requests).toBe(3);
        } finally {
            old.resolve({ success: false });
            router.dispose();
        }
    });
});

it.each([
    listing,
    product,
    cart,
    checkout,
    root,
])('refreshes a verified operation through existing route policies, holding recovery', (policy) => {
    const args = {
        currentUrl: new URL('https://example.com/search?q=milk&sort=price'),
        nextUrl: new URL('https://example.com/search?q=milk&sort=price'),
        formAction: '/action/confirmed-operation-fixture',
        formMethod: 'POST',
        defaultShouldRevalidate: false,
        actionResult: { ...completedChangeFixture(), revalidateTags: ['checkout.update'] },
    } as ShouldRevalidateFunctionArgs;
    expect(policy(args)).toBe(true);
    expect(
        policy({
            ...args,
            actionResult: { success: true, storeChange: { status: 'recovering' }, revalidateTags: ['checkout.update'] },
        })
    ).toBe(false);
    expect(args.currentUrl.search).toBe('?q=milk&sort=price');
});

it('keeps financial presentation blocked after a fresh recovery attempt fails before writing', () => {
    const store = createStore();
    store.setState({
        unverifiedStoreChange: { status: 'recovering', operationId: 'uncertain' },
        selectionError: 'STORE_CART_STALE',
    });
    function Guard() {
        return <p>{useStoreQualificationPending(true) ? 'Blocked until verified' : 'Ready'}</p>;
    }
    render(
        <StoreLocatorContext.Provider value={store}>
            <Guard />
        </StoreLocatorContext.Provider>
    );
    expect(screen.getByText('Blocked until verified')).toBeInTheDocument();
});
