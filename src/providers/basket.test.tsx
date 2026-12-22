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
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { memo, useLayoutEffect, type PropsWithChildren } from 'react';
import { hydrateRoot } from 'react-dom/client';
import type { ShopperBasketsV2 } from '@/scapi';
import BasketProvider, {
    BasketCookieReconciler,
    useBasket,
    useBasketHydrated,
    useBasketLoader,
    useBasketReset,
    useBasketSnapshot,
    useBasketUpdater,
    useBasketRefreshPublisher,
} from './basket';
import { useScapiFetcher } from '@/hooks/use-scapi-fetcher';
import { useBasketItemState } from '@/hooks/use-basket-item-state';
import { BASKET_COOKIE_NAME, type BasketSnapshot } from '@/lib/basket/cookie';

type MockFetcher = {
    load: ReturnType<typeof vi.fn>;
    data?: ShopperBasketsV2.schemas['Basket'];
    success: boolean;
    state: string;
    errors?: string[];
};

const mockFetcher: MockFetcher = {
    load: vi.fn(),
    data: undefined,
    success: false,
    state: 'idle',
    errors: undefined,
};

vi.mock('@/hooks/use-scapi-fetcher', () => ({
    useScapiFetcher: vi.fn(() => ({ ...mockFetcher }) as unknown as ReturnType<typeof useScapiFetcher>),
}));

vi.mock('@/hooks/use-scapi-fetcher-effect', async () => {
    const React = await import('react');
    return {
        useScapiFetcherEffect: (
            fetcher: MockFetcher,
            config: { onSuccess?: (data?: unknown) => void; onError?: (errors?: string[]) => void }
        ) => {
            const { onSuccess, onError } = config;
            const prevStateRef = React.useRef<string | undefined>(fetcher.state);
            const prevSuccessRef = React.useRef<boolean>(fetcher.success);

            React.useEffect(() => {
                const stateChanged = prevStateRef.current !== fetcher.state;
                const successChanged = prevSuccessRef.current !== fetcher.success;
                if ((stateChanged && fetcher.state === 'idle') || successChanged) {
                    if (fetcher.success && onSuccess) {
                        onSuccess(fetcher.data);
                    } else if (!fetcher.success && fetcher.errors && onError) {
                        onError(fetcher.errors);
                    }
                }
                prevStateRef.current = fetcher.state;
                prevSuccessRef.current = fetcher.success;
            }, [fetcher.state, fetcher.success, fetcher.data, fetcher.errors, onSuccess, onError]);
        },
    };
});

// BasketCookieReconciler reads react-router's useFetchers() as a re-render heartbeat; the rest of the provider is
// router-agnostic. A hoisted holder lets each test drive the fetcher list without standing up a data router.
const routerFetchersMock = vi.hoisted(() => ({ current: [] as Array<{ state: string; data?: unknown }> }));

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return { ...actual, useFetchers: () => routerFetchersMock.current };
});

const clearBasketCookie = () => {
    document.cookie = `${BASKET_COOKIE_NAME}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
};

const writeBasketCookie = (value: string) => {
    document.cookie = `${BASKET_COOKIE_NAME}=${value}; path=/`;
};

describe('BasketProvider hooks', () => {
    const mockBasket: ShopperBasketsV2.schemas['Basket'] = {
        basketId: 'basket-123',
        productItems: [],
    };
    const mockSnapshot: BasketSnapshot = {
        basketId: 'basket-123',
        totalItemCount: 0,
        uniqueProductCount: 0,
        lastModified: '',
    };

    beforeEach(() => {
        mockFetcher.load = vi.fn();
        mockFetcher.data = undefined;
        mockFetcher.success = false;
        mockFetcher.state = 'idle';
        mockFetcher.errors = undefined;
        vi.mocked(useScapiFetcher).mockClear();
        routerFetchersMock.current = [];
        clearBasketCookie();
    });

    afterEach(() => {
        clearBasketCookie();
    });

    const wrapperWithProps = (props: {
        basket?: ShopperBasketsV2.schemas['Basket'];
        snapshot?: BasketSnapshot | null;
    }) => {
        const Wrapper = ({ children }: PropsWithChildren) => <BasketProvider {...props}>{children}</BasketProvider>;
        Wrapper.displayName = 'BasketProviderTestWrapper';
        return Wrapper;
    };

    it('requests approaching discounts when refreshing the basket', () => {
        renderHook(() => useBasket({ autoLoad: true }), { wrapper: wrapperWithProps({ snapshot: mockSnapshot }) });
        expect(useScapiFetcher).toHaveBeenCalledWith('shopperBasketsV2', 'getBasket', {
            params: { path: { basketId: 'basket-123' }, query: { expand: ['approaching_discounts'] } },
        });
    });

    describe('useBasket', () => {
        it('returns the basket from context without fetching', () => {
            const { result } = renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: wrapperWithProps({ basket: mockBasket }),
            });

            expect(result.current).toBe(mockBasket);
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('loads the basket when missing but snapshot exists', async () => {
            renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });
        });

        it('hydrates the basket in context on successful fetch', async () => {
            const { result, rerender } = renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toBeUndefined();

            mockFetcher.data = mockBasket;
            mockFetcher.success = true;
            rerender();

            await waitFor(() => {
                expect(result.current).toBe(mockBasket);
            });
        });

        it('does not call load when neither basket nor snapshot is present', () => {
            renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: wrapperWithProps({}),
            });

            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('does not call load by default (autoLoad defaults to false)', async () => {
            // Default semantics: useBasket() is read-only. Auto-fetch on mount must require an
            // explicit { autoLoad: true } opt-in, so the SSR HTML stays cache-safe and routes that
            // loader-hydrate the basket don't pay for a redundant client-side GET.
            renderHook(() => useBasket(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await Promise.resolve();
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('does not call load when autoLoad is false even if snapshot is present', async () => {
            renderHook(() => useBasket({ autoLoad: false }), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            // Give any potential auto-load effect a chance to fire.
            await Promise.resolve();
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('still returns the current basket when autoLoad is false', () => {
            const { result } = renderHook(() => useBasket({ autoLoad: false }), {
                wrapper: wrapperWithProps({ basket: mockBasket, snapshot: mockSnapshot }),
            });

            expect(result.current).toBe(mockBasket);
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('reflects later basket updates from another consumer when autoLoad is false', async () => {
            // A read-only consumer (autoLoad: false) on PDP must still observe basket hydration when
            // a sibling consumer triggers loadBasket() — e.g., the mini-cart sheet auto-loads when opened.
            const loaderRef: { current: (() => void) | null } = { current: null };
            const Consumer = () => {
                loaderRef.current = useBasketLoader();
                return useBasket({ autoLoad: false });
            };

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toBeUndefined();
            expect(mockFetcher.load).not.toHaveBeenCalled();

            // Sibling triggers an explicit load.
            act(() => {
                loaderRef.current?.();
            });
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // Resolved payload should propagate to the autoLoad-disabled consumer.
            mockFetcher.data = mockBasket;
            mockFetcher.success = true;
            rerender();

            await waitFor(() => {
                expect(result.current).toBe(mockBasket);
            });
        });

        it('starts loading when autoLoad flips from false to true', async () => {
            type Props = { autoLoad: boolean };
            let currentProps: Props = { autoLoad: false };

            const { rerender } = renderHook(() => useBasket({ autoLoad: currentProps.autoLoad }), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await Promise.resolve();
            expect(mockFetcher.load).not.toHaveBeenCalled();

            currentProps = { autoLoad: true };
            rerender();

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });
        });

        it('does not refetch the same basketId after an initial load', async () => {
            const { rerender } = renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            rerender();
            rerender();

            expect(mockFetcher.load).toHaveBeenCalledTimes(1);
        });

        it('refetches when basketId changes between renders', async () => {
            type Props = { snapshot?: BasketSnapshot | null };
            let currentProps: Props = { snapshot: mockSnapshot };

            const { rerender } = renderHook(() => useBasket({ autoLoad: true }), {
                wrapper: ({ children }) => <BasketProvider snapshot={currentProps.snapshot}>{children}</BasketProvider>,
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            currentProps = { snapshot: { ...mockSnapshot, basketId: 'basket-changed' } };
            rerender();

            // lastFetchedIdRef only guards against re-fetching the *same* id; a new id must trigger load()
            // again, otherwise a basket hand-off (e.g. guest → registered merge) would leave the UI stuck.
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(2);
            });
        });

        it('does not hydrate the basket when the fetch succeeds without data', async () => {
            mockFetcher.state = 'loading';

            const Consumer = () => ({
                basket: useBasket({ autoLoad: true }),
                hydrated: useBasketHydrated(),
            });

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = undefined;
            rerender();

            // Nothing to assert on state besides the absence of a hydration flip — the
            // onSuccess branch short-circuits when data is falsy.
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });
            expect(result.current.basket).toBeUndefined();
            expect(result.current.hydrated).toBe(false);
        });

        it('marks hydration as true and records errors on failed fetch', async () => {
            mockFetcher.state = 'loading';

            const Consumer = () => {
                const basket = useBasket({ autoLoad: true });
                const hydrated = useBasketHydrated();
                return { basket, hydrated };
            };

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current.hydrated).toBe(false);

            mockFetcher.state = 'idle';
            mockFetcher.success = false;
            mockFetcher.errors = ['network-error'];
            rerender();

            await waitFor(() => {
                expect(result.current.hydrated).toBe(true);
            });
            expect(result.current.basket).toBeUndefined();
        });

        it('drops a stale onSuccess payload when basketId changed mid-flight', async () => {
            // Defense-in-depth guard: useScapiFetcher's key includes basketId, so a basketId change
            // normally swaps the underlying useFetcher slot and the old request's resolution does
            // not reach this provider's onSuccess. If that key construction ever changed, a stale
            // basket payload could land in context after a guest→registered handoff. The id-equality
            // check in onSuccess prevents the write regardless of upstream key behavior.
            //
            // The test passes `basket` alongside `snapshot` so useBasket's auto-load effect skips
            // (current is defined). We drive the load explicitly via useBasketLoader, then flip the
            // snapshot id without re-triggering loadBasket, leaving inFlightIdRef pinned at the
            // original id when the fetcher resolves.
            mockFetcher.state = 'loading';

            type Props = { snapshot: BasketSnapshot; basket: ShopperBasketsV2.schemas['Basket'] };
            let currentProps: Props = { snapshot: mockSnapshot, basket: mockBasket };

            const loaderRef: { current: (() => void) | null } = { current: null };
            const Consumer = () => {
                loaderRef.current = useBasketLoader();
                return { basket: useBasket(), hydrated: useBasketHydrated() };
            };

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: ({ children }) => (
                    <BasketProvider snapshot={currentProps.snapshot} basket={currentProps.basket}>
                        {children}
                    </BasketProvider>
                ),
            });

            // Drive the load explicitly so inFlightIdRef holds the original basket id.
            act(() => {
                loaderRef.current?.();
            });
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // basketId flips before the in-flight A request resolves. useBasket does not re-trigger
            // loadBasket because `current` is already defined.
            currentProps = {
                snapshot: { ...mockSnapshot, basketId: 'basket-merged' },
                basket: mockBasket,
            };
            rerender();

            // Now the original request "resolves" with basket A's data. completedId is still 'A',
            // basketIdForFetcherRef is now 'basket-merged' — the guard drops the payload.
            const staleData: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'stale-product', quantity: 1 }],
            };
            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = staleData;
            rerender();

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });
            // Context still reflects the prop basket; the stale payload (stale-product item) did
            // not land. hydrated stays as it was (true from the basket prop, no error).
            expect(result.current.basket?.productItems).toEqual([]);
        });

        it('drops a stale onError when basketId changed mid-flight', async () => {
            // Same id-equality guard on the failure path: a stale error must not overwrite the error
            // state of a load now targeting a different basketId. The error field isn't surfaced via
            // a public hook, so we detect "setBasket was not called" by counting Consumer renders
            // attributable to the error effect — without the guard, setBasket would write a new
            // state object and force one extra render.
            mockFetcher.state = 'loading';

            type Props = { snapshot: BasketSnapshot; basket: ShopperBasketsV2.schemas['Basket'] };
            let currentProps: Props = { snapshot: mockSnapshot, basket: mockBasket };

            const renderCounter = { value: 0 };
            const loaderRef: { current: (() => void) | null } = { current: null };
            const Consumer = () => {
                renderCounter.value += 1;
                loaderRef.current = useBasketLoader();
                useBasket();
                return null;
            };

            const { rerender } = render(
                <BasketProvider snapshot={currentProps.snapshot} basket={currentProps.basket}>
                    <Consumer />
                </BasketProvider>
            );

            act(() => {
                loaderRef.current?.();
            });
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // basketId flips before the in-flight A request resolves with an error.
            currentProps = {
                snapshot: { ...mockSnapshot, basketId: 'basket-merged' },
                basket: mockBasket,
            };
            rerender(
                <BasketProvider snapshot={currentProps.snapshot} basket={currentProps.basket}>
                    <Consumer />
                </BasketProvider>
            );
            // Settle any renders triggered by the snapshot change before measuring the error effect.
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });
            const rendersBeforeError = renderCounter.value;

            // Stale error resolution. With the guard, setBasket is not called → no extra render.
            // Without the guard, setBasket writes new state → at least one extra render.
            mockFetcher.state = 'idle';
            mockFetcher.success = false;
            mockFetcher.errors = ['stale-error'];
            rerender(
                <BasketProvider snapshot={currentProps.snapshot} basket={currentProps.basket}>
                    <Consumer />
                </BasketProvider>
            );
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });
            // The rerender itself causes one render of Consumer; setBasket would cause an additional
            // one on top of that. Allow the rerender's render but no more.
            expect(renderCounter.value - rendersBeforeError).toBeLessThanOrEqual(1);
        });

        it('still hydrates context when onSuccess fires with the matching basketId', async () => {
            // Positive case for the guard: when the in-flight id matches the current basketId at
            // resolution, the payload is written normally. The explicit assertion documents that
            // the guard does not regress the happy path.
            mockFetcher.state = 'loading';

            const Consumer = () => {
                const basket = useBasket({ autoLoad: true });
                const hydrated = useBasketHydrated();
                return { basket, hydrated };
            };

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = mockBasket;
            rerender();

            await waitFor(() => {
                expect(result.current.basket).toBe(mockBasket);
            });
            expect(result.current.hydrated).toBe(true);
        });

        it('hydrates context when the basket fetcher auto-revalidates after a mutation', async () => {
            // Mini-cart quantity update flow: after the initial loadBasket() resolves, React Router
            // auto-revalidates the basket fetcher whenever a sibling action (e.g. cart-item-update)
            // submits. The auto-revalidation re-runs the fetcher's loader without going through
            // loadBasket(), so inFlightIdRef is null when the new payload arrives. The provider must
            // still write the fresh payload to context — otherwise the panel keeps showing the
            // pre-mutation quantities.
            mockFetcher.state = 'loading';

            const Consumer = () => {
                const basket = useBasket({ autoLoad: true });
                return { basket };
            };

            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // Initial explicit load resolves.
            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = mockBasket;
            rerender();
            await waitFor(() => {
                expect(result.current.basket).toBe(mockBasket);
            });

            // Auto-revalidation: the fetcher's data flips to a new basket payload (same basketId,
            // updated quantities) without loadBasket() being called. inFlightIdRef is null at this
            // point because the previous load already cleared it.
            const updatedBasket: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'product-1', quantity: 5 }],
            };
            mockFetcher.state = 'loading';
            rerender();
            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = updatedBasket;
            rerender();

            await waitFor(() => {
                expect(result.current.basket).toBe(updatedBasket);
            });
        });
    });

    describe('useBasketLoader', () => {
        it('triggers a single basket load when called repeatedly for the same id', () => {
            const Consumer = () => useBasketLoader();
            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            act(() => {
                result.current();
                result.current();
                result.current();
            });

            // Provider-owned dedup: inFlightIdRef holds the id while the request is pending.
            expect(mockFetcher.load).toHaveBeenCalledTimes(1);
        });

        it('allows a retry after the previous load failed', async () => {
            // Regression guard: setting the dedup ref before dispatch (instead of clearing it on
            // resolve) would permanently mute the loader after the first failure and force a full
            // page refresh to recover. The retry path must work.
            mockFetcher.state = 'loading';

            const Consumer = () => useBasketLoader();
            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            act(() => {
                result.current();
            });
            expect(mockFetcher.load).toHaveBeenCalledTimes(1);

            // First load completes with an error.
            mockFetcher.state = 'idle';
            mockFetcher.success = false;
            mockFetcher.errors = ['network-error'];
            rerender();
            await waitFor(() => {
                // The error effect ran; inFlightIdRef cleared.
            });

            // Reset state for the retry attempt and re-trigger.
            mockFetcher.state = 'idle';
            mockFetcher.errors = undefined;
            act(() => {
                result.current();
            });
            expect(mockFetcher.load).toHaveBeenCalledTimes(2);
        });

        it('does not re-dispatch after a successful load for the same basket id', async () => {
            // Regression guard: hovering the cart badge repeatedly, or re-focusing it on cart
            // sheet close, must not refire getBasket once the basket is already loaded.
            mockFetcher.state = 'loading';

            const Consumer = () => useBasketLoader();
            const { result, rerender } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            act(() => {
                result.current();
            });
            expect(mockFetcher.load).toHaveBeenCalledTimes(1);

            // Resolve the load successfully.
            mockFetcher.state = 'idle';
            mockFetcher.success = true;
            mockFetcher.data = mockBasket;
            rerender();
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // Subsequent calls for the same id are no-ops.
            act(() => {
                result.current();
                result.current();
            });
            expect(mockFetcher.load).toHaveBeenCalledTimes(1);
        });

        it('is a no-op when no snapshot is available', () => {
            const Consumer = () => useBasketLoader();
            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({}),
            });

            act(() => {
                result.current();
            });

            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('keeps callback identity stable across context state changes', () => {
            // Regression guard for the cart-page bug: an unstable loadBasket reference propagates
            // through BasketUpdaterContext and breaks consumers that put useBasketUpdater's
            // callback in a useEffect dep array (cart-content, mini-cart, checkout). The mutation
            // path is: action resolves → updater(basket) → setBasket → re-render. The callback
            // identity must survive that render.
            const Consumer = () => ({
                load: useBasketLoader(),
                update: useBasketUpdater(),
            });
            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            const firstLoad = result.current.load;
            const firstUpdate = result.current.update;

            // Trigger a context state change identical to a mutation flow.
            act(() => {
                result.current.update({ basketId: 'basket-123', productItems: [{ productId: 'p1', quantity: 1 }] });
            });

            expect(result.current.load).toBe(firstLoad);
            expect(result.current.update).toBe(firstUpdate);
        });

        it('does not duplicate the load when prefetch is followed by a useBasket mount', async () => {
            // Models the real prefetch-then-open flow: the header calls useBasketLoader
            // (prefetch), then the cart sheet lazy-mounts useBasket which auto-loads. Both
            // consumers share one provider; provider-owned in-flight tracking means the second
            // call is a no-op while the first is in flight.
            mockFetcher.state = 'loading';

            const prefetchRef: { current: (() => void) | null } = { current: null };

            const PrefetchConsumer = () => {
                prefetchRef.current = useBasketLoader();
                return null;
            };
            const BasketConsumer = () => {
                useBasket({ autoLoad: true });
                return null;
            };

            const { rerender } = render(
                <BasketProvider snapshot={mockSnapshot}>
                    <PrefetchConsumer />
                </BasketProvider>
            );

            // Prefetch first — the in-flight ref now holds the basket id.
            act(() => {
                prefetchRef.current?.();
            });
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });

            // Now mount useBasket alongside — its auto-load effect must observe the in-flight ref
            // and skip dispatching.
            rerender(
                <BasketProvider snapshot={mockSnapshot}>
                    <PrefetchConsumer />
                    <BasketConsumer />
                </BasketProvider>
            );
            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe('useBasketSnapshot', () => {
        it('returns the snapshot passed via props', () => {
            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toEqual(mockSnapshot);
        });

        it('returns undefined when no snapshot or basket is provided', () => {
            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({}),
            });

            expect(result.current).toBeUndefined();
        });

        it('prefers the cookie snapshot over the props snapshot', () => {
            const cookieSnapshot: BasketSnapshot = {
                basketId: 'basket-from-cookie',
                totalItemCount: 5,
                uniqueProductCount: 2,
                lastModified: '',
            };
            writeBasketCookie(btoa(JSON.stringify(cookieSnapshot)));

            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toEqual(cookieSnapshot);
        });

        it('keeps the props snapshot object when the cookie holds the same data', () => {
            writeBasketCookie(btoa(JSON.stringify(mockSnapshot)));

            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toBe(mockSnapshot);
        });

        it.each([
            { label: 'object', customValue: { count: 1 } },
            { label: 'array', customValue: [1, 2] },
            { label: 'undefined', customValue: undefined },
        ])('uses the cookie copy for a $label custom field after its JSON round trip', ({ customValue }) => {
            const snapshot: BasketSnapshot = { ...mockSnapshot, customValue };
            const cookieCopy = JSON.parse(JSON.stringify(snapshot));
            writeBasketCookie(btoa(JSON.stringify(snapshot)));

            const { result, rerender } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot }),
            });

            // Shallow equality does not normalize JSON serialization or compare nested values structurally.
            expect(result.current).not.toBe(snapshot);
            expect(result.current).toEqual(cookieCopy);
            expect(Object.hasOwn(result.current ?? {}, 'customValue')).toBe(customValue !== undefined);
            const first = result.current;
            rerender();
            expect(result.current).toBe(first);
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('prefers the cookie snapshot when only one field differs', () => {
            const cookieSnapshot: BasketSnapshot = { ...mockSnapshot, totalItemCount: mockSnapshot.totalItemCount + 1 };
            writeBasketCookie(btoa(JSON.stringify(cookieSnapshot)));

            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).not.toBe(mockSnapshot);
            expect(result.current).toEqual(cookieSnapshot);
        });

        it('falls back to the props snapshot when cookie JSON cannot be parsed', () => {
            writeBasketCookie(encodeURIComponent('not-a-valid-json-string'));

            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toEqual(mockSnapshot);
        });

        it('falls back to the props snapshot when cookie JSON lacks basketId', () => {
            writeBasketCookie(btoa(JSON.stringify({ totalItemCount: 1, uniqueProductCount: 1 })));

            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toEqual(mockSnapshot);
        });

        it('exposes null when snapshot={null} is passed explicitly (cache-safe SSR mode)', () => {
            // Distinct from `snapshot` being omitted: `null` is the documented entry point for shared-HTML
            // caching — the context must preserve the null so SSR emits no per-visitor snapshot, while still
            // allowing the cookie to augment it post-hydration.
            const { result } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: null }),
            });

            expect(result.current).toBeNull();
        });

        it('picks up a changed cookie value between reads (per-provider cache invalidation)', () => {
            writeBasketCookie(
                btoa(
                    JSON.stringify({
                        basketId: 'cookie-id-1',
                        totalItemCount: 1,
                        uniqueProductCount: 1,
                        lastModified: '',
                    })
                )
            );

            const { result, rerender } = renderHook(() => useBasketSnapshot(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current?.basketId).toBe('cookie-id-1');

            // Key-on-header guard in getClientBasketCookieSnapshot must re-parse when document.cookie
            // changes; a sticky ref-backed snapshot would keep surfacing the old id here.
            writeBasketCookie(
                btoa(
                    JSON.stringify({
                        basketId: 'cookie-id-2',
                        totalItemCount: 4,
                        uniqueProductCount: 2,
                        lastModified: '',
                    })
                )
            );
            rerender();

            expect(result.current?.basketId).toBe('cookie-id-2');
        });
    });

    describe('useBasketHydrated', () => {
        it('is false when only a snapshot is provided', () => {
            const { result } = renderHook(() => useBasketHydrated(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            expect(result.current).toBe(false);
        });

        it('is true when a basket is provided', () => {
            const { result } = renderHook(() => useBasketHydrated(), {
                wrapper: wrapperWithProps({ basket: mockBasket }),
            });

            expect(result.current).toBe(true);
        });

        it('is false when neither basket nor snapshot is provided', () => {
            const { result } = renderHook(() => useBasketHydrated(), {
                wrapper: wrapperWithProps({}),
            });

            expect(result.current).toBe(false);
        });
    });

    describe('useBasketUpdater', () => {
        it('returns a reference-stable callback through a basket mutation', () => {
            // Cart, mini-cart, and checkout consumers put the updater callback into a useEffect
            // dep array. A mutation flow is: action resolves → updater(basket) → setBasket →
            // re-render. The callback identity must survive the resulting context state change,
            // otherwise the consumer's effect re-fires and either loops or breaks visible updates.
            const Consumer = () => useBasketUpdater();
            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ snapshot: mockSnapshot }),
            });

            const first = result.current;
            act(() => {
                result.current({ basketId: 'basket-123', productItems: [{ productId: 'p1', quantity: 1 }] });
            });
            expect(result.current).toBe(first);
        });

        it('sets the basket and derives a snapshot from it', () => {
            const basket: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-abc',
                productItems: [
                    { quantity: 2, productId: 'p1' },
                    { quantity: 3, productId: 'p2' },
                ],
            };

            const Consumer = () => ({
                snapshot: useBasketSnapshot(),
                current: useBasket(),
                hydrated: useBasketHydrated(),
                update: useBasketUpdater(),
            });

            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basket);
            });

            expect(result.current.current).toEqual(basket);
            expect(result.current.hydrated).toBe(true);
            expect(result.current.snapshot).toEqual({
                basketId: 'basket-abc',
                totalItemCount: 5,
                uniqueProductCount: 2,
                lastModified: '',
            });
        });

        it('derives a zero-count snapshot for a basket without id or productItems', () => {
            const Consumer = () => ({
                snapshot: useBasketSnapshot(),
                update: useBasketUpdater(),
            });

            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update({} as ShopperBasketsV2.schemas['Basket']);
            });

            expect(result.current.snapshot).toEqual({
                basketId: '',
                totalItemCount: 0,
                uniqueProductCount: 0,
                lastModified: '',
            });
        });

        it('treats product items without an explicit quantity as one', () => {
            const basket: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-xyz',
                productItems: [{ productId: 'p1' }],
            };

            const Consumer = () => ({
                snapshot: useBasketSnapshot(),
                update: useBasketUpdater(),
            });

            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basket);
            });

            expect(result.current.snapshot).toEqual({
                basketId: 'basket-xyz',
                totalItemCount: 1,
                uniqueProductCount: 1,
                lastModified: '',
            });
        });

        it('clears the snapshot when called with undefined', () => {
            const Consumer = () => ({
                snapshot: useBasketSnapshot(),
                hydrated: useBasketHydrated(),
                update: useBasketUpdater(),
            });

            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ basket: mockBasket, snapshot: mockSnapshot }),
            });

            act(() => {
                result.current.update(undefined);
            });

            expect(result.current.snapshot).toBeUndefined();
            expect(result.current.hydrated).toBe(true);
        });

        it('returns a noop updater without a provider', () => {
            const { result } = renderHook(() => useBasketUpdater());

            // The setter must be defined and safe to call; the `updater?.setBasket` shortchain is the
            // load-bearing piece protecting lazy consumers that sit outside the provider tree.
            expect(typeof result.current).toBe('function');
            expect(() => result.current(mockBasket)).not.toThrow();
        });

        it('dedups consecutive writes of a basket with the same lastModified', () => {
            // After a basket-mutating action, the action caller pushes the response basket via
            // useBasketUpdater AND auto-revalidation's publisher effect later pushes the same
            // payload. Without dedup, that's two context updates and a render fan-out across all
            // useBasket consumers per mutation. SCAPI's lastModified is server-bumped on every
            // mutation so equal timestamps mean equal content.
            const basketA: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };
            const basketADup: ShopperBasketsV2.schemas['Basket'] = {
                ...basketA,
                productItems: [{ productId: 'p1', quantity: 1 }],
            };

            let renderCount = 0;
            const Consumer = () => {
                renderCount += 1;
                useBasket();
                return useBasketUpdater();
            };
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current(basketA);
            });
            const rendersAfterFirstWrite = renderCount;

            act(() => {
                result.current(basketADup);
            });

            // Same lastModified → setBasket is a no-op → no extra render.
            expect(renderCount).toBe(rendersAfterFirstWrite);
        });

        it('does write when lastModified changes', () => {
            const basketA: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };
            const basketB: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:01.000Z',
                productItems: [{ productId: 'p1', quantity: 2 }],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basketA);
            });
            expect(result.current.basket).toBe(basketA);

            act(() => {
                result.current.update(basketB);
            });
            expect(result.current.basket).toBe(basketB);
        });

        it('does not dedup when called with undefined (clear-and-rehydrate path)', () => {
            // Cart-sheet's success-without-basket-payload flow calls update(undefined) to keep
            // hydrated=true while clearing current. The dedup guard must not break that path.
            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ basket: mockBasket }),
            });

            act(() => {
                result.current.update(undefined);
            });
            expect(result.current.basket).toBeUndefined();
        });

        it('writes through when the incoming basket has no lastModified', () => {
            // Defense against a hypothetical SCAPI extension or custom hook that returns a basket
            // without lastModified. Equality on an undefined field would erroneously match the
            // existing state and silently drop the write. The guard's `basket?.lastModified &&` short
            // forces the write to proceed, so the next basket reaches consumers.
            const basketWithModified: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };
            const basketWithoutModified: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'p1', quantity: 5 }],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basketWithModified);
            });
            expect(result.current.basket).toBe(basketWithModified);

            act(() => {
                result.current.update(basketWithoutModified);
            });
            expect(result.current.basket).toBe(basketWithoutModified);
        });

        it('writes through two consecutive updates that both lack lastModified', () => {
            // Negative test for a future "optimization" that switches dedup to basketId equality:
            // two distinct baskets without lastModified must produce two writes, otherwise the
            // second update would be silently dropped and consumers would observe stale content.
            const basketA: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };
            const basketB: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'p1', quantity: 2 }],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basketA);
            });
            expect(result.current.basket).toBe(basketA);

            act(() => {
                result.current.update(basketB);
            });
            expect(result.current.basket).toBe(basketB);
        });

        it('writes through when the previous basket has no lastModified but the new one does', () => {
            // Mixed-precision path: a basket initially loaded from a source without lastModified
            // (e.g. SSR snapshot, cached cookie payload) must not block the first SCAPI-fetched
            // basket — the dedup must require *both* sides to carry lastModified before matching.
            const basketWithoutModified: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };
            const basketWithModified: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 1 }],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(basketWithoutModified);
            });
            expect(result.current.basket).toBe(basketWithoutModified);

            act(() => {
                result.current.update(basketWithModified);
            });
            expect(result.current.basket).toBe(basketWithModified);
        });

        it('upgrades a same-revision write that adds approachingDiscounts (expanded read wins the tie)', () => {
            // A mini-cart quantity change publishes the SAME revision twice: the mutation response
            // (updateItemInBasket cannot send expand → no approachingDiscounts) and the expanded read
            // (getBasket with expand=approaching_discounts → approachingDiscounts present). Both carry
            // the same lastModified. If the down-shaped response lands first, the plain <= dedup would
            // drop the expanded read and the approaching-discounts banner could not render until a full
            // reload. The tie-break must let the expanded shape through.
            const mutationResponse: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
            };
            const expandedRead: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
                approachingDiscounts: [
                    { type: 'order', conditionThreshold: 100, merchandiseTotal: 60 },
                ] as ShopperBasketsV2.schemas['Basket']['approachingDiscounts'],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(mutationResponse);
            });
            expect(result.current.basket).toBe(mutationResponse);
            expect(result.current.basket?.approachingDiscounts).toBeUndefined();

            act(() => {
                result.current.update(expandedRead);
            });
            // Same revision, but the incoming basket adds approachingDiscounts → shape upgrade wins.
            expect(result.current.basket).toBe(expandedRead);
            expect(result.current.basket?.approachingDiscounts).toHaveLength(1);
        });

        it('does not let a same-revision write DROP approachingDiscounts (expanded shape is not down-shaped)', () => {
            // Reverse ordering: the expanded read lands first, then the down-shaped mutation response
            // arrives with the same lastModified. The dedup must skip it so the banner data survives —
            // the tie-break only upgrades TO a richer shape, never away from it.
            const expandedRead: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
                approachingDiscounts: [
                    { type: 'order', conditionThreshold: 100, merchandiseTotal: 60 },
                ] as ShopperBasketsV2.schemas['Basket']['approachingDiscounts'],
            };
            const mutationResponse: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(expandedRead);
            });
            expect(result.current.basket).toBe(expandedRead);

            act(() => {
                result.current.update(mutationResponse);
            });
            // Same revision, incoming lacks approachingDiscounts → deduped away, expanded shape retained.
            expect(result.current.basket).toBe(expandedRead);
            expect(result.current.basket?.approachingDiscounts).toHaveLength(1);
        });

        it('still dedups a same-revision write when both baskets already carry approachingDiscounts (upgrade is scoped to undefined→defined)', () => {
            // The tie-break must fire ONLY on the undefined→defined transition. When prev already has
            // approachingDiscounts, a same-revision incoming basket (even one that also has them) is a
            // plain duplicate and must be deduped — otherwise every harmless revalidation would re-write
            // context and fan out renders across all useBasket consumers.
            const expandedA: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
                approachingDiscounts: [
                    { type: 'order', conditionThreshold: 100, merchandiseTotal: 60 },
                ] as ShopperBasketsV2.schemas['Basket']['approachingDiscounts'],
            };
            const expandedADup: ShopperBasketsV2.schemas['Basket'] = {
                ...expandedA,
                approachingDiscounts: [
                    { type: 'order', conditionThreshold: 100, merchandiseTotal: 60 },
                ] as ShopperBasketsV2.schemas['Basket']['approachingDiscounts'],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(expandedA);
            });
            expect(result.current.basket).toBe(expandedA);

            act(() => {
                result.current.update(expandedADup);
            });
            // Both sides carry approachingDiscounts, same revision → not an upgrade → deduped away.
            expect(result.current.basket).toBe(expandedA);
        });

        it('does not treat a strictly older approachingDiscounts write as an upgrade (stale-clobber protection holds)', () => {
            // The tie-break keys on lastModified EQUALITY. A strictly older revision that happens to
            // carry approachingDiscounts must still be dropped — it is stale, not a shape upgrade.
            const newer: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:01.000Z',
                productItems: [{ productId: 'p1', quantity: 4 }],
            };
            const olderWithDiscounts: ShopperBasketsV2.schemas['Basket'] = {
                basketId: 'basket-123',
                lastModified: '2026-05-17T12:00:00.000Z',
                productItems: [{ productId: 'p1', quantity: 3 }],
                approachingDiscounts: [
                    { type: 'order', conditionThreshold: 100, merchandiseTotal: 60 },
                ] as ShopperBasketsV2.schemas['Basket']['approachingDiscounts'],
            };

            const Consumer = () => ({ basket: useBasket(), update: useBasketUpdater() });
            const { result } = renderHook(() => Consumer(), { wrapper: wrapperWithProps({}) });

            act(() => {
                result.current.update(newer);
            });
            expect(result.current.basket).toBe(newer);

            act(() => {
                result.current.update(olderWithDiscounts);
            });
            // Older revision → skipped despite carrying approachingDiscounts.
            expect(result.current.basket).toBe(newer);
        });
    });

    describe('useBasketReset', () => {
        it('clears current basket, snapshot, and hydration flag', () => {
            const Consumer = () => ({
                current: useBasket(),
                snapshot: useBasketSnapshot(),
                hydrated: useBasketHydrated(),
                reset: useBasketReset(),
            });

            const { result } = renderHook(() => Consumer(), {
                wrapper: wrapperWithProps({ basket: mockBasket, snapshot: mockSnapshot }),
            });

            expect(result.current.current).toBe(mockBasket);

            act(() => {
                result.current.reset();
            });

            expect(result.current.current).toBeUndefined();
            expect(result.current.snapshot).toBeUndefined();
            expect(result.current.hydrated).toBe(false);
        });

        it('returns a noop reset without a provider', () => {
            const { result } = renderHook(() => useBasketReset());

            expect(typeof result.current).toBe('function');
            expect(() => result.current()).not.toThrow();
        });
    });

    describe('SSR', () => {
        const foreignCookieSnapshot: BasketSnapshot = {
            basketId: 'cookie-id-from-another-shopper',
            totalItemCount: 7,
            uniqueProductCount: 3,
            lastModified: '',
        };

        const SnapshotProbe = () => {
            const snapshot = useBasketSnapshot();
            return (
                <span
                    data-id={snapshot?.basketId ?? 'null'}
                    data-total={snapshot?.totalItemCount ?? 'null'}
                    data-unique={snapshot?.uniqueProductCount ?? 'null'}
                />
            );
        };

        it('renders with a null cookie snapshot on the server', () => {
            writeBasketCookie(btoa(JSON.stringify({ ...mockSnapshot, basketId: 'cookie-id' })));

            const html = renderToString(
                <BasketProvider snapshot={mockSnapshot}>
                    <SnapshotProbe />
                </BasketProvider>
            );

            // SSR must use the server snapshot (null) and fall back to the props snapshot.
            expect(html).toContain(`data-id="${mockSnapshot.basketId}"`);
            expect(html).not.toContain('cookie-id');
        });

        it('emits no visitor cookie data into SSR HTML when snapshot={null}', () => {
            // Cache-safe SSR contract: when the caller explicitly opts out by passing `snapshot={null}`,
            // the SSR HTML must remain shopper-agnostic even if a foreign cookie is present in the
            // environment. getServerBasketCookieSnapshot returns null on the server, and the props
            // snapshot is null, so the effective snapshot is null and no per-visitor data is serialized.
            writeBasketCookie(btoa(JSON.stringify(foreignCookieSnapshot)));

            const html = renderToString(
                <BasketProvider snapshot={null}>
                    <SnapshotProbe />
                </BasketProvider>
            );

            expect(html).toContain('data-id="null"');
            expect(html).toContain('data-total="null"');
            expect(html).toContain('data-unique="null"');
            expect(html).not.toContain(foreignCookieSnapshot.basketId);
        });

        it('emits no visitor cookie data into SSR HTML when snapshot is omitted', () => {
            // Same guarantee as the explicit `null` path: an omitted snapshot prop produces no
            // initial state and the cookie must not bleed through on the server. This protects
            // callers that simply forget to pass the prop on cacheable routes.
            writeBasketCookie(btoa(JSON.stringify(foreignCookieSnapshot)));

            const html = renderToString(
                <BasketProvider>
                    <SnapshotProbe />
                </BasketProvider>
            );

            expect(html).toContain('data-id="null"');
            expect(html).toContain('data-total="null"');
            expect(html).toContain('data-unique="null"');
            expect(html).not.toContain(foreignCookieSnapshot.basketId);
        });
    });

    describe('prop updates', () => {
        it('updates context state when basket/snapshot props change', async () => {
            type Props = { basket?: ShopperBasketsV2.schemas['Basket']; snapshot?: BasketSnapshot | null };

            let currentProps: Props = { basket: undefined, snapshot: mockSnapshot };

            const { result, rerender } = renderHook(
                () => ({
                    current: useBasket(),
                    snapshot: useBasketSnapshot(),
                    hydrated: useBasketHydrated(),
                }),
                {
                    wrapper: ({ children }) => (
                        <BasketProvider basket={currentProps.basket} snapshot={currentProps.snapshot}>
                            {children}
                        </BasketProvider>
                    ),
                }
            );

            expect(result.current.hydrated).toBe(false);
            expect(result.current.snapshot).toEqual(mockSnapshot);

            currentProps = { basket: mockBasket, snapshot: mockSnapshot };
            rerender();

            await waitFor(() => {
                expect(result.current.current).toBe(mockBasket);
            });
            expect(result.current.hydrated).toBe(true);
        });
    });

    describe('stable context value', () => {
        it('commits a consumer only once when hydration confirms the snapshot', () => {
            writeBasketCookie(btoa(JSON.stringify(mockSnapshot)));
            const committed: Array<BasketSnapshot | null | undefined> = [];
            const Probe = () => {
                const snapshot = useBasketSnapshot();
                useLayoutEffect(() => {
                    committed.push(snapshot);
                });
                return <span>{snapshot?.totalItemCount}</span>;
            };
            const tree = (
                <BasketProvider snapshot={mockSnapshot}>
                    <Probe />
                </BasketProvider>
            );
            const container = document.createElement('div');
            container.innerHTML = renderToString(tree);
            document.body.appendChild(container);
            let root: ReturnType<typeof hydrateRoot> | undefined;
            try {
                act(() => {
                    root = hydrateRoot(container, tree);
                });
                expect(committed).toEqual([mockSnapshot]);
                expect(committed[0]).toBe(mockSnapshot);
                expect(mockFetcher.load).not.toHaveBeenCalled();
            } finally {
                act(() => root?.unmount());
                container.remove();
            }
        });

        it('does not commit consumers for equal props or a re-parsed equal cookie', () => {
            const committed: Array<BasketSnapshot | null | undefined> = [];
            const Probe = memo(function Probe() {
                const snapshot = useBasketSnapshot();
                useLayoutEffect(() => {
                    committed.push(snapshot);
                });
                return null;
            });
            const child = <Probe />;
            const tree = (snapshot: BasketSnapshot) => <BasketProvider snapshot={snapshot}>{child}</BasketProvider>;
            const { rerender } = render(tree(mockSnapshot));
            expect(committed).toEqual([mockSnapshot]);

            rerender(tree({ ...mockSnapshot }));
            expect(committed).toEqual([mockSnapshot]);

            writeBasketCookie(btoa(JSON.stringify(mockSnapshot)));
            rerender(tree({ ...mockSnapshot }));
            expect(committed).toEqual([mockSnapshot]);

            writeBasketCookie(
                btoa(
                    JSON.stringify({
                        lastModified: '',
                        uniqueProductCount: 0,
                        totalItemCount: 0,
                        basketId: 'basket-123',
                    })
                )
            );
            rerender(tree({ ...mockSnapshot }));
            expect(committed).toEqual([mockSnapshot]);
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it.each([
            { ...mockSnapshot, basketId: 'basket-next' },
            { ...mockSnapshot, totalItemCount: 3 },
            { ...mockSnapshot, uniqueProductCount: 2 },
            { ...mockSnapshot, lastModified: '2026-01-01T00:05:00.000Z' },
            { ...mockSnapshot, customCount: 1 },
        ])('commits consumers for changed props and cookie fields: %j', (changed) => {
            const committed: Array<BasketSnapshot | null | undefined> = [];
            const Probe = memo(function Probe() {
                const snapshot = useBasketSnapshot();
                useLayoutEffect(() => {
                    committed.push(snapshot);
                });
                return null;
            });
            const child = <Probe />;
            const tree = (snapshot: BasketSnapshot | null) => (
                <BasketProvider snapshot={snapshot}>{child}</BasketProvider>
            );
            const { rerender } = render(tree(mockSnapshot));
            const initialCommits = committed.length;
            rerender(tree(changed));
            expect(committed.length).toBeGreaterThan(initialCommits);
            expect(committed.at(-1)).toBe(changed);

            const propsCommits = committed.length;
            writeBasketCookie(btoa(JSON.stringify(mockSnapshot)));
            rerender(tree(changed));
            expect(committed.length).toBeGreaterThan(propsCommits);
            expect(committed.at(-1)).toEqual(mockSnapshot);

            clearBasketCookie();
            rerender(tree(null));
            expect(committed.at(-1)).toBeNull();
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('propagates full basket changes when the snapshot stays equal', () => {
            const committed: Array<ShopperBasketsV2.schemas['Basket'] | undefined> = [];
            const Probe = memo(function Probe() {
                const basket = useBasket();
                useLayoutEffect(() => {
                    committed.push(basket);
                });
                return null;
            });
            const child = <Probe />;
            const tree = (basket: ShopperBasketsV2.schemas['Basket']) => (
                <BasketProvider basket={basket} snapshot={mockSnapshot}>
                    {child}
                </BasketProvider>
            );
            const { rerender } = render(tree(mockBasket));
            const initialCommits = committed.length;
            const changed = { ...mockBasket, orderTotal: 25 };
            rerender(tree(changed));
            expect(committed.length).toBeGreaterThan(initialCommits);
            expect(committed.at(-1)).toBe(changed);
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('keeps the snapshot object when props arrive with the same data in a new object', async () => {
            let currentSnapshot: BasketSnapshot = { ...mockSnapshot };
            const { result, rerender } = renderHook(() => useBasketSnapshot(), {
                wrapper: ({ children }) => <BasketProvider snapshot={currentSnapshot}>{children}</BasketProvider>,
            });
            const first = result.current;
            expect(first).toEqual(mockSnapshot);

            currentSnapshot = { ...mockSnapshot };
            rerender();
            await act(() => Promise.resolve());

            expect(result.current).toBe(first);
        });

        it('takes a props snapshot whose data changed', async () => {
            let currentSnapshot: BasketSnapshot = { ...mockSnapshot };
            const { result, rerender } = renderHook(() => useBasketSnapshot(), {
                wrapper: ({ children }) => <BasketProvider snapshot={currentSnapshot}>{children}</BasketProvider>,
            });

            currentSnapshot = { ...mockSnapshot, totalItemCount: 3 };
            rerender();

            await waitFor(() => expect(result.current?.totalItemCount).toBe(3));
        });
    });

    describe('BasketCookieReconciler', () => {
        const T0 = '2026-01-01T00:00:00.000Z';
        const T1 = '2026-01-01T00:05:00.000Z';

        const rev = (basketId: string, lastModified: string): ShopperBasketsV2.schemas['Basket'] => ({
            basketId,
            lastModified,
            productItems: [{ productId: 'p1', quantity: 2 }],
        });

        const cookieFor = (basketId: string, lastModified: string) =>
            btoa(JSON.stringify({ basketId, totalItemCount: 3, uniqueProductCount: 1, lastModified }));

        // Mounts the reconciler next to a context reader, both inside one BasketProvider seeded with a known basket.
        const reconcilerWrapper = (props: {
            basket?: ShopperBasketsV2.schemas['Basket'];
            snapshot?: BasketSnapshot | null;
        }) => {
            const Wrapper = ({ children }: PropsWithChildren) => (
                <BasketProvider {...props}>
                    <BasketCookieReconciler />
                    {children}
                </BasketProvider>
            );
            Wrapper.displayName = 'BasketCookieReconcilerTestWrapper';
            return Wrapper;
        };

        it('forces a reconciling reload when the cookie is a strictly newer revision of the same basket', async () => {
            writeBasketCookie(cookieFor('basket-123', T1));

            renderHook(() => useBasket(), {
                wrapper: reconcilerWrapper({
                    basket: rev('basket-123', T0),
                    snapshot: { ...mockSnapshot, lastModified: T0 },
                }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });
        });

        it('does not reload when the cookie matches the current revision', async () => {
            writeBasketCookie(cookieFor('basket-123', T0));

            renderHook(() => useBasket(), {
                wrapper: reconcilerWrapper({
                    basket: rev('basket-123', T0),
                    snapshot: { ...mockSnapshot, lastModified: T0 },
                }),
            });

            await waitFor(() => {
                expect(vi.mocked(useScapiFetcher)).toHaveBeenCalled();
            });
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('does not reload when the cookie is for a different basket', async () => {
            writeBasketCookie(cookieFor('other-basket', T1));

            renderHook(() => useBasket(), {
                wrapper: reconcilerWrapper({
                    basket: rev('basket-123', T0),
                    snapshot: { ...mockSnapshot, lastModified: T0 },
                }),
            });

            await waitFor(() => {
                expect(vi.mocked(useScapiFetcher)).toHaveBeenCalled();
            });
            expect(mockFetcher.load).not.toHaveBeenCalled();
        });

        it('re-checks the cookie on fetcher activity and reconciles when it advances after mount', async () => {
            // In sync at mount: a close-flush has not happened yet.
            writeBasketCookie(cookieFor('basket-123', T0));

            const { rerender } = renderHook(() => useBasket(), {
                wrapper: reconcilerWrapper({
                    basket: rev('basket-123', T0),
                    snapshot: { ...mockSnapshot, lastModified: T0 },
                }),
            });

            await waitFor(() => {
                expect(vi.mocked(useScapiFetcher)).toHaveBeenCalled();
            });
            expect(mockFetcher.load).not.toHaveBeenCalled();

            // A mini-cart close-flush PATCH advances the cookie without republishing to context; its fetcher going
            // in-flight is the heartbeat that makes the reconciler re-read the now-newer cookie.
            act(() => {
                writeBasketCookie(cookieFor('basket-123', T1));
                routerFetchersMock.current = [{ state: 'submitting', data: undefined }];
            });
            rerender();

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });
        });

        it('publishes the reconciled revision into context once the forced reload resolves', async () => {
            const reloaded = rev('basket-123', T1);
            writeBasketCookie(cookieFor('basket-123', T1));

            const { result, rerender } = renderHook(() => useBasket(), {
                wrapper: reconcilerWrapper({
                    basket: rev('basket-123', T0),
                    snapshot: { ...mockSnapshot, lastModified: T0 },
                }),
            });

            await waitFor(() => {
                expect(mockFetcher.load).toHaveBeenCalled();
            });

            // Simulate the forced getBasket resolving with the newer revision.
            act(() => {
                mockFetcher.data = reloaded;
                mockFetcher.success = true;
                mockFetcher.state = 'idle';
            });
            rerender();

            await waitFor(() => {
                expect(result.current).toEqual(reloaded);
            });
        });
    });

    it('deduplicates hydration requested by multiple item selectors', async () => {
        function Item() {
            useBasketItemState('sku-a', undefined, true, useBasketLoader());
            return null;
        }
        render(
            <BasketProvider
                snapshot={{ basketId: 'selector-basket', totalItemCount: 1, uniqueProductCount: 1, lastModified: '' }}>
                <Item />
                <Item />
            </BasketProvider>
        );
        await waitFor(() => expect(mockFetcher.load).toHaveBeenCalledTimes(1));
    });
});

describe('external basket refresh publication', () => {
    it('replaces a stale cookie and preserves server-calculated snapshot metadata', () => {
        const initial = { basketId: 'b1', totalItemCount: 1, uniqueProductCount: 1, lastModified: '1' };
        document.cookie = `__sfdc_basket=${btoa(JSON.stringify(initial))}; Path=/`;
        const snapshot = { ...initial, totalItemCount: 2, lastModified: '2', customCount: 42 };
        const { result } = renderHook(
            () => ({ publish: useBasketRefreshPublisher(), snapshot: useBasketSnapshot(), basket: useBasket() }),
            { wrapper: ({ children }) => <BasketProvider snapshot={initial}>{children}</BasketProvider> }
        );
        act(() =>
            result.current.publish?.({
                success: true,
                basketId: 'b1',
                basket: { basketId: 'b1', lastModified: '2', productItems: [{ quantity: 2 }] },
                snapshot,
                cookie: `__sfdc_basket=${btoa(JSON.stringify(snapshot))}; Path=/`,
            })
        );
        expect(result.current.snapshot).toEqual(snapshot);
        expect(result.current.basket?.productItems?.[0]?.quantity).toBe(2);
        act(() =>
            result.current.publish?.({
                success: true,
                basketId: 'b1',
                basket: { basketId: 'b1', lastModified: '1' },
                snapshot: initial,
                cookie: `__sfdc_basket=${btoa(JSON.stringify(initial))}; Path=/`,
            })
        );
        expect(result.current.snapshot?.totalItemCount).toBe(2);
        document.cookie = '__sfdc_basket=; Max-Age=0; Path=/';
    });
    it('clears the full basket and cookie after confirmed absence', () => {
        const initial = { basketId: 'b1', totalItemCount: 1, uniqueProductCount: 1, lastModified: '1' };
        document.cookie = `__sfdc_basket=${btoa(JSON.stringify(initial))}; Path=/`;
        const { result } = renderHook(
            () => ({ publish: useBasketRefreshPublisher(), snapshot: useBasketSnapshot(), basket: useBasket() }),
            { wrapper: ({ children }) => <BasketProvider snapshot={initial}>{children}</BasketProvider> }
        );
        act(() =>
            result.current.publish?.({
                success: true,
                basketId: 'b1',
                basket: null,
                snapshot: null,
                cookie: '__sfdc_basket=; Max-Age=0; Path=/',
            })
        );
        expect(result.current.snapshot).toBeNull();
        expect(result.current.basket).toBeUndefined();
        expect(document.cookie).not.toContain('__sfdc_basket=');
    });
});
