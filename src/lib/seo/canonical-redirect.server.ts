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
import { redirect, type RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createProductUrl, getSiteSeoRoutes } from '@/route-paths';
import { type ShopperProducts } from '@/scapi';
import { buildUrlFromContext } from '@/lib/url.server';
import { isSafeSlugSegment } from '@/lib/seo/scapi-slugs';
import { getSafeReturnUrl } from '@/lib/utils';

/**
 * Converge a trailing-slash path variant onto its slash-free canonical form with
 * a 301, preserving the query string. Called from the loader so a client
 * navigation (the `.data` request) and a full document request converge
 * identically. Loop-safe by construction: the redirect target has no trailing
 * slash, so it never re-triggers this guard. Root "/" is exempt.
 *
 * Path-only on purpose. Query-parameter deduplication belongs to the canonical
 * `<link>` tag (which strips non-content params), not a redirect — a 301 that
 * stripped tracking params would run before any client analytics and destroy
 * campaign attribution.
 *
 * Only emit a validated local path, including when called from a root or splat
 * route whose pathname could begin with a protocol-relative authority.
 */
export function redirectToCanonicalPath(requestUrl: URL): void {
    const { pathname } = requestUrl;
    if (pathname.length > 1 && pathname.endsWith('/')) {
        const destination = getSafeReturnUrl(`${pathname.replace(/\/+$/, '')}${requestUrl.search}`, '');
        if (!destination) return;
        // oxlint-disable-next-line @typescript-eslint/only-throw-error -- The local guard above returns an empty sentinel and the preceding check rejects it.
        throw redirect(destination, 301);
    }
}

/**
 * Return a redirect response when a resolved resource path differs from its
 * authoritative same-storefront path.
 * Callers must pass paths produced by Storefront Next route builders. Preserve
 * request query parameters while retaining canonical site/locale parameters;
 * canonical values win when keys collide.
 */
export function getCanonicalResourceRedirect(requestUrl: URL, canonicalPath: string): Response | undefined {
    if (!getSafeReturnUrl(canonicalPath, '')) return;

    const canonicalUrl = new URL(canonicalPath, requestUrl.origin);
    if (canonicalUrl.origin !== requestUrl.origin || canonicalUrl.pathname === requestUrl.pathname) return;

    const query = new URLSearchParams(requestUrl.search);
    for (const key of new Set(canonicalUrl.searchParams.keys())) {
        query.delete(key);
        for (const value of canonicalUrl.searchParams.getAll(key)) {
            query.append(key, value);
        }
    }
    const search = canonicalUrl.search ? `?${query.toString()}` : requestUrl.search;

    return redirect(`${canonicalUrl.pathname}${search}`, 301);
}

type CanonicalProductRedirectOptions = {
    requestUrl: URL;
    context: Readonly<RouterContextProvider>;
    productId: string;
    product: Pick<ShopperProducts.schemas['Product'], 'id' | 'slug'>;
};

/** Return a redirect response when a product path differs from its authoritative Shopper API slug. */
export function getCanonicalProductRedirect({
    requestUrl,
    context,
    productId,
    product,
}: CanonicalProductRedirectOptions): Response | undefined {
    if (product.id !== productId) return;

    const siteCtx = context.get(siteContext);
    if (!siteCtx) return;

    const config = getConfig(context);
    const seoUrlContext = {
        siteId: siteCtx.site.id,
        urlPrefix: config.url?.prefix,
        seoRoutes: config.url?.seoRoutes,
    };
    const productRoute = getSiteSeoRoutes(seoUrlContext)?.product;
    if (productRoute && product.slug && !product.slug.split('/').every(isSafeSlugSegment)) return;

    const canonicalPath = createProductUrl({ productId, slug: productRoute ? product.slug : undefined }, seoUrlContext);
    return getCanonicalResourceRedirect(requestUrl, buildUrlFromContext(canonicalPath, context));
}
