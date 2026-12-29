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
import type { RouterContextProvider } from 'react-router';
import {
    buildUrl,
    siteContext,
    isExcludedRoute,
    resolveTargetIdentity,
} from '@salesforce/storefront-next-runtime/site-context';

import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getBasePath, getSafeReturnUrl } from '@/lib/utils';

/**
 * Remove the known MRT base path from a document-relative URL, never an application-relative target.
 * @environment MRT_ENV_BASE_PATH - Optional server deployment basename, for example `/shop`.
 */
export function stripMrtBasePathFromUrl(to: string): string {
    const basePath = getBasePath();
    if (!basePath || !to.startsWith('/') || to.startsWith('//')) return to;

    const suffixIndex = to.search(/[?#]/);
    const pathname = suffixIndex === -1 ? to : to.slice(0, suffixIndex);
    const suffix = suffixIndex === -1 ? '' : to.slice(suffixIndex);

    if (pathname === basePath) return `/${suffix}`;
    if (!pathname.startsWith(`${basePath}/`)) return to;

    // Removing a prefix can expose an authority path such as /shop//host.
    return getSafeReturnUrl(`${pathname.slice(basePath.length)}${suffix}`);
}

/**
 * Build a page URL from resolved context, preserving configured explicit site/locale destinations.
 * Accepts application-relative, caller-validated input without the MRT basename; see `buildContextUrl`.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, for example `/shop`.
 */
export function buildUrlFromContext(to: string, context: Readonly<RouterContextProvider>): string {
    return buildContextUrl(to, context, false);
}

/** Validate an application-relative return target and resolve it for router navigation.
 * The router adds its basename, so remove it only from the known generated document URL.
 * @environment MRT_ENV_BASE_PATH - Optional server deployment basename, for example `/shop`.
 */
export function toRouterReturnUrl(raw: unknown, context: Readonly<RouterContextProvider>): string {
    const documentUrl = getSafeReturnUrl(buildUrlFromContext(getSafeReturnUrl(raw), context));
    return stripMrtBasePathFromUrl(documentUrl);
}

/**
 * Build a resource/action URL using client fetcher prefix exclusions instead of page destination selection.
 * Accepts the same application-relative, caller-validated input as `buildUrlFromContext` and returns
 * the configured URL with the MRT basename, retaining query strings and fragments.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, for example `/shop`.
 */
export function buildResourceUrlFromContext(to: string, context: Readonly<RouterContextProvider>): string {
    return buildContextUrl(to, context, true);
}

/**
 * Assemble a contextual URL, preserving configured explicit site/locale destinations for pages.
 * Resource/action mode applies fetcher prefix exclusions and skips page destination selection.
 *
 * @param to - Application-relative target without the MRT basename. Callers must validate untrusted
 * redirect input (for example, with `getSafeReturnUrl`); this builder is not a safety boundary.
 * @param context - Loader/action context supplying configuration and the current site/locale.
 * @param resource - Whether to use resource/action exclusions instead of page destination selection.
 * @returns The configured URL with the MRT basename, if set. External URLs pass through.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, for example `/shop`.
 * @example With prefix `/:siteId/:localeId` and current context `global/pl-PL`:
 * buildContextUrl('/', context, false); // '/global/pl-PL/'
 * buildContextUrl('/global/en-GB/checkout', context, false); // '/global/en-GB/checkout'
 * // With MRT_ENV_BASE_PATH=/shop:
 * buildContextUrl('/', context, false); // '/shop/global/pl-PL/'
 */
function buildContextUrl(to: string, context: Readonly<RouterContextProvider>, resource: boolean): string {
    const config = getConfig(context);
    const siteCtx = context.get(siteContext);
    const params: Record<string, string> = siteCtx
        ? {
              siteId: siteCtx.site.alias ?? siteCtx.site.id,
              localeId: config.localeAliasMap?.[siteCtx.locale.id] ?? siteCtx.locale.id,
          }
        : {};
    let urlConfig = resource && isExcludedRoute(to, config.url) ? { ...config.url, prefix: undefined } : config.url;
    const suffixIndex = to.search(/[?#]/);
    const pathname = suffixIndex === -1 ? to : to.slice(0, suffixIndex);
    const suffix = suffixIndex === -1 ? '' : to.slice(suffixIndex);

    if (siteCtx && !resource && to.startsWith('/') && !to.startsWith('//')) {
        const destination = resolveTargetIdentity({
            pathname,
            search: suffix,
            urlConfig: config.url,
            sites: config.commerce?.sites ?? [],
            siteAliasMap: config.siteAliasMap,
            localeAliasMap: config.localeAliasMap,
            siteDetectionConfig: config.siteDetectionConfig,
            localeDetectionConfig: config.localeDetectionConfig,
            current: siteCtx,
        });
        if (destination.hasExplicitPrefix) urlConfig = { ...urlConfig, prefix: undefined };
        Object.assign(params, destination.params);
    }

    // Do not round-trip existing query data through URLSearchParams unless the URL strategy
    // actually adds configured query parameters. In particular, keep literal percent escapes.
    const siteUrl = !siteCtx
        ? to
        : urlConfig?.search
          ? buildUrl({ to, urlConfig, params })
          : `${buildUrl({ to: pathname, urlConfig, params })}${suffix}`;
    const basePath = getBasePath();

    if (!basePath || !siteUrl.startsWith('/') || siteUrl.startsWith('//')) {
        return siteUrl;
    }

    // `to` is application-relative by contract. Inferring that the base path is already present
    // from the first segment is ambiguous because site aliases and application routes can match it.
    return `${basePath}${siteUrl}`;
}
