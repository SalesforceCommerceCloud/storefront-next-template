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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { loadStoreCartReview } from '@/extensions/store-locator/lib/store-cart-review/load.server';
import type { CartReviewResponse } from '@/extensions/store-locator/providers/cart-review-context';
import { CartReviewProvider } from '@/extensions/store-locator/providers/cart-review';
import { shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import { useCommerceResponseCurrent } from '@/extensions/store-locator/providers/commerce-response';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { type ReactElement, lazy, Suspense, useLayoutEffect, useState } from 'react';

// React Router
import { Await, useLoaderData } from 'react-router';
import type { Route } from './+types/_app.cart';

// Revalidation policy — see lib/revalidation/routes/cart.ts.
export { shouldRevalidate } from '@/lib/revalidation/routes/cart';
export { default as ErrorBoundary } from '@/components/cart/cart-mutation-error';

// Commerce SDK
import {
    type ShopperBasketsV2,
    type ShopperProducts,
    type ShopperPromotions,
    type ShopperSearch,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    type ShopperStores,
} from '@/scapi';

// Middlewares
import { getBasket, getBasketSnapshot } from '@/middlewares/basket.server';
import type { BasketSnapshot } from '@/lib/basket/cookie';

// Cart orchestrators
import { fetchProductsInBasket } from '@/lib/cart/basket-products.server';
import { fetchPromotionsForBasket } from '@/lib/cart/basket-promotions.server';
import { fetchWishlistProductIdsForCart } from '@/lib/cart/cart-wishlist.server';
import { fetchRuleBasedBonusProductsForBasket } from '@/lib/cart/rule-based-bonus.server';
import { fetchProductRecommendations } from '@/lib/product/recommendations.server';
import { EINSTEIN_RECOMMENDERS } from '@/lib/product/einstein-recommenders';
import { uiConfig } from '@/lib/config.ui';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { applyDefaultShippingMethod } from '@/lib/checkout/loaders.server';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import type { AppConfig } from '@/types/config';
import type { Recommendation } from '@/hooks/recommenders/use-recommenders';

// Components
import CartSkeleton from '@/components/cart/cart-skeleton';
import CartEmpty from '@/components/cart/cart-empty';
import { useBasketUpdater } from '@/providers/basket';
import { CartLoadError } from '@/components/cart/cart-load-error';
import { SeoMeta } from '@/components/seo-meta';
import DeferredProductRecommendations from '@/components/product-recommendations/deferred';
import { ProductRecommendationSkeleton } from '@/components/product/skeletons';
import { buildCanonicalUrl } from '@/utils/canonical-url';
import { useTranslation } from 'react-i18next';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { fetchStoresForBasket } from '@/extensions/bopis/lib/api/stores.server';
import PickupProvider from '@/extensions/bopis/context/pickup-context';
// @sfdc-extension-block-end SFDC_EXT_BOPIS

const CartContent = lazy(() => import('@/components/cart/cart-content'));

// Three skeleton rows already fill the first viewport on mobile and desktop; rows beyond that sit below the
// fold, so a larger cart would only add placeholder height that the resolved content then replaces.
const MAX_SKELETON_ITEM_ROWS = 3;

/**
 * Page-level UI config read from the route handle. `hasTopPadding` adds extra
 * vertical spacing on top of the header height so the cart's first row clears
 * the header with the same breathing room as the PDP. Only applies when your
 * CSS keys off `data-has-top-padding`; otherwise defaults to `pt-8`.
 */
export const handle = {
    ui: {
        main: {
            hasTopPadding: true,
        },
    },
};

/**
 * Replaces root's request-derived canonical and hreflang links: the cart is `noindex`, so it must not
 * also advertise itself as a canonical URL. `SeoMeta` below renders the title, description and robots tags.
 */
export const meta: Route.MetaFunction = () => [];

/**
 * Data structure returned by the cart loader.
 *
 * `basketDataPromise` is a single deferred promise: when any of basket, products, promotions,
 * or stores fails, the route's `<Await errorElement={<CartLoadError/>}>` renders an in-page
 * error UI. `wishlistProductIdsPromise` is split out so a wishlist failure can silently
 * degrade without blocking the rest of the cart.
 *
 * When BOPIS is stripped, `storesByStoreId` is always `{}`.
 */
type CartPageData = {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    contextRevision?: string;
    basketDataPromise: Promise<{
        basket: ShopperBasketsV2.schemas['Basket'];
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        storeCartReview?: Promise<CartReviewResponse | undefined>;
        productsByItemId: Record<string, ShopperProducts.schemas['Product']>;
        bonusProductsById: Record<string, ShopperProducts.schemas['Product']>;
        promotions: Record<string, ShopperPromotions.schemas['Promotion']>;
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        storesByStoreId: Record<string, ShopperStores.schemas['Store']>;
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
    }>;
    wishlistProductIdsPromise: Promise<string[]>;
    cartMayAlsoLikePromise: Promise<Recommendation>;
    cartRecentlyViewedPromise: Promise<Recommendation>;
    ruleBasedBonusProductsPromise: Promise<Record<string, ShopperSearch.schemas['ProductSearchHit'][]>>;
    basketSnapshot: BasketSnapshot | null;
    pageUrl: string;
};

/**
 * Server-side loader for the cart route.
 *
 * Returns deferred promises only — no `try/catch`, no logging. The API layer (`lib/api/**`,
 * `extensions/bopis/lib/api/`) wraps every `clients.*` call with logging + `NormalizedApiError`,
 * and `<Await errorElement>` boundaries on the render handle rejections.
 *
 * The basket+products+promotions+stores share `basketDataPromise` (one error UI for any
 * cart-blocking failure). Wishlist is split out so a wishlist failure degrades silently.
 */
export const loader = ({ context, request }: Route.LoaderArgs): CartPageData => {
    const requestUrl = new URL(request.url);
    const pageUrl = buildCanonicalUrl(requestUrl.origin, requestUrl.pathname, requestUrl.search);
    const currency = context.get(siteContext)?.currency;

    const basketDataPromise = (async () => {
        const basketResource = await getBasket(context, { ensureBasket: true });
        let basket = basketResource.current ?? ({} as ShopperBasketsV2.schemas['Basket']);

        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        // Store mode: ensure basket carries the slot gateway shipping method so coverage
        // resolution works in the cart slot picker (same logic as checkout handleBasketPrefill).
        {
            const deliverySlotsCfg = (getConfig(context) as AppConfig).deliverySlots;
            const isStoreMode = deliverySlotsCfg?.enabled && (deliverySlotsCfg?.mode ?? 'address') === 'store';
            const currentMethod = basket.shipments?.[0]?.shippingMethod?.id;
            const isSlotGateway = (currentMethod ?? '').includes('-slots-');
            if (isStoreMode && basket.shipments?.[0]?.shippingAddress && !isSlotGateway && basket.basketId) {
                basket = await applyDefaultShippingMethod(context, basket);
            }
        }
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

        // Review streams independently; unresolved stock keeps checkout guarded without delaying cart items.
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        const storeCartReview = basket.productItems?.length ? loadStoreCartReview(context, request.signal) : undefined;
        // Observe early rejection while other cart reads run; preserve the original promise for router error handling.
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        void storeCartReview?.catch(() => undefined);
        const [
            { productsByItemId, bonusProductsById },
            promotions,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            storesByStoreIdRaw,
        ] = await Promise.all([
            fetchProductsInBasket(context, basket),
            fetchPromotionsForBasket(context, basket?.productItems ?? [], basket?.bonusDiscountLineItems ?? []),
            // @sfdc-extension-line SFDC_EXT_BOPIS
            fetchStoresForBasket(context, basket),
        ]);

        return {
            basket,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            storeCartReview,
            productsByItemId,
            bonusProductsById,
            promotions,
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            storesByStoreId:
                storesByStoreIdRaw instanceof Map ? Object.fromEntries(storesByStoreIdRaw) : (storesByStoreIdRaw ?? {}),
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        };
    })();

    const wishlistProductIdsPromise = fetchWishlistProductIdsForCart(context);

    // CART_MAY_ALSO_LIKE wants a deduplicated product list as input — chain off basketDataPromise so we get
    // productsByItemId without awaiting it inline. The dedup runs in this loader closure (server-only); the
    // resulting array never gets serialized to the client. Dedup matters because two cart lines mapping to
    // the same parent productId would otherwise be sent to Einstein twice.
    // If basketDataPromise itself rejects, the surrounding cart UI already shows CartLoadError, so we
    // silently degrade here.
    // Recommendations are gated per-vertical via uiConfig.pages.cart.showRecommendations. When a vertical
    // turns them off (e.g. cosmetic), skip the Einstein fetches entirely — resolve to empty so the
    // promise shape the component pins stays stable, but no SCAPI recommendation call is made.
    const cartMayAlsoLikePromise = uiConfig.pages.cart.showRecommendations
        ? basketDataPromise
              .then(({ productsByItemId }) => {
                  const seen = new Set<string>();
                  const products: ShopperProducts.schemas['Product'][] = [];
                  for (const p of Object.values(productsByItemId)) {
                      if (!seen.has(p.id)) {
                          seen.add(p.id);
                          products.push(p);
                      }
                  }
                  return fetchProductRecommendations(
                      { context, request },
                      {
                          name: EINSTEIN_RECOMMENDERS.CART_MAY_ALSO_LIKE,
                          products,
                          ...(currency ? { currency } : {}),
                      }
                  );
              })
              .catch((): Recommendation => ({}))
        : Promise.resolve<Recommendation>({});

    // CART_RECENTLY_VIEWED is identity-only (cookieId/userId), no product input — fire immediately.
    const cartRecentlyViewedPromise = uiConfig.pages.cart.showRecommendations
        ? fetchProductRecommendations(
              { context, request },
              { name: EINSTEIN_RECOMMENDERS.CART_RECENTLY_VIEWED, ...(currency ? { currency } : {}) }
          )
        : Promise.resolve<Recommendation>({});

    // Rule-based bonus carousels live below the fold. Defer them so the cart shell paints without waiting on N
    // parallel productSearch calls. The helper isolates per-promotion failures and never throws, so we don't need a
    // route-level errorElement here.
    const ruleBasedBonusProductsPromise = basketDataPromise
        .then(({ basket }) =>
            fetchRuleBasedBonusProductsForBasket(
                context,
                basket,
                getConfig(context)?.pages?.cart?.ruleBasedProductLimit ?? 25
            )
        )
        .catch((): Record<string, ShopperSearch.schemas['ProductSearchHit'][]> => ({}));

    return {
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        contextRevision: context.get(shoppingContext)?.contextRevision,
        basketDataPromise,
        wishlistProductIdsPromise,
        cartMayAlsoLikePromise,
        cartRecentlyViewedPromise,
        ruleBasedBonusProductsPromise,
        basketSnapshot: getBasketSnapshot(context),
        pageUrl,
    };
};

/**
 * Cart route component.
 *
 * Two `<Await>` boundaries, both at the route level (no Suspense/Await embedded inside cart
 * components — embedding Suspense/Await deeper can cause re-suspension on loader revalidation
 * and orphan in-flight `useFetcher` submissions).
 *
 *   - Outer: `basketDataPromise`. On rejection, `<CartLoadError/>` renders an in-page error
 *     with retry. HTTP status stays 200.
 *   - Inner (over wishlist seed): `<CartBody>` is rendered identically in both the Suspense
 *     fallback (with `wishlistProductIds={[]}`) and the resolved branch (with the real ids),
 *     so the cart appears immediately and React reconciles the same `<CartBody>` tree without
 *     unmounting/remounting when wishlist resolves. The wishlist promise is pinned via lazy
 *     `useState` so cart-mutating revalidations cannot re-suspend this Await.
 *
 * Wishlist failure silently degrades — `errorElement` renders `<CartBody>` with `[]`.
 */
export default function Cart(): ReactElement {
    const { t } = useTranslation('cart');
    const { t: tProduct } = useTranslation('product');
    const pageData = useLoaderData<typeof loader>();
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    const commerceCurrent = useCommerceResponseCurrent(pageData.contextRevision, pageData);

    // Pin the wishlist promise to its first reference for the lifetime of this component
    // instance. The wishlist seed is a one-shot init value (cart-line wishlist hooks track
    // their own state after mount), so we never want it refreshed by a revalidation. Without
    // pinning, any cart-mutating action (cart-item-update, bonus-product-add, wishlist-add
    // from a cart line, etc.) triggers route revalidation → fresh promise reference →
    // <Await> re-suspends → cart-line Suspense subtrees unmount → in-flight useFetcher
    // instances (wishlist toggle, quantity update) get orphaned.
    const [pinnedWishlistPromise] = useState(() => pageData.wishlistProductIdsPromise);

    // Pin recommendation promises here (not in CartBody): if pinned downstream, the basket
    // re-suspending would unmount CartBody and lose its useState pinning. Pinning at the route
    // level keeps the rec promise references stable across cart revalidations.
    const [pinnedMayAlsoLikePromise] = useState(() => pageData.cartMayAlsoLikePromise);
    const [pinnedRecentlyViewedPromise] = useState(() => pageData.cartRecentlyViewedPromise);

    // Reserve vertical space for the recommendation carousels while their promises (and the
    // basket itself) are loading. The upper carousel can sit in the initial viewport on small
    // carts (single line item), so a `null` fallback would cause CLS — render the same skeleton
    // shape under the basket-loading skeleton (gate A) and under the rec Suspense fallbacks.
    // Recommendations gated per-vertical (see loader). When off, both the reserved-space skeleton
    // and the live slot are undefined so CartContent / CartSkeleton render no recommendation region.
    const mayAlsoLikeTitle = tProduct('recommendations.youMightAlsoLike');
    const recentlyViewedTitle = tProduct('recommendations.recentlyViewed');
    const recommendationsSkeleton = uiConfig.pages.cart.showRecommendations ? (
        <div className="mt-16 space-y-16">
            <ProductRecommendationSkeleton title={mayAlsoLikeTitle} className="max-w-none px-0" />
        </div>
    ) : undefined;
    const recommendationsSlot = uiConfig.pages.cart.showRecommendations ? (
        <div className="mt-16 space-y-16">
            <DeferredProductRecommendations
                recommenderName={EINSTEIN_RECOMMENDERS.CART_MAY_ALSO_LIKE}
                recommenderTitle={mayAlsoLikeTitle}
                data={pinnedMayAlsoLikePromise}
                className="max-w-none px-0"
                fallback={<ProductRecommendationSkeleton title={mayAlsoLikeTitle} className="max-w-none px-0" />}
            />
            <DeferredProductRecommendations
                recommenderName={EINSTEIN_RECOMMENDERS.CART_RECENTLY_VIEWED}
                recommenderTitle={recentlyViewedTitle}
                data={pinnedRecentlyViewedPromise}
                className="max-w-none px-0"
            />
        </div>
    ) : undefined;

    // The basket cookie is the only signal available before the basket loads. When it says the cart is
    // empty, the empty state is the page's largest content and needs no basket data, so paint it with the
    // first HTML instead of a skeleton. Without the cookie, the shopper (guest or registered) may still have
    // a server basket, so they keep the skeleton rather than a false "cart is empty" message.
    const { basketSnapshot } = pageData;
    const likelyEmpty = basketSnapshot?.uniqueProductCount === 0;
    const basketLoadingFallback = likelyEmpty ? (
        <CartEmpty />
    ) : (
        <CartSkeleton
            productItemCount={Math.min(basketSnapshot?.uniqueProductCount ?? 1, MAX_SKELETON_ITEM_ROWS)}
            recommendationsSlot={recommendationsSkeleton}
        />
    );

    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    if (!commerceCurrent) return basketLoadingFallback;

    return (
        <>
            <SeoMeta
                title={t('meta.title', { defaultValue: 'Cart' })}
                description={t('meta.description', {
                    defaultValue: 'Review the items in your shopping cart and continue to checkout.',
                })}
                // The cart is shopper-specific and transactional, so it's never a search landing page.
                noIndex
                noFollow
                openGraph={{ type: 'website', url: pageData.pageUrl }}
            />
            <Suspense fallback={basketLoadingFallback}>
                <Await resolve={pageData.basketDataPromise} errorElement={<CartLoadError />}>
                    {(basketData) => (
                        <Suspense
                            fallback={
                                <CartBody
                                    basketData={basketData}
                                    wishlistProductIds={[]}
                                    recommendationsSlot={recommendationsSlot}
                                    ruleBasedBonusProductsPromise={pageData.ruleBasedBonusProductsPromise}
                                />
                            }>
                            <Await
                                resolve={pinnedWishlistPromise}
                                errorElement={
                                    <CartBody
                                        basketData={basketData}
                                        wishlistProductIds={[]}
                                        recommendationsSlot={recommendationsSlot}
                                        ruleBasedBonusProductsPromise={pageData.ruleBasedBonusProductsPromise}
                                    />
                                }>
                                {(wishlistProductIds: string[]) => (
                                    <CartBody
                                        basketData={basketData}
                                        wishlistProductIds={wishlistProductIds}
                                        recommendationsSlot={recommendationsSlot}
                                        ruleBasedBonusProductsPromise={pageData.ruleBasedBonusProductsPromise}
                                    />
                                )}
                            </Await>
                        </Suspense>
                    )}
                </Await>
            </Suspense>
        </>
    );
}

/**
 * Renders `CartContent` and, under BOPIS, wraps it in `PickupProvider`. Extracted from
 * the route component so that `CartContent` mounts exactly once across both the BOPIS
 * and stripped-BOPIS code paths.
 */
function CartBody({
    basketData,
    wishlistProductIds,
    recommendationsSlot,
    ruleBasedBonusProductsPromise,
}: {
    basketData: Awaited<CartPageData['basketDataPromise']>;
    wishlistProductIds: string[];
    recommendationsSlot?: ReactElement;
    ruleBasedBonusProductsPromise: CartPageData['ruleBasedBonusProductsPromise'];
}): ReactElement {
    const { basket } = basketData;
    const isEmpty = !basket.productItems?.length;
    const updateBasket = useBasketUpdater();

    // Populated carts sync in CartContent. The empty path still publishes the basket
    // when the last item is removed, so the header and mini cart can reconcile.
    useLayoutEffect(() => {
        if (isEmpty && basket.basketId) updateBasket(basket);
    }, [basket, isEmpty, updateBasket]);

    if (isEmpty) return <CartEmpty />;

    const content = (
        <CartContent
            basket={basketData.basket}
            productsByItemId={basketData.productsByItemId}
            bonusProductsById={basketData.bonusProductsById}
            promotions={basketData.promotions}
            wishlistProductIds={wishlistProductIds}
            recommendationsSlot={recommendationsSlot}
            ruleBasedBonusProductsPromise={ruleBasedBonusProductsPromise}
        />
    );

    const wrappers: ((children: ReactElement) => ReactElement)[] = [(children) => children];
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    wrappers.push((children) => (
        <CartReviewProvider basket={basketData.basket} initialReviewPromise={basketData.storeCartReview}>
            {children}
        </CartReviewProvider>
    ));
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    wrappers.push((children) => (
        <PickupProvider
            basket={basketData.basket}
            initialPickupStores={
                basketData.storesByStoreId && Object.keys(basketData.storesByStoreId).length > 0
                    ? new Map(Object.entries(basketData.storesByStoreId))
                    : undefined
            }>
            {children}
        </PickupProvider>
    ));
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    return (
        <Suspense
            fallback={
                <CartSkeleton
                    productItemCount={Math.min(basket.productItems?.length ?? 1, MAX_SKELETON_ITEM_ROWS)}
                    recommendationsSlot={recommendationsSlot}
                />
            }>
            {wrappers.reduceRight((children, wrap) => wrap(children), content)}
        </Suspense>
    );
}
