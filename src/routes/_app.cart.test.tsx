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

import { Suspense, type ReactNode } from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { Await, createMemoryRouter, RouterProvider } from 'react-router';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { uiConfig } from '@/lib/config.ui';
import cartFulfillmentEnUS from '@/lib/cart/locales/en-US.json';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';

// CartContent is heavy and not what's under test — render its `recommendationsSlot`
// inline so the route-level Suspense + ProductRecommendationSkeleton fallback wiring
// is the only thing being exercised.
vi.mock('@/components/cart/cart-content', () => ({
    default: ({
        recommendationsSlot,
        wishlistProductIdsPromise,
    }: {
        recommendationsSlot?: ReactNode;
        wishlistProductIdsPromise?: Promise<string[]>;
    }) => (
        <div data-testid="cart-content-stub">
            {recommendationsSlot}
            {wishlistProductIdsPromise && (
                <Suspense fallback={null}>
                    <Await resolve={wishlistProductIdsPromise}>
                        {(ids: string[]) => <span data-testid="wishlist-seed">{ids.join(',')}</span>}
                    </Await>
                </Suspense>
            )}
        </div>
    ),
}));

// Render the recommendation skeleton with a stable test id so the test can locate it
// without relying on internal Tailwind classnames or the (heavy) ProductCarouselSkeleton tree.
vi.mock('@/components/product/skeletons', async () => {
    const actual = await vi.importActual<typeof import('@/components/product/skeletons')>(
        '@/components/product/skeletons'
    );
    return {
        ...actual,
        ProductRecommendationSkeleton: ({ title }: { title?: string }) => (
            <div data-testid="product-recommendation-skeleton">{title}</div>
        ),
    };
});

// ProductRecommendations stub that mirrors the real component's "show fallback while
// `data` is pending" contract: the test only needs the Suspense behaviour, not the
// resolved carousel rendering.
vi.mock('@/components/product-recommendations', async () => {
    const { Suspense: DeferredSuspense, use } = await import('react');
    const Resolved = ({ promise }: { promise: Promise<{ recs?: unknown[] }> }) => {
        const value = use(promise);
        return <div data-testid="product-recommendations-resolved">{(value?.recs?.length ?? 0).toString()}</div>;
    };
    return {
        default: ({ data, fallback }: { data?: Promise<{ recs?: unknown[] }>; fallback?: ReactNode }) => (
            <DeferredSuspense fallback={fallback ?? null}>{data ? <Resolved promise={data} /> : null}</DeferredSuspense>
        ),
    };
});

vi.mock('@/components/cart/cart-skeleton', () => ({
    default: ({
        productItemCount,
        recommendationsSlot,
    }: {
        productItemCount: number;
        recommendationsSlot?: ReactNode;
    }) => (
        <div data-testid="cart-skeleton" data-item-count={productItemCount}>
            {recommendationsSlot}
        </div>
    ),
}));

// Per-page UI flags. Default to the canonical value (recommendations on) so the
// existing recommendation tests below are unaffected; the gating test flips it per-case.
vi.mock('@/lib/config.ui', () => ({
    uiConfig: { pages: { cart: { showRecommendations: true } } },
}));

vi.mock('@/components/cart/cart-load-error', () => ({
    CartLoadError: () => <div data-testid="cart-load-error" />,
}));

vi.mock('@/components/seo-meta', () => ({
    SeoMeta: ({ noIndex, noFollow }: { noIndex?: boolean; noFollow?: boolean }) => (
        <div data-testid="seo-meta" data-no-index={String(!!noIndex)} data-no-follow={String(!!noFollow)} />
    ),
}));

// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/context/pickup-context', () => ({
    default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
// @sfdc-extension-block-end SFDC_EXT_BOPIS

const mockBasketData = {
    basket: { basketId: 'b1', productItems: [{ itemId: 'i1', productId: 'p1', quantity: 1 }] } as any,
    productsByItemId: { i1: { id: 'p1' } } as any,
    bonusProductsById: {},
    promotions: {},
    storesByStoreId: {},
};

const renderCartRoute = async (loaderData: {
    cartMayAlsoLikePromise: Promise<any>;
    cartRecentlyViewedPromise: Promise<any>;
    basketDataPromise?: Promise<typeof mockBasketData>;
    wishlistProductIdsPromise?: Promise<string[]>;
    basketSnapshot?: { uniqueProductCount: number } | null;
}) => {
    const Cart = (await import('./_app.cart')).default;
    const router = createMemoryRouter(
        [
            {
                path: '/cart',
                element: <Cart />,
                loader: () => ({
                    basketDataPromise: loaderData.basketDataPromise ?? Promise.resolve(mockBasketData),
                    wishlistProductIdsPromise: loaderData.wishlistProductIdsPromise ?? Promise.resolve([]),

                    cartMayAlsoLikePromise: loaderData.cartMayAlsoLikePromise,
                    cartRecentlyViewedPromise: loaderData.cartRecentlyViewedPromise,
                    ruleBasedBonusProductsPromise: Promise.resolve({}),
                    basketSnapshot: loaderData.basketSnapshot ?? null,
                    pageUrl: 'http://localhost/cart',
                }),
            },
        ],
        { initialEntries: ['/cart'] }
    );

    const view = render(
        <AllProvidersWrapper>
            <RouterProvider router={router} />
        </AllProvidersWrapper>
    );
    return { ...view, router };
};

describe('Cart route component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Reset to the canonical default — the gating test mutates this.
        uiConfig.pages.cart.showRecommendations = true;
    });

    test('keeps the cart mounted when deferred wishlist data resolves', async () => {
        let resolveWishlist!: (ids: string[]) => void;
        const wishlistProductIdsPromise = new Promise<string[]>((resolve) => {
            resolveWishlist = resolve;
        });
        await renderCartRoute({
            cartMayAlsoLikePromise: Promise.resolve(null),
            cartRecentlyViewedPromise: Promise.resolve(null),
            wishlistProductIdsPromise,
        });
        const cart = await screen.findByTestId('cart-content-stub');
        await act(async () => {
            resolveWishlist(['p1']);
            await wishlistProductIdsPromise;
        });
        expect(screen.getByTestId('cart-content-stub')).toBe(cart);
        expect(await screen.findByTestId('wishlist-seed')).toHaveTextContent('p1');
    });

    test('keeps the cart mounted while a revalidated basket is pending', async () => {
        const input = {
            cartMayAlsoLikePromise: Promise.resolve(null),
            cartRecentlyViewedPromise: Promise.resolve(null),
            basketDataPromise: Promise.resolve(mockBasketData),
        };
        const { router } = await renderCartRoute(input);
        const cart = await screen.findByTestId('cart-content-stub');
        let finish!: (basket: typeof mockBasketData) => void;
        input.basketDataPromise = new Promise((resolve) => {
            finish = resolve;
        });
        await act(async () => {
            await router.revalidate();
        });
        expect(screen.getByTestId('cart-content-stub')).toBe(cart);
        expect(cart).toBeVisible();
        await act(async () => {
            finish(mockBasketData);
            await input.basketDataPromise;
        });
        expect(screen.getByTestId('cart-content-stub')).toBe(cart);
    });

    test('focuses the empty heading when a populated basket becomes empty after revalidation', async () => {
        const input = {
            basketDataPromise: Promise.resolve(mockBasketData),
            cartMayAlsoLikePromise: Promise.resolve(null),
            cartRecentlyViewedPromise: Promise.resolve(null),
        };
        const { router } = await renderCartRoute(input);
        expect(await screen.findByTestId('cart-content-stub')).toBeInTheDocument();
        input.basketDataPromise = Promise.resolve({
            ...mockBasketData,
            basket: { basketId: 'b1', productItems: [] },
            productsByItemId: {},
        });
        await act(async () => {
            await router.revalidate();
        });
        const empty = await screen.findByTestId('sf-cart-empty');
        expect(empty.querySelector('h2')).toHaveFocus();
    });

    test('preserves focus outside the cart when revalidation empties it', async () => {
        const input = {
            basketDataPromise: Promise.resolve(mockBasketData),
            cartMayAlsoLikePromise: Promise.resolve(null),
            cartRecentlyViewedPromise: Promise.resolve(null),
        };
        const { router } = await renderCartRoute(input);
        expect(await screen.findByTestId('cart-content-stub')).toBeInTheDocument();
        const externalControl = document.createElement('button');
        document.body.append(externalControl);
        externalControl.focus();
        input.basketDataPromise = Promise.resolve({
            ...mockBasketData,
            basket: { basketId: 'b1', productItems: [] },
            productsByItemId: {},
        });
        await act(async () => {
            await router.revalidate();
        });
        expect(await screen.findByTestId('sf-cart-empty')).toBeInTheDocument();
        expect(externalControl).toHaveFocus();
        externalControl.remove();
    });

    test('renders an empty basket without its item controls', async () => {
        await renderCartRoute({
            basketDataPromise: Promise.resolve({
                ...mockBasketData,
                basket: { basketId: 'empty', productItems: [] },
                productsByItemId: {},
            }),
            cartMayAlsoLikePromise: Promise.resolve({}),
            cartRecentlyViewedPromise: Promise.resolve({}),
        });

        expect(await screen.findByTestId('sf-cart-empty')).toBeInTheDocument();
        expect(screen.queryByTestId('cart-content-stub')).not.toBeInTheDocument();
    });

    describe('SEO', () => {
        test('marks the cart noindex,nofollow', async () => {
            await renderCartRoute({
                cartMayAlsoLikePromise: Promise.resolve(null),
                cartRecentlyViewedPromise: Promise.resolve(null),
            });
            const seoMeta = await screen.findByTestId('seo-meta');
            expect(seoMeta).toHaveAttribute('data-no-index', 'true');
            expect(seoMeta).toHaveAttribute('data-no-follow', 'true');
        });

        test('replaces the inherited canonical and hreflang links', async () => {
            const { meta } = await import('./_app.cart');
            expect(meta({} as Parameters<typeof meta>[0])).toEqual([]);
        });
    });

    describe('Recommendations skeleton fallback', () => {
        test('renders a ProductRecommendationSkeleton fallback per recommender while promises are pending', async () => {
            // Pending promises keep both <ProductRecommendations data={…}> Suspense boundaries
            // showing their fallback. The cart's upper carousel can sit in the initial viewport
            // on small carts (single line item), so the fallback must reserve carousel-shaped
            // vertical space rather than falling through to `null` (which would cause CLS).
            const pending = new Promise<any>(() => {});

            await renderCartRoute({
                cartMayAlsoLikePromise: pending,
                cartRecentlyViewedPromise: pending,
            });

            await waitFor(() => {
                expect(screen.getByTestId('cart-content-stub')).toBeInTheDocument();
            });

            const skeletons = await screen.findAllByTestId('product-recommendation-skeleton');
            expect(skeletons).toHaveLength(1);

            // The skeleton receives the translated title for its recommender so the heading doesn't pop in when the
            // promise resolves.
            const titles = skeletons.map((el) => el.textContent);
            expect(titles).toHaveLength(1);
            expect(titles[0]).toBe(
                getTranslation().t('cart:recommendations.youMightAlsoLike', {
                    defaultValue: cartFulfillmentEnUS.recommendations.youMightAlsoLike,
                })
            );
        });

        test('renders the rec skeleton via the CartSkeleton fallback while basketDataPromise is pending', async () => {
            // Gate A: when the basket itself hasn't resolved yet, the resolved-branch <CartBody>
            // (and its rec Suspense boundaries) aren't in the tree. The route-level CartSkeleton
            // fallback must therefore render the rec skeletons itself, otherwise the cart's upper
            // carousel slot is empty during initial load and shifts in once the basket resolves.
            const pendingBasket = new Promise<typeof mockBasketData>(() => {});
            const pendingRecs = new Promise<any>(() => {});

            const Cart = (await import('./_app.cart')).default;
            const router = createMemoryRouter(
                [
                    {
                        path: '/cart',
                        element: <Cart />,
                        loader: () => ({
                            basketDataPromise: pendingBasket,
                            wishlistProductIdsPromise: Promise.resolve([]),

                            cartMayAlsoLikePromise: pendingRecs,
                            cartRecentlyViewedPromise: pendingRecs,
                            ruleBasedBonusProductsPromise: Promise.resolve({}),
                            basketSnapshot: { uniqueProductCount: 1 },
                            pageUrl: 'http://localhost/cart',
                        }),
                    },
                ],
                { initialEntries: ['/cart'] }
            );

            render(
                <AllProvidersWrapper>
                    <RouterProvider router={router} />
                </AllProvidersWrapper>
            );

            // Gate A is showing — CartSkeleton, not CartBody/cart-content-stub.
            await waitFor(() => {
                expect(screen.getByTestId('cart-skeleton')).toBeInTheDocument();
            });
            expect(screen.queryByTestId('cart-content-stub')).not.toBeInTheDocument();

            // The rec skeleton must already be in the DOM — passed through CartSkeleton's
            // recommendationsSlot — so the carousel area doesn't pop in once the basket resolves.
            const skeletons = await screen.findAllByTestId('product-recommendation-skeleton');
            expect(skeletons).toHaveLength(1);
            const titles = skeletons.map((el) => el.textContent);
            expect(titles).toHaveLength(1);
            expect(titles[0]).toBe(
                getTranslation().t('cart:recommendations.youMightAlsoLike', {
                    defaultValue: cartFulfillmentEnUS.recommendations.youMightAlsoLike,
                })
            );
        });

        test.each([
            { uniqueProductCount: 1, expectedRows: 1 },
            { uniqueProductCount: 3, expectedRows: 3 },
            { uniqueProductCount: 10, expectedRows: 3 },
        ])('caps the loading skeleton at the first-viewport row count ($uniqueProductCount items -> $expectedRows rows)', async ({
            uniqueProductCount,
            expectedRows,
        }) => {
            const Cart = (await import('./_app.cart')).default;
            const router = createMemoryRouter(
                [
                    {
                        path: '/cart',
                        element: <Cart />,
                        loader: () => ({
                            basketDataPromise: new Promise<typeof mockBasketData>(() => {}),
                            wishlistProductIdsPromise: Promise.resolve([]),
                            cartMayAlsoLikePromise: new Promise<any>(() => {}),
                            cartRecentlyViewedPromise: new Promise<any>(() => {}),
                            ruleBasedBonusProductsPromise: Promise.resolve({}),
                            basketSnapshot: { uniqueProductCount },
                            pageUrl: 'http://localhost/cart',
                        }),
                    },
                ],
                { initialEntries: ['/cart'] }
            );

            render(
                <AllProvidersWrapper>
                    <RouterProvider router={router} />
                </AllProvidersWrapper>
            );

            const skeleton = await screen.findByTestId('cart-skeleton');
            expect(skeleton).toHaveAttribute('data-item-count', String(expectedRows));
        });

        test('does not render ProductRecommendationSkeleton once recommendation promises resolve', async () => {
            await renderCartRoute({
                cartMayAlsoLikePromise: Promise.resolve({ recs: [] }),
                cartRecentlyViewedPromise: Promise.resolve({ recs: [] }),
            });

            await waitFor(() => {
                expect(screen.getByTestId('cart-content-stub')).toBeInTheDocument();
            });

            // Both Suspense boundaries flip from the skeleton fallback to the resolved subtree
            // (the stub renders one element per resolved promise).
            await waitFor(() => {
                expect(screen.getAllByTestId('product-recommendations-resolved')).toHaveLength(2);
            });
            expect(screen.queryByTestId('product-recommendation-skeleton')).not.toBeInTheDocument();
        });
    });

    describe('Basket loading fallback', () => {
        test('renders the real empty cart, not a skeleton, with an empty basket snapshot while the basket loads', async () => {
            await renderCartRoute({
                basketDataPromise: new Promise<typeof mockBasketData>(() => {}),
                basketSnapshot: { uniqueProductCount: 0 },
                cartMayAlsoLikePromise: new Promise<any>(() => {}),
                cartRecentlyViewedPromise: new Promise<any>(() => {}),
            });

            expect(await screen.findByTestId('sf-cart-empty')).toBeInTheDocument();
            expect(screen.queryByTestId('cart-skeleton')).not.toBeInTheDocument();
            expect(screen.queryByTestId('cart-content-stub')).not.toBeInTheDocument();
        });

        test('keeps the skeleton with no basket snapshot while the basket loads', async () => {
            // Without the cookie the shopper may still have a server basket (for example one recovered
            // after a quota error), so claiming "empty" before it loads would be wrong.
            await renderCartRoute({
                basketDataPromise: new Promise<typeof mockBasketData>(() => {}),
                basketSnapshot: null,
                cartMayAlsoLikePromise: new Promise<any>(() => {}),
                cartRecentlyViewedPromise: new Promise<any>(() => {}),
            });

            expect(await screen.findByTestId('cart-skeleton')).toBeInTheDocument();
            expect(screen.queryByTestId('sf-cart-empty')).not.toBeInTheDocument();
        });

        test('renders the skeleton when the basket snapshot has items while the basket loads', async () => {
            await renderCartRoute({
                basketDataPromise: new Promise<typeof mockBasketData>(() => {}),
                basketSnapshot: { uniqueProductCount: 2 },
                cartMayAlsoLikePromise: new Promise<any>(() => {}),
                cartRecentlyViewedPromise: new Promise<any>(() => {}),
            });

            expect(await screen.findByTestId('cart-skeleton')).toBeInTheDocument();
            expect(screen.queryByTestId('sf-cart-empty')).not.toBeInTheDocument();
        });
    });

    describe('Recommendations gating (uiConfig.pages.cart.showRecommendations)', () => {
        test('renders no recommendation region when the vertical disables recommendations', async () => {
            // Cosmetic sets showRecommendations: false via the vertical-resolved config.ui
            // override. The loader still returns (empty) rec promises so the shape stays stable,
            // but the route must render neither the live slot nor its reserved-space skeleton.
            uiConfig.pages.cart.showRecommendations = false;

            await renderCartRoute({
                cartMayAlsoLikePromise: Promise.resolve({ recs: [] }),
                cartRecentlyViewedPromise: Promise.resolve({ recs: [] }),
            });

            await waitFor(() => {
                expect(screen.getByTestId('cart-content-stub')).toBeInTheDocument();
            });

            // No skeleton, no resolved carousel — the recommendationsSlot is undefined.
            expect(screen.queryByTestId('product-recommendation-skeleton')).not.toBeInTheDocument();
            expect(screen.queryByTestId('product-recommendations-resolved')).not.toBeInTheDocument();
        });
    });

    describe('shouldRevalidate export', () => {
        // The policy itself is covered by src/lib/revalidation/routes/cart.test.ts. Here we only
        // assert the cart route wires up that exact function, so the behavior isn't re-tested at the route.
        test('re-exports the cart revalidation policy', async () => {
            const { shouldRevalidate } = await import('./_app.cart');
            const { shouldRevalidate: shouldRevalidateCart } = await import('@/lib/revalidation/routes/cart');
            expect(shouldRevalidate).toBe(shouldRevalidateCart);
        });
    });
});
