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
import { afterEach, expect, it, vi } from 'vitest';
import { useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useFetcher, type LoaderFunctionArgs } from 'react-router';
import { ConfigProvider } from '@salesforce/storefront-next-runtime/config';
import { SiteProvider } from '@salesforce/storefront-next-runtime/site-context';
import type { StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import type { ShopperBasketsV2 } from '@/scapi';
import { AuthContext } from '@/providers/auth';
import { mockConfig, mockSiteObject } from '@/test-utils/config';
import { StoreLocatorContext } from '@/extensions/store-locator/providers/context';
import { createStoreLocatorStore } from '@/extensions/store-locator/stores/store-locator-store';
import { CartReviewProvider } from '@/extensions/store-locator/providers/cart-review';
import { useCartReview, type CartReviewResponse } from '@/extensions/store-locator/providers/cart-review-context';
import { reviewFixture } from '@/extensions/store-locator/components/store-cart-review/review.fixture';

type Basket = ShopperBasketsV2.schemas['Basket'];
const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
};
const baseAssessment = () => {
    const result = reviewFixture(1);
    result.lines[0].inventoryMatches = true;
    return result;
};
const basketFor = (assessment: StoreCartAssessment): Basket => ({
    basketId: assessment.basketId,
    lastModified: '2026-12-02T12:00:00Z',
    currency: 'GBP',
    productItems: assessment.lines.map((line) => ({
        itemId: line.itemId,
        productId: line.productId,
        quantity: line.quantity,
        inventoryId: line.inventoryMatches ? assessment.selection.inventoryId : 'old-stock',
        optionItems: line.options.map((option) => ({ optionId: option.optionId, optionValueId: option.value })),
    })),
});
const ready = () => {
    const assessment = baseAssessment();
    assessment.inventoryReady = true;
    assessment.status = 'ready';
    assessment.lines[0].status = 'available';
    return assessment;
};
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

function setup({
    reply,
    mutation,
    enabled = true,
    initialReview,
    url = mockConfig.url,
    resourcePath = '/resource/store-cart-review',
    initialBasketLoading = false,
    initialReviewPending = false,
    initialReviewPromise,
    supportedCurrencies,
}: {
    reply: (args: LoaderFunctionArgs) => unknown;
    mutation?: () => unknown;
    enabled?: boolean;
    initialReview?: StoreCartAssessment;
    url?: typeof mockConfig.url;
    resourcePath?: string;
    initialBasketLoading?: boolean;
    initialReviewPending?: boolean;
    initialReviewPromise?: Promise<CartReviewResponse | undefined>;
    supportedCurrencies?: string[];
}) {
    const initial = baseAssessment();
    const initialResponse = initialReview ? { success: true as const, assessment: initialReview } : undefined;
    const states: boolean[] = [];
    let setBasket!: (basket: Basket) => void;
    let setBasketLoading!: (loading: boolean) => void;
    let setAuthVersion!: (value: string) => void;
    const store = createStoreLocatorStore({
        identityScope: 'guest-A',
        contextRevision: initial.selection.contextRevision,
        selectedStoreInfo: { id: 'B', name: 'Store B', inventoryId: 'stock-B', fulfillmentMode: 'pickup' },
    });
    const config = {
        ...mockConfig,
        url,
        features: {
            ...mockConfig.features,
            storeEntry: {
                fulfillmentModes: ['pickup', 'delivery'] as ('pickup' | 'delivery')[],
                ...mockConfig.features.storeEntry,
                enabled,
            },
            shopperContext: {
                ...mockConfig.features.shopperContext,
                enabled: true,
                storeSelectionEnabled: true,
                confirmedChangesEnabled: enabled,
                confirmedChangesCurrencies: supportedCurrencies,
            },
        },
    };
    function Probe() {
        const state = useCartReview();
        const fetcher = useFetcher();
        useLayoutEffect(() => {
            states.push(state?.inventoryBlocked ?? false);
        });
        return (
            <>
                <button disabled={state?.inventoryBlocked}>Checkout</button>
                <output data-testid="review">
                    {!state ? 'disabled' : state.loading ? 'loading' : (state.error ?? state.assessment?.assessmentId)}
                </output>
                <button onClick={state?.retry}>Retry</button>
                <fetcher.Form method="post" action="/action/cart-item-remove">
                    <button>Native edit</button>
                </fetcher.Form>
            </>
        );
    }
    function Root() {
        const [basket, update] = useState<Basket>(() => (initialBasketLoading ? {} : basketFor(initial)));
        const [basketLoading, updateLoading] = useState(initialBasketLoading);
        setBasketLoading = updateLoading;
        const [authVersion, updateAuthVersion] = useState('auth-v1');
        setAuthVersion = updateAuthVersion;
        setBasket = update;
        return (
            <ConfigProvider config={config}>
                <SiteProvider
                    site={{ ...mockSiteObject, id: 'site', alias: 'shop' }}
                    locale={{ id: 'en-GB', preferredCurrency: 'GBP' }}
                    currency="GBP"
                    language="en-GB">
                    <AuthContext.Provider value={{ userType: 'guest', authContextVersion: authVersion }}>
                        <StoreLocatorContext.Provider value={store}>
                            <CartReviewProvider
                                basket={basket}
                                initialReview={initialResponse}
                                initialReviewPending={initialReviewPending}
                                initialReviewPromise={initialReviewPromise}
                                basketLoading={basketLoading}>
                                <Probe />
                            </CartReviewProvider>
                        </StoreLocatorContext.Provider>
                    </AuthContext.Provider>
                </SiteProvider>
            </ConfigProvider>
        );
    }
    const loader = vi.fn(reply);
    const router = createMemoryRouter(
        [
            { path: '/shop/en-GB/cart', Component: Root },
            { path: resourcePath, loader },
            { path: '/action/cart-item-remove', action: () => mutation?.() ?? { success: true } },
        ],
        { initialEntries: ['/shop/en-GB/cart'] }
    );
    const view = render(<RouterProvider router={router} />);
    return { ...view, store, loader, setBasket, setBasketLoading, setAuthVersion, states, router };
}

it('preserves its child while the first basket supplies a supported currency', () => {
    const test = setup({
        initialBasketLoading: true,
        initialReviewPending: true,
        supportedCurrencies: ['GBP'],
        reply: () => ({ success: true, assessment: ready() }),
    });
    const checkout = screen.getByRole('button', { name: 'Checkout' });
    act(() => {
        test.setBasket(basketFor(baseAssessment()));
        test.setBasketLoading(false);
    });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBe(checkout);
    expect(checkout).toBeDisabled();
    test.router.dispose();
});

it('mounts current-store reads with the site/locale URL and auth binding; unsupported tenants do not fetch', async () => {
    const { loader, router } = setup({ enabled: false, reply: () => ({ success: true, assessment: ready() }) });
    expect(screen.getByTestId('review')).toHaveTextContent('disabled');
    expect(loader).not.toHaveBeenCalled();
    router.dispose();
    cleanup();
    const test = setup({
        reply: ({ request }) => {
            expect(new URL(request.url).pathname).toBe('/resource/store-cart-review');
            expect(new URL(request.url).searchParams.get('__authContext')).toBe('auth-v1');
            return { success: true, assessment: ready() };
        },
    });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    test.router.dispose();
});

it('keeps unresolved/error states blocked and retries against the real resource lifecycle', async () => {
    let phase = 0;
    const responses = [
        { success: false, code: 'STORE_CART_STALE' },
        { success: true, assessment: baseAssessment() },
        { success: true, assessment: ready() },
    ];
    const test = setup({ reply: () => responses[phase] });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('stale'));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    phase++;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('assessment-B'));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    phase++;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    test.router.dispose();
});

it('cancels obsolete reads and never lets an older basket response replace the current assessment', async () => {
    const old = deferred<unknown>();
    let oldSignal: AbortSignal | undefined;
    const next = ready();
    next.assessmentId = 'new-assessment';
    next.lines[0].quantity = 2;
    let requestCount = 0;
    const test = setup({
        reply: ({ request }) => {
            requestCount++;
            if (requestCount === 1) {
                oldSignal = request.signal;
                return old.promise;
            }
            return { success: true, assessment: next };
        },
    });
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    act(() => test.setBasket(basketFor(next)));
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('new-assessment'));
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => {
        old.resolve({ success: true, assessment: baseAssessment() });
        await old.promise;
    });
    expect(screen.getByTestId('review')).toHaveTextContent('new-assessment');
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    test.router.dispose();
});

it('invalidates readiness through a failed native edit until a fresh post-edit read completes', async () => {
    const edit = deferred<unknown>(),
        stock = deferred<unknown>();
    let reads = 0;
    const test = setup({
        reply: () => (++reads === 1 ? { success: true, assessment: ready() } : stock.promise),
        mutation: () => edit.promise,
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Native edit' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled());
    const start = test.states.length;
    await act(async () => {
        edit.resolve({ success: false });
        await edit.promise;
    });
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(test.states.slice(start)).not.toContain(false);
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    await act(async () => {
        stock.resolve({ success: true, assessment: ready() });
        await stock.promise;
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    test.router.dispose();
});

it('rejects an assessment from the prior shopper/context immediately and retries on a stale tab return', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const changedIdentityRead = deferred<unknown>();
    let reads = 0;
    const test = setup({
        reply: () => (++reads === 1 ? { success: true, assessment: ready() } : changedIdentityRead.promise),
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    act(() => test.store.setState({ generation: 1, identityScope: 'registered-C', contextRevision: 'context-C' }));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    await waitFor(() => expect(reads).toBe(2));
    // Finish the post-identity read before advancing its response age or returning focus.
    await act(async () => {
        changedIdentityRead.resolve({ success: true, assessment: ready() });
        await changedIdentityRead.promise;
    });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('stale'));
    const previous = test.loader.mock.calls.length;
    now += 30_000;
    await act(async () => {
        fireEvent.focus(window);
        await Promise.resolve();
    });
    await waitFor(() => expect(test.loader.mock.calls.length).toBeGreaterThan(previous));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    test.router.dispose();
});

it('reuses fresh server-loaded readiness and refreshes once when returning after 30 seconds', async () => {
    const freshnessStart = Date.now();
    let now = freshnessStart;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const test = setup({ initialReview: ready(), reply: () => ({ success: true, assessment: baseAssessment() }) });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    expect(test.loader).not.toHaveBeenCalled();
    for (const elapsed of [0, 1000, 29_999]) {
        now = freshnessStart + elapsed;
        fireEvent.focus(window);
        fireEvent(document, new Event('visibilitychange'));
        expect(test.loader).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    }
    now = freshnessStart + 30_000;
    fireEvent.focus(window);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled());
    test.router.dispose();
});

it('refreshes only when visible, joins an in-flight read and ages the completed response', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const fresh = deferred<unknown>();
    const test = setup({ initialReview: ready(), reply: () => fresh.promise });
    now += 30_000;
    fireEvent.focus(window);
    expect(test.loader).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    now += 30_000;
    fireEvent.focus(window);
    expect(test.loader).toHaveBeenCalledTimes(1);
    await act(async () => {
        fresh.resolve({ success: true, assessment: ready() });
        await fresh.promise;
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    now += 29_999;
    fireEvent.focus(window);
    expect(test.loader).toHaveBeenCalledTimes(1);
    now += 1;
    fireEvent.focus(window);
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(2));
    test.router.dispose();
});

it('invalidates ready data when only the auth rendering generation changes for the same shopper', async () => {
    const fresh = deferred<unknown>();
    const test = setup({
        initialReview: ready(),
        reply: ({ request }) => {
            expect(new URL(request.url).searchParams.get('__authContext')).toBe('auth-v2');
            return fresh.promise;
        },
    });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    act(() => test.setAuthVersion('auth-v2'));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    await waitFor(() => expect(test.loader).toHaveBeenCalled());
    await act(async () => {
        fresh.resolve({ success: true, assessment: baseAssessment() });
        await fresh.promise;
    });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    test.router.dispose();
});

it.each([
    {
        url: { prefix: '/:siteId/:localeId', excludeRoutes: [] },
        resourcePath: '/shop/en-GB/resource/store-cart-review',
    },
    { url: { search: '?site=:siteId&lng=:localeId' }, resourcePath: '/resource/store-cart-review' },
])('reads assessment with included-prefix/query routing: %j', async ({ url, resourcePath }) => {
    const test = setup({
        url,
        resourcePath,
        reply: ({ request }) => {
            const target = new URL(request.url);
            expect(target.pathname).toBe(resourcePath);
            if (url.search) {
                expect(target.searchParams.get('site')).toBe('shop');
                expect(target.searchParams.get('lng')).toBe('en-GB');
            }
            return { success: true, assessment: baseAssessment() };
        },
    });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('assessment-B'));
    test.router.dispose();
});

it.each([
    'assessment-first',
    'basket-first',
] as const)('overlaps mini-cart verification and basket loading without restarting the read (%s)', async (order) => {
    const pending = deferred<{ success: true; assessment: StoreCartAssessment }>();
    const test = setup({ initialBasketLoading: true, reply: () => pending.promise });
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    if (order === 'assessment-first') {
        await act(async () => {
            pending.resolve({ success: true, assessment: ready() });
            await pending.promise;
        });
        expect(screen.getByTestId('review')).toHaveTextContent('loading');
    }
    act(() => {
        test.setBasket(basketFor(baseAssessment()));
        test.setBasketLoading(false);
    });
    if (order === 'basket-first') {
        expect(test.loader.mock.calls[0][0].request.signal.aborted).toBe(false);
        await act(async () => {
            pending.resolve({ success: true, assessment: ready() });
            await pending.promise;
        });
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    expect(test.loader).toHaveBeenCalledTimes(1);
    // A later loader snapshot is a new verification, even when its basket values are identical.
    act(() => test.setBasket(basketFor(baseAssessment())));
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(2));
    test.router.dispose();
});

it('rejects a preloaded assessment that does not match the arriving basket', async () => {
    const test = setup({ initialBasketLoading: true, reply: () => ({ success: true, assessment: ready() }) });
    await waitFor(() => expect(test.loader).toHaveBeenCalledTimes(1));
    const changed = basketFor(baseAssessment());
    changed.productItems = changed.productItems?.map((item) => ({ ...item, quantity: 9 }));
    act(() => {
        test.setBasket(changed);
        test.setBasketLoading(false);
    });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('stale'));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    test.router.dispose();
});

it('waits for a consolidated mini-cart assessment instead of launching a second read', () => {
    const reply = vi.fn(() => ({ success: true, assessment: ready() }));
    setup({ reply, initialReviewPending: true });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    expect(screen.getByTestId('review')).toHaveTextContent('loading');
    expect(reply).not.toHaveBeenCalled();
});
it('accepts a bound mini-cart assessment without an independent verification request', () => {
    const reply = vi.fn();
    setup({ reply, initialReview: ready() });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    expect(reply).not.toHaveBeenCalled();
});

it('settles an empty response as retryable and recovers on tab return', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const emptyRead = deferred<Response>();
    let reads = 0;
    const test = setup({
        reply: () => (++reads === 1 ? emptyRead.promise : { success: true, assessment: ready() }),
    });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('loading'));
    await act(async () => {
        emptyRead.resolve(new Response(null, { status: 204 }));
        await emptyRead.promise;
    });
    await waitFor(() => expect(screen.getByTestId('review')).toHaveTextContent('unverified'));
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    now += 30_000;
    await act(async () => {
        fireEvent.focus(window);
        fireEvent(document, new Event('visibilitychange'));
        await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled());
    expect(test.loader).toHaveBeenCalledTimes(2);
    test.router.dispose();
});

it('keeps checkout blocked while the independently streamed cart review is pending, without a second request', async () => {
    const pending = deferred<CartReviewResponse | undefined>();
    const reply = vi.fn();
    const test = setup({ reply, initialReviewPromise: pending.promise });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeDisabled();
    expect(reply).not.toHaveBeenCalled();
    await act(async () => {
        pending.resolve({ success: true, assessment: ready() });
        await pending.promise;
    });
    expect(screen.getByRole('button', { name: 'Checkout' })).toBeEnabled();
    expect(reply).not.toHaveBeenCalled();
    test.router.dispose();
});
