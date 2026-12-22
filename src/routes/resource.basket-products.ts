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
/**
 * Resource route to fetch the basket and full product details for its items in a single round-trip.
 * Called by the mini cart to populate basket data, product images/variations, and promotion callouts.
 */

// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { getActionPath, getStoreSelectionRevalidation } from '@/lib/revalidation/routes/shared';
import type { ShouldRevalidateFunction } from 'react-router';
import type { Route } from './+types/resource.basket-products';
import type { ShopperBasketsV2 } from '@/scapi';
import { getBasket } from '@/middlewares/basket.server';
import { fetchProductsByIds, type FetchProductsByIdsOptions } from '@/lib/api/products.server';
import { resolveConfirmedStoreChangePolicy } from '@/lib/shopper-context/store-change-policy';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { getInventoryIdsFromPickupShipments } from '@/extensions/bopis/lib/basket-utils';
// @sfdc-extension-block-end SFDC_EXT_BOPIS
import { getLocalInventoryContext } from '@/lib/product/local-inventory.server';
import { getLogger } from '@/lib/logger.server';
import type { ProductWithPromotions, ProductsWithPromotionsMap } from '@/lib/cart/bonus-product-utils';
import { isMiniCartPanelMounted } from '@/hooks/mini-cart-store';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getSeoSlugExpansion } from '@/lib/seo/scapi-slugs';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { loadStoreCartReview } from '@/extensions/store-locator/lib/store-cart-review/load.server';
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';
import { shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import {
    miniCartReviewScope,
    type MiniCartReviewPrefetch,
} from '@/extensions/store-locator/lib/mini-cart-review-prefetch';
import { AUTH_CONTEXT_QUERY } from '@/lib/auth/context-binding';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

export type BasketProductsLoaderData = {
    basket: ShopperBasketsV2.schemas['Basket'] | null;
    productsById: ProductsWithPromotionsMap;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    storeCartReviewPrefetch?: MiniCartReviewPrefetch;
};

export const shouldRevalidate: ShouldRevalidateFunction = ({
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    currentUrl,
    formAction,
    actionResult,
    defaultShouldRevalidate,
}) => {
    // Action submissions: opt in only when the action returned a basket payload AND the mini-cart panel is open.
    // Basket-mutating actions follow the BasketActionResponse shape ({ success, basket, ... }); non-basket actions
    // (wishlist, locale, OTP, ...) return responses without `basket`, so they are skipped regardless.
    //
    // The panel-open gate avoids enriching products for a hidden flyout: this fetcher's data is consumed only by the
    // open cart sheet (`useMiniCartData`). The cart badge count and every `useBasket()` consumer read from the
    // `__sfdc_basket` cookie snapshot and the BasketProvider, both refreshed directly by the action handlers — none of
    // them depend on this fetcher revalidating. When the panel is closed the resource stays stale, and
    // `useMiniCartData` reloads on the next open only if the snapshot moved (see its mount-load gate). Keeping the
    // resource live while the panel is open is still required so in-panel removals refresh the footer totals.
    if (formAction) {
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        const path = getActionPath(formAction, currentUrl.origin);
        const storeDecision = path && getStoreSelectionRevalidation(path, actionResult);
        if (typeof storeDecision === 'boolean') return storeDecision && isMiniCartPanelMounted();
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        const basketId = (actionResult as { basket?: { basketId?: string } } | undefined)?.basket?.basketId;
        return Boolean(basketId) && isMiniCartPanelMounted();
    }
    // Navigation or imperative useRevalidator().revalidate() (e.g. post-login basket merge): defer to React Router's
    // default, which only revalidates when params/URL actually changed.
    return defaultShouldRevalidate;
};

/**
 * Fetches the basket and full product details for all items in it.
 * Returns the basket and a mapping of productId to full product data with an explicit, minimal
 * expand list scoped to fields the mini cart UI consumes.
 */
export async function loader({ context, request }: Route.LoaderArgs): Promise<BasketProductsLoaderData> {
    const logger = getLogger(context);
    logger.debug('BasketProducts: loader starting');
    const basket = (await getBasket(context, { ensureBasket: 'read' })).current ?? null;

    if (!basket?.productItems?.length) {
        logger.debug('BasketProducts: no product items in basket');
        return { basket, productsById: {} };
    }

    // Collect all product IDs from basket items
    const productIds = basket.productItems.map((item) => item.productId).filter((id): id is string => Boolean(id));

    if (productIds.length === 0) {
        logger.debug('BasketProducts: no valid product IDs found');
        return { basket, productsById: {} };
    }

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    // Collect unique inventory IDs from pickup shipments to fetch store-level inventory
    const inventoryIds = getInventoryIdsFromPickupShipments(basket);
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    try {
        const siteCtx = context.get(siteContext);
        if (!siteCtx) {
            logger.error('BasketProducts: site context is not available');
            throw new Response('Site context is not available', { status: 500 });
        }
        const { currency } = siteCtx;
        const config = getConfig(context);

        // Route through the shared helper so baskets with more than SCAPI's 24-ID getProducts limit
        // still load: fetchProductsByIds dedupes the IDs and splits them into batches of
        // SCAPI_GET_PRODUCTS_MAX_IDS (the SCAPI client injects siteId/organizationId per request).
        // Scope expansions to only what the mini cart UI consumes — without an explicit expand, the
        // SCAPI default returns extra blocks (set_products, recommendations, links, options,
        // custom_properties, validation, bundled_products) that the mini cart never reads.
        const nativeAssignments =
            config.features?.localInventory?.enabled &&
            !resolveConfirmedStoreChangePolicy(config, context.get(siteContext)?.currency);
        const productOptions: FetchProductsByIdsOptions = {
            allImages: true,
            perPricebook: true,
            ...(currency ? { currency } : {}),
            expand: [
                'availability',
                'images',
                'prices',
                'promotions',
                ...getSeoSlugExpansion(config.url?.seoRoutes),
                'variations',
            ],
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            // Include store inventory IDs for pickup items
            ...(inventoryIds.length > 0 ? { inventoryIds } : {}),
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        };
        if (nativeAssignments)
            productOptions.inventoryIds = [
                ...new Set(basket.productItems.flatMap((item) => (item.inventoryId ? [item.inventoryId] : []))),
            ];
        const productsTask = fetchProductsByIds(
            context,
            productIds,
            productOptions,
            nativeAssignments ? { inventorySource: 'native' } : undefined
        );

        const productResult: { value?: Awaited<typeof productsTask> } = {};
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        const reviewResult: { value?: MiniCartReviewPrefetch } = {};
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        // Hover/focus prefetch receives products and verified current-store stock in one response.
        // Both reads start together; native assessment still reads basket/context before and after stock.
        const reviewTask = isStoreCartReviewEnabled(config, context.get(siteContext)?.currency)
            ? loadStoreCartReview(context, request.signal)
            : undefined;
        const [reviewProducts, review] = await Promise.all([productsTask, reviewTask]);
        productResult.value = reviewProducts;
        if (review)
            reviewResult.value = {
                scope: miniCartReviewScope(
                    new URL(request.url).searchParams.get(AUTH_CONTEXT_QUERY) ?? undefined,
                    siteCtx.site.id,
                    siteCtx.locale.id,
                    currency,
                    context.get(shoppingContext)?.contextRevision
                ),
                issuedAt: Date.now(),
                response: review,
            };
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        const products = productResult.value ?? (await productsTask);
        const productsById = products.reduce((acc, product) => {
            acc[product.id] = product as ProductWithPromotions;
            return acc;
        }, {} as ProductsWithPromotionsMap);

        return {
            basket,
            productsById,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            ...(reviewResult.value ? { storeCartReviewPrefetch: reviewResult.value } : {}),
        };
    } catch (error) {
        logger.error('BasketProducts: failed to fetch product details', { error });
        if (getLocalInventoryContext(context)) throw error;
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        if (
            isStoreCartReviewEnabled(getConfig(context), context.get(siteContext)?.currency) &&
            (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
        )
            throw error;
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        // Return basket on error - mini cart can still display basic basket data
        return { basket, productsById: {} };
    }
}
