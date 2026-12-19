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
import { useRef } from 'react';
import { Outlet } from 'react-router';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import StoreEntryGate from '@/extensions/store-locator/components/store-entry-gate';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import type { Route } from './+types/_app';
import { usePageUIConfig, mainPaddingDataAttributes } from '@/lib/routes/page-ui-config';
import { getConfig, useConfig } from '@salesforce/storefront-next-runtime/config';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { type ShopperProducts } from '@/scapi';
import { fetchCategory, fetchCategoriesByIds } from '@/lib/api/categories.server';
import { getLogger } from '@/lib/logger.server';
import Header from '@/components/header';
import Footer from '@/components/footer';
import ResponsiveNavigationMenu, { type MegaMenuCategoryFields } from '@/components/navigation-menu-mega';
import type { CategoryItemsFilter } from '@/components/navigation-menu';
import { WishlistMergeToast } from '@/components/wishlist/wishlist-merge-toast';
import { useAuth } from '@/providers/auth';
import { useWishlistSession } from '@/providers/wishlist';
import { EmbeddedComponentRegion } from '@/components/region/embedded-component-region';
import { SkipLink } from '@/components/skip-link';
import {
    fetchComponentWithComponentData,
    type ComponentWithComponentData,
} from '@/lib/page-designer/component-loader.server';
import TabBar from '@/components/tab-bar';
import AddedToCartToast from '@/components/added-to-cart-toast';

type LoaderData = {
    root: Promise<ShopperProducts.schemas['Category']>;
    subs: Promise<ShopperProducts.schemas['Category'][]>;
    headerComponent: Promise<ComponentWithComponentData | null>;
    megaMenuComponent: Promise<ComponentWithComponentData | null>;
};

const NAVIGATION_FIELDS_FILTER = 'c_showInMenu' satisfies CategoryItemsFilter;
const NAVIGATION_FIELDS_MEGAMENU = {
    contentField: 'c_headerMenuBanner',
    imageField: 'c_slotBannerImage',
    orientationField: 'c_headerMenuOrientation',
} satisfies MegaMenuCategoryFields;
const NAVIGATION_FIELDS_SELECT_ROOT = [
    'id',
    'name',
    'slug',
    'onlineSubCategoriesCount',
    NAVIGATION_FIELDS_FILTER,
    ...Object.values(NAVIGATION_FIELDS_MEGAMENU),
].join(',');
const NAVIGATION_FIELDS_SELECT_SUB = ['id', 'name', 'slug', 'onlineSubCategoriesCount', NAVIGATION_FIELDS_FILTER].join(
    ','
);

/**
 * We're using the `shouldRevalidate` functionality to only load the navigation menu categories from the server on the
 * very first navigation to a page using the (default) `_app` layout. Those categories requests are divided into two
 * discrete request phases; the first to only fetch the root categories, and subsequent multiple calls to fetch the
 * identified sub categories to be displayed in the navigation menu. This behavior ensures that the initial data
 * doesn't get overwritten/removed on subsequent client-side navigations.
 *
 * **Note:** If there is a desire/intent to customize that behavior, the `shouldRevalidate` function can be modified
 * accordingly. For example, a client-side storage for the categories could be introduced to implement any desired
 * caching strategy, including specific reload/refresh intervals/conditions.
 * @see {@link https://reactrouter.com/start/framework/route-module#shouldrevalidate}
 */
export function shouldRevalidate() {
    return false;
}

export function loader({ context, request }: Route.LoaderArgs): LoaderData {
    const logger = getLogger(context);
    const config = getConfig(context);
    const { rootCategoryId, maxDepth } = config.pages.navigation;

    logger.debug('AppLayout: loader starting', { rootCategoryId, maxDepth });

    // Load the root category and its sub categories information
    // Depth 1 fetches the root category with its immediate children
    const rootCategoryPromise = fetchCategory(context, rootCategoryId, 1, {
        select: NAVIGATION_FIELDS_SELECT_ROOT,
        personalized: 'none',
    }).catch((error: unknown) => {
        logger.error('AppLayout: root navigation fetch failed', { error, rootCategoryId });
        return { id: rootCategoryId, categories: [] };
    });

    // Load each second-level sub categories tree as well, in case the resolved root-level category has any sub
    // categories and maxDepth allows for it. We then base this composed second-level promise on the initial root
    // category promise to allow for parallel loading and streaming of the two main promises. The sub category trees
    // are fetched in a single (chunked) getCategories request rather than one getCategory request per root category.
    const subCategoriesPromise =
        maxDepth >= 2
            ? rootCategoryPromise.then((rootCategory: ShopperProducts.schemas['Category']) => {
                  const subCategoryIds =
                      rootCategory.categories?.reduce((acc: string[], subCategory) => {
                          if (
                              Boolean(subCategory[NAVIGATION_FIELDS_FILTER]) &&
                              typeof subCategory.onlineSubCategoriesCount === 'number' &&
                              subCategory.onlineSubCategoriesCount > 0
                          ) {
                              acc.push(subCategory.id);
                          }
                          return acc;
                      }, []) ?? [];

                  if (subCategoryIds.length === 0) {
                      return [];
                  }

                  return fetchCategoriesByIds(context, subCategoryIds, maxDepth as 0 | 1 | 2, {
                      select: NAVIGATION_FIELDS_SELECT_SUB,
                      personalized: 'none',
                  }).catch((error: unknown) => {
                      logger.warn('AppLayout: subcategory navigation fetch failed', { error, rootCategoryId });
                      return [];
                  });
              })
            : Promise.resolve([]);

    const fetchEmbeddedComponent = (componentId: string) =>
        fetchComponentWithComponentData({ context, request, params: {} } as Route.LoaderArgs, { componentId }).catch(
            (error: unknown) => {
                logger.warn('AppLayout: embedded component fetch failed', { componentId, error });
                return null;
            }
        );

    // Fetch header embedded component data. The announcement renders above all page content in a critical region,
    // which suspends the shell until this resolves: a banner streamed in later would push the page down.
    const headerComponentPromise = fetchEmbeddedComponent('header');

    // Fetch mega-menu embedded component data — populates per-category dropdown panel content slots
    const megaMenuComponentPromise = maxDepth >= 2 ? fetchEmbeddedComponent('mega-menu') : Promise.resolve(null);

    return {
        root: rootCategoryPromise,
        subs: subCategoriesPromise,
        headerComponent: headerComponentPromise,
        megaMenuComponent: megaMenuComponentPromise,
    };
}

/**
 * Default Layout Route
 *
 * This pathless layout route provides the standard storefront UI structure:
 * - Header with navigation
 * - Main content area (via `<Outlet/>`)
 * - Footer
 *
 * Routes that need this layout should be prefixed with `_app.` in their filename.
 * For routes without default header/footer (e.g., login), use the `_empty.` prefix instead.
 */
export default function DefaultLayout({
    loaderData: { root, subs, headerComponent, megaMenuComponent },
}: {
    loaderData: LoaderData;
}) {
    const refRoot = useRef<Promise<ShopperProducts.schemas['Category']> | undefined>(undefined);
    const refSubs = useRef<Promise<ShopperProducts.schemas['Category'][]> | undefined>(undefined);
    const refHeaderComponent = useRef<Promise<ComponentWithComponentData | null> | undefined>(undefined);
    const refMegaMenuComponent = useRef<Promise<ComponentWithComponentData | null> | undefined>(undefined);
    if (!refRoot.current && !refSubs.current && !refHeaderComponent.current && !refMegaMenuComponent.current) {
        refRoot.current = root;
        refSubs.current = subs;
        refHeaderComponent.current = headerComponent;
        refMegaMenuComponent.current = megaMenuComponent;
    }

    // Reflect the route's `handle.ui` config onto <main> as data-* attributes
    // during render, so the correct top padding is present in the SSR'd HTML.
    // If your CSS keys <main> padding off these, emitting them at render (not
    // in a post-hydration effect) avoids a layout shift (CLS) when the padding
    // would otherwise be added after first paint. Inert if no CSS matches.
    const mainPaddingAttrs = mainPaddingDataAttributes(usePageUIConfig());

    // A cached shell cannot identify the current shopper. When CCT is enabled,
    // resolve the wishlist owner through the uncached wishlist-state request.
    const auth = useAuth();
    const config = useConfig();
    const { site } = useSite();
    const bootstrapWishlist = !!config.auth.clientContextTokenEnabled;
    useWishlistSession(
        bootstrapWishlist ? (auth?.userType ?? null) : (auth?.customerId ?? null),
        bootstrapWishlist,
        site.id
    );

    const tabBarEnabled = config.features?.tabBar?.enabled ?? false;
    const addedToCartToastEnabled = config.features?.addedToCartToast?.enabled ?? false;

    // <WishlistMergeToast> stays at the app shell — it reads URL params and a one-time
    // cookie set by the post-login redirect target, not wishlist state.
    return (
        <>
            <SkipLink />
            <WishlistMergeToast />
            <Header
                announcementSlot={
                    // Keep this region outside any Suspense boundary, so it blocks the shell until it resolves.
                    <EmbeddedComponentRegion component={refHeaderComponent.current} regionId="announcement" critical />
                }>
                <ResponsiveNavigationMenu
                    resolve={refRoot.current}
                    defer={refSubs.current}
                    itemsFilter={NAVIGATION_FIELDS_FILTER}
                    megaMenu={NAVIGATION_FIELDS_MEGAMENU}
                    embeddedComponent={refMegaMenuComponent.current}
                />
            </Header>
            <main id="main-content" tabIndex={-1} className="grow pt-8" {...mainPaddingAttrs}>
                {/* @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR */}
                <StoreEntryGate>
                    {/* @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR */}
                    <Outlet />
                    {/* @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR */}
                </StoreEntryGate>
                {/* @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR */}
            </main>
            <Footer />
            {tabBarEnabled && <TabBar />}
            {addedToCartToastEnabled && <AddedToCartToast />}
        </>
    );
}
