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

import { createContext, type MiddlewareFunction, type RouterContextProvider } from 'react-router';
import { isValidCookieDomain } from '../cookie-domain';
import { getSiteFromIdOrAlias, resolveSite } from './site-detection';
import type { SiteConfig, SiteContext, SiteSettings, Site, Locale, PreviewOptions } from './types';
import { resolveSiteDetectionConfig, resolveLocaleDetectionConfig, DEFAULT_CURRENCY_COOKIE_NAME } from './configs';
import { createSiteContextCookie, createCurrencyCookie, requestToLocaleMap } from './cookies';
import { getLocaleFromIdOrAlias, resolveLocale } from './locale-detection';
import { resolveCurrency } from './currency-detection';
import { buildUrl, parseSearchConfig } from './build-url';
import {
    isDesignModeActive,
    isPreviewModeActive,
    PD_MODE_QUERY_PARAM,
    PD_MODE_TRANSPORT_PARAM,
} from '../design/react/core/modeDetection.js';
import { PD_TOKEN_QUERY_PARAM, preservePageDesignerRedirect } from '../design/react/core/pageDesignerUrl.js';

const PREVIEW_SITE_PARAM = '__siteId';

export const siteContext = createContext<SiteContext | null>(null);

/**
 * Resolved site context result from {@link resolveSiteContext}.
 */
export type ResolvedSiteContext = {
    site: Site;
    locale: Locale;
    currency: string;
};

/**
 * Resolve site, locale, and currency from a request in one call.
 *
 * This is the recommended public entry point for site-context resolution.
 * It encapsulates the required resolution order (site → locale → currency)
 * so consumers don't need to manage the dependency chain manually.
 *
 * The individual resolvers (`resolveSite`, `resolveLocale`, `resolveCurrency`)
 * are available as advanced utilities for cases that need fine-grained control.
 *
 * @param request - Incoming HTTP request
 * @param settings - Fully resolved site settings (with detection config and cookies)
 * @returns Resolved site, locale, and currency
 *
 * @example
 * ```typescript
 * const { site, locale, currency } = await resolveSiteContext(request, settings);
 * ```
 */
export async function resolveSiteContext(request: Request, settings: SiteSettings): Promise<ResolvedSiteContext> {
    const site = await resolveSite(request, settings);
    const locale = await resolveLocale(request, settings, site);
    const currency = await resolveCurrency(request, settings.currencyCookie, site, locale);
    return { site, locale, currency };
}

type MiddlewareArgs = { request: Request; context: Readonly<RouterContextProvider> };

/**
 * Helper function to get site context cookies from router context.
 * Useful in server actions and loaders that need to read/set cookies.
 *
 * @param context - Router context provider
 * @returns Object with siteCookie and localeCookie instances, or null if context not set
 *
 * @example
 * ```typescript
 * export const action: ActionFunction = async ({ request, context }) => {
 *     const cookies = getSiteContextCookies(context);
 *     if (cookies) {
 *         const cookieHeader = await cookies.localeCookie.serialize(locale);
 *         // ... use cookieHeader
 *     }
 * };
 * ```
 */
export function getSiteContextCookies(context: Readonly<RouterContextProvider>) {
    const siteCtx = context.get(siteContext);
    if (!siteCtx) return null;
    return {
        siteCookie: siteCtx.siteCookie,
        localeCookie: siteCtx.localeCookie,
        currencyCookie: siteCtx.currencyCookie,
    };
}

/**
 * Helper function to determine if cookies should be set based on:
 * 1. Whether caching is enabled for each cookie type
 * 2. Whether the resolved value differs from the existing cookie
 * 3. Whether cookies were already set by actions/loaders in the response
 *
 * @param request - Incoming request
 * @param response - Response from next()
 * @param settings - Site context settings with cookie instances and detection config
 * @param site - Resolved site for this request
 * @param locale - Resolved locale for this request
 * @param currency - Resolved currency for this request
 * @returns Object with shouldSetSiteCookie, shouldSetLocaleCookie, and shouldSetCurrencyCookie booleans
 */
async function shouldSetCookies(
    request: Request,
    response: Response,
    settings: SiteSettings,
    site: Site,
    locale: Locale,
    currency: string
): Promise<{ shouldSetSiteCookie: boolean; shouldSetLocaleCookie: boolean; shouldSetCurrencyCookie: boolean }> {
    const cacheSite = settings.siteDetectionConfig.caches?.includes('cookie');
    const cacheLocale = settings.localeDetectionConfig.caches?.includes('cookie');

    // Check if cookies were already set by actions/loaders in the response.
    // If they were, we don't want to override them.
    const responseSetCookies = response.headers.getSetCookie?.() || [];
    const isSettingSiteCookieInResponse = responseSetCookies.some((cookie) =>
        cookie.startsWith(`${settings.siteCookie.name}=`)
    );
    const isSettingLocaleCookieInResponse = responseSetCookies.some((cookie) =>
        cookie.startsWith(`${settings.localeCookie.name}=`)
    );
    const isSettingCurrencyCookieInResponse = responseSetCookies.some((cookie) =>
        cookie.startsWith(`${settings.currencyCookie.name}=`)
    );

    const requestCookieHeader = request.headers.get('Cookie');
    const [existingSiteCookie, existingLocaleCookie, existingCurrencyCookie] = await Promise.all([
        settings.siteCookie.parse(requestCookieHeader),
        settings.localeCookie.parse(requestCookieHeader),
        settings.currencyCookie.parse(requestCookieHeader),
    ]);

    // Set cookie if: doesn't exist yet OR resolved value differs from existing.
    // Skip if an action/loader already set it in the response.
    return {
        shouldSetSiteCookie: cacheSite && !isSettingSiteCookieInResponse && existingSiteCookie !== site.id,
        shouldSetLocaleCookie: cacheLocale && !isSettingLocaleCookieInResponse && existingLocaleCookie !== locale.id,
        shouldSetCurrencyCookie: !isSettingCurrencyCookieInResponse && existingCurrencyCookie !== currency,
    };
}

/**
 * Resolve detection defaults and create the cookie instances for a site context config.
 * Shared by the middleware and by consumers that call {@link resolveSiteContext} or
 * {@link serializeContextCookies} outside the middleware chain.
 */
export function createSiteSettings(config: SiteConfig, cookieOptions = config.cookieOptions): SiteSettings {
    // Merge config with defaults so every detection option has a value
    const siteDetectionConfig = resolveSiteDetectionConfig(config.siteDetectionConfig);
    const localeDetectionConfig = resolveLocaleDetectionConfig(config.localeDetectionConfig);

    const siteCookie = createSiteContextCookie(siteDetectionConfig.lookupCookie, cookieOptions);
    const localeCookie = createSiteContextCookie(localeDetectionConfig.lookupCookie, cookieOptions);
    // Currency is JS-readable so the client can restore the selected currency under a
    // cached app shell. Scoped to this cookie only — site/locale stay httpOnly.
    const currencyCookie = createCurrencyCookie(config.currencyCookieName ?? DEFAULT_CURRENCY_COOKIE_NAME, {
        ...cookieOptions,
        httpOnly: false,
    });

    return { ...config, siteDetectionConfig, localeDetectionConfig, siteCookie, localeCookie, currencyCookie };
}

/**
 * Serialize the `Set-Cookie` headers the middleware would write for a resolved context:
 * only cookies whose caching is enabled, whose value differs from the request's cookie,
 * and that `response` does not already set. Returns site, locale, then currency cookies.
 */
export async function serializeContextCookies(
    request: Request,
    response: Response,
    settings: SiteSettings,
    { site, locale, currency }: ResolvedSiteContext
): Promise<string[]> {
    const { shouldSetSiteCookie, shouldSetLocaleCookie, shouldSetCurrencyCookie } = await shouldSetCookies(
        request,
        response,
        settings,
        site,
        locale,
        currency
    );

    // Per-site cookie domain (commerce.sites[].cookies.domain) takes precedence over the
    // global default carried in cookieOptions.domain. Resolved at serialize time because the
    // cookie instances are created before the request's site is known. serialize() merges
    // these options over the cookie's baked-in options, so this overrides only the domain.
    // Unset → no Domain attribute (host-only scoping). A misconfigured value (wildcard/
    // separator/whitespace) also falls back to host-only rather than emit a malformed,
    // browser-rejected Set-Cookie; the template's resolveCookieDomain logs that misconfig.
    const cookieDomain = site.cookies?.domain || settings.cookieOptions?.domain;
    const domainOpt = cookieDomain && isValidCookieDomain(cookieDomain) ? { domain: cookieDomain } : {};

    const cookies = await Promise.all([
        shouldSetSiteCookie ? settings.siteCookie.serialize(site.id, { path: '/', ...domainOpt }) : null,
        shouldSetLocaleCookie ? settings.localeCookie.serialize(locale.id, { path: '/', ...domainOpt }) : null,
        shouldSetCurrencyCookie ? settings.currencyCookie.serialize(currency, { ...domainOpt }) : null,
    ]);
    return cookies.filter((cookie): cookie is string => !!cookie);
}

/**
 * Creates a site context middleware that resolves the current site from
 * the request (path, cookie, header, query, or default) and stores the
 * result in the router context.
 *
 * Does not import or read from app config context; the consumer supplies config.
 */
export function createSiteContextMiddleware(config: SiteConfig): MiddlewareFunction<Response> {
    const { previewOptions } = config;
    const siteContextMiddleware: MiddlewareFunction<Response> = async (
        { request, context }: MiddlewareArgs,
        next: () => Promise<Response>
    ): Promise<Response> => {
        // Preview runs inside the Page Designer iframe, so its site-context cookies
        // need cross-site attributes. Create cookie instances per request so preview
        // policy cannot leak through this middleware's shared configuration.
        const { modeDetection } = config;
        const isPageDesignerRequest = modeDetection
            ? modeDetection.isDesignMode || modeDetection.isPreviewMode
            : isPreviewModeActive(request) || isDesignModeActive(request);
        const cookieOptions = isPageDesignerRequest
            ? { ...config.cookieOptions, sameSite: 'none' as const, secure: true, partitioned: true }
            : config.cookieOptions;
        const settings = createSiteSettings(config, cookieOptions);

        const selected = isPageDesignerRequest ? resolvePreviewSiteLocale(request, settings, previewOptions) : null;
        const { site, locale, currency } = selected
            ? {
                  ...selected,
                  currency: await resolveCurrency(request, settings.currencyCookie, selected.site, selected.locale),
              }
            : await resolveSiteContext(request, settings);

        // Store full Site, Locale, Currency, and Cookie objects in context
        context.set(siteContext, {
            site,
            locale,
            currency,
            siteCookie: settings.siteCookie,
            localeCookie: settings.localeCookie,
            currencyCookie: settings.currencyCookie,
        });

        // Store locale in a WeakMap so i18next's findLocale can access it
        // This is necessary because findLocale only receives Request and cannot access the router context
        requestToLocaleMap.set(request, locale.id);

        const previewRedirect = selected && previewOptions && createPreviewRedirect(previewOptions, site, locale);
        // Redirects (the preview handoff, login, logout, site switch, ...) would otherwise drop Page
        // Designer mode, and the browser or router follows them without any client code running.
        const response = preservePageDesignerRedirect(request, previewRedirect ?? (await next()));

        // Actions that change currency (or site/locale) set their cookies directly on the response;
        // serializeContextCookies skips those to avoid overriding them.
        for (const cookie of await serializeContextCookies(request, response, settings, { site, locale, currency })) {
            response.headers.append('Set-Cookie', cookie);
        }

        return response;
    };

    return siteContextMiddleware;
}

function resolvePreviewSiteLocale(
    request: Request,
    settings: SiteSettings,
    previewOptions?: PreviewOptions
): Pick<ResolvedSiteContext, 'site' | 'locale'> | null {
    if (request.method !== 'GET' || !previewOptions) {
        return null;
    }

    const url = new URL(request.url);
    const siteId = url.searchParams.get(PREVIEW_SITE_PARAM);
    if (!siteId) return null;

    const site =
        getSiteFromIdOrAlias(siteId, settings.sites) ?? getSiteFromIdOrAlias(settings.defaultSiteId, settings.sites);
    if (!site) return null;

    // Preview should always load the site's configured default locale.
    const locale = getLocaleFromIdOrAlias(site.defaultLocale, site.supportedLocales);
    return locale ? { site, locale } : null;
}

function createPreviewRedirect(previewOptions: PreviewOptions, site: Site, locale: Locale): Response | null {
    if (previewOptions.urlConfig?.search) {
        const searchConfig = parseSearchConfig(previewOptions.urlConfig.search);
        if (PREVIEW_SITE_PARAM in searchConfig) {
            throw new Error(`${PREVIEW_SITE_PARAM} is reserved for the initial storefront preview handoff.`);
        }
        // Configured values would shadow the Page Designer mode and token added to the redirect.
        const reserved = [PD_MODE_QUERY_PARAM, PD_MODE_TRANSPORT_PARAM, PD_TOKEN_QUERY_PARAM];
        if (reserved.some((key) => key in searchConfig)) {
            throw new Error(
                `${reserved.join(', ')} are reserved for storefront preview and cannot be configured in previewOptions.urlConfig.search.`
            );
        }
    }

    // Initial handoff only: drop the incoming query. The caller adds Page Designer mode and token
    // back onto the redirect.
    const target = buildUrl({
        to: '/',
        urlConfig: previewOptions.urlConfig,
        params: { siteId: site.alias ?? site.id, localeId: locale.alias ?? locale.id },
    });
    const basePath = !previewOptions.basePath || previewOptions.basePath === '/' ? '' : previewOptions.basePath;
    return new Response(null, { status: 302, headers: { Location: `${basePath}${target}` } });
}
