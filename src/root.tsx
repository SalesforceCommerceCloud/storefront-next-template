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
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { isStoreCartReviewEnabled } from '@/lib/shopper-context/store-change-policy';
import { type PropsWithChildren, Suspense, lazy, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

// React Router
import {
    type DataStrategyResult,
    isRouteErrorResponse,
    Links,
    Meta,
    type MetaDescriptor,
    type MiddlewareFunction,
    Navigate,
    Outlet,
    Scripts,
    ScrollRestoration,
    useLocation,
    useHref,
    useRevalidator,
    useRouteLoaderData,
} from 'react-router';
import type { Route } from './+types/root';
import { routes, resourceRoutes } from '@/route-paths';

// Third-party libraries
import { createInstance, type i18n } from 'i18next';
import { I18nextProvider, useTranslation, initReactI18next } from 'react-i18next';
import { createStorefrontStylesheetLink } from '@salesforce/storefront-next-runtime/design/react/preload';
import { isDesignModeActive, isPreviewModeActive } from '@salesforce/storefront-next-runtime/design/mode';
import { dataStoreMiddlewareLazy, sitesMiddlewareLazy } from '@salesforce/storefront-next-runtime/data-store';
import { shopperConfigurationsLoaderMiddleware } from '@/middlewares/shopper-configurations-loader.server';
import {
    buildUrl,
    SiteProvider,
    siteContext,
    type Site,
    type Locale,
} from '@salesforce/storefront-next-runtime/site-context';

// Middlewares
import authMiddlewareServer, { getAuth as getAuthServer } from '@/middlewares/auth.server';
import {
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    COOKIE_AUTH_RECOVERY_GUARD,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    getAuthRecoveryStage,
    getPublicSessionData,
} from '@/middlewares/auth.utils';
import { trustedAgentContext } from '@/lib/auth/trusted-agent/session.server';
import createBasketMiddleware, { basketResourceContext } from '@/middlewares/basket.server';
import type { BasketSnapshot } from '@/lib/basket/cookie';
import { sharePreviewMiddleware } from '@/middlewares/share-preview.server';
import { isPreviewActive, getPreviewExpiry } from '@salesforce/storefront-next-runtime/share-preview';
import shopperContextMiddlewareServer from '@/middlewares/shopper-context.server';
import { userTypeHintMiddleware } from '@/middlewares/user-type-hint.server';
import { wishlistSessionMiddleware } from '@/middlewares/wishlist-session.server';
import legacyRoutesMiddlewareClient from '@/middlewares/legacy-routes.client';
import {
    performanceMetricsMiddlewareClient,
    performanceMetricsMiddlewareServer,
} from '@/middlewares/performance-metrics';
import { appConfigMiddlewareServer } from '@/middlewares/app-config.server';
import { appConfigMiddlewareClient } from '@/middlewares/app-config.client';
import { ConfigProvider, getConfig, clientAppConfigContext } from '@salesforce/storefront-next-runtime/config';
import type { ClientAppConfig } from '@/lib/app-config-client';
import { siteContextMiddleware } from '@/middlewares/site-context.server';
import { sitesConfigMiddleware } from '@/middlewares/sites-config.server';
import { i18nextMiddleware } from '@/middlewares/i18next.server';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import {
    selectedStoreMiddleware,
    homeStorePromptDismissedContext,
} from '@/extensions/store-locator/middlewares/selected-store.server';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { correlationMiddleware } from '@/middlewares/correlation.server';
import { requestOriginMiddleware } from '@/middlewares/request-origin';
import { getAppOrigin } from '@/lib/origin';
import { loggingMiddleware } from '@/middlewares/logging.server';
import { pageDesignerResolutionMiddleware } from '@/middlewares/page-designer-content-resolution.server';
import { attributionForwardingMiddleware } from '@/middlewares/attribution-forwarding.server';
import { siteUrlConfigMiddleware } from '@/middlewares/site-url-config.server';
import { modeDetectionMiddlewareServer, modeDetectionMiddlewareClient } from '@/middlewares/mode-detection';
import { maintenanceMiddleware } from '@/middlewares/maintenance.server';
import { securityHeadersMiddleware } from '@/middlewares/security-headers.server';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import graphqlGuardMiddleware from '@/extensions/graphql-transport-http/lib/graphql-guard.server';
import { getSecurityNonce } from '@salesforce/storefront-next-runtime/security';
import { useSecurityNonceFromContext } from '@salesforce/storefront-next-runtime/security/react';
import { errorCacheControlMiddleware } from '@/middlewares/error-cache-control.server';
import { authPrivacyMiddleware } from '@/middlewares/auth-privacy.server';

// Components
import { CartMutationToastWatcher } from '@/components/cart/cart-mutation-toast-watcher';
import TrustedAgentBanner, {
    AuthFailureObserver,
    AuthRecoveryCard,
    AuthRecoveryView,
} from '@/components/trusted-agent/banner';
import { getAuthRecovery, getServerAuthRecovery, subscribeAuthRecovery } from '@/lib/auth/recovery';
import { BasketHandoffWarning } from '@/components/cart/basket-handoff-warning';

// Providers
import AuthProvider from '@/providers/auth';
import { TrackingConsentProvider } from '@/providers/tracking-consent';
import BasketProvider, { BasketCookieReconciler } from '@/providers/basket';
import { HybridBasketReconciler } from '@/hooks/use-hybrid-basket-refresh';
import { ComposeProviders } from '@/providers/compose-providers';
import { CorrelationProvider } from '@/providers/correlation';
import { PasskeyRegistrationProvider } from '@/providers/passkey-registration';
import { correlationContext } from '@/lib/correlation';

// Components
import { AppToaster } from '@/components/toast';
import { TrackingConsentBanner } from '@/components/tracking-consent-banner';
import CimulateAgent, { isCimulateEnabled, resolveShopperAgentConfig } from '@/components/cimulate';

// Hooks
import { useExecutePendingAction } from '@/hooks/use-execute-pending-action';
import { applyAttribution, useAttribution } from '@/hooks/use-attribution';
import { useTrackingConsent } from '@/hooks/use-tracking-consent';
import { useHistoryCacheInvalidation } from '@/hooks/use-history-cache-invalidation';

// Lib/Utils
import type { PublicSessionData } from '@/lib/api/types';
import { useCurrency } from '@/lib/currency/use-currency';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { EngagementConsentObserver } from '@/analytics/engagement-consent-observer';
import { PageViewTracker } from '@/analytics/page-view-tracker';
import { buildSeoMetaDescriptors } from '@/utils/seo';
import { PageJsonLdHead } from '@/components/seo-meta/page-json-ld-head';

// Assets
import favicon from '/favicon.ico';

// Fonts
import { primaryFont } from '@/lib/fonts';

// Styles
import { PageDesignerRoot } from '@/page-designer-init';
import appStylesHref from '@/theme/index.css?url';

// Extensions
import { UITargetProviders } from '@/targets/ui-target-providers';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { storeSelectionMiddleware, shoppingContext } from '@/extensions/store-locator/lib/store-selection.server';
import { toPublicShoppingContext, type PublicShoppingContext } from '@/extensions/store-locator/lib/public-selection';
import StoreLocatorProvider, { type SelectedStoreResolution } from '@/extensions/store-locator/providers/store-locator';
import { resolveSelectedStore } from '@/extensions/store-locator/lib/resolve-selected-store.server';
import { STORE_RECOVER_COOKIE } from '@/extensions/store-locator/lib/late-auth-recovery';
import { getCookieNameWithSiteId, parseAllCookies } from '@/lib/cookie-utils.server';
import {
    getContextReadiness,
    toPublicContextReadiness,
    type PublicContextReadiness,
} from '@/lib/auth/context-readiness.server';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { type Maintenance, maintenanceContext } from '@/lib/maintenance';

// Layout Components - logo for error page. Imported via `@/...` so different
// logo implementations (raster, inline-SVG, etc.) can be provided per brand.
import Logo from '@/components/logo';
import { SkipLink } from '@/components/skip-link';

const PasskeyRegistrationTrigger = lazy(() => import('@/components/passkey-registration-trigger'));

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
// Only fetched when a page renders degraded, so the common path ships none of the banner.
const ContextDegradedBanner = lazy(() => import('@/extensions/store-locator/components/context-degraded-banner'));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

const SharePreviewBanner = lazy(() => import('@/components/share-preview-banner'));

export const links: Route.LinksFunction = () => {
    return [
        // Preload critical fonts
        { rel: 'preload', href: primaryFont, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
        { rel: 'preload', href: appStylesHref, as: 'style' },
        createStorefrontStylesheetLink(appStylesHref),
    ];
};

/** Error statuses that mean the URL itself should not be indexed. */
const NOINDEX_ERROR_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);

export const meta: Route.MetaFunction = ({ loaderData, error }) => {
    // A missing, forbidden or gone URL must not be indexed or advertise itself as canonical, so these
    // errors drop the request-derived canonical/hreflang tags. Transient statuses (401, 429) and 5xx keep
    // the default metadata: a rate limit, expired session or outage shouldn't tell crawlers to deindex the page.
    if (isRouteErrorResponse(error) && NOINDEX_ERROR_STATUSES.has(error.status)) {
        return [{ name: 'robots', content: 'noindex,nofollow' }];
    }
    return loaderData?.seoMeta ?? [];
};

export const middleware: MiddlewareFunction<Response>[] = [
    authPrivacyMiddleware,
    correlationMiddleware,
    errorCacheControlMiddleware,
    requestOriginMiddleware,
    loggingMiddleware,
    modeDetectionMiddlewareServer,
    appConfigMiddlewareServer,
    securityHeadersMiddleware,
    // @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    graphqlGuardMiddleware,
    // Registers the lazy DAL sites loader, then (behind commerce.sitesFromDal) rewrites
    // commerce.sites before siteContextMiddleware reads it. Both must run after appConfig
    // populates the config contexts and before siteContextMiddleware resolves the site.
    sitesMiddlewareLazy,
    sitesConfigMiddleware,
    siteContextMiddleware, // Must run after appConfig, before i18next and currency
    ...dataStoreMiddlewareLazy,
    shopperConfigurationsLoaderMiddleware, // Fallback source for dataStoreMiddlewareLazy preferences off Managed Runtime
    siteUrlConfigMiddleware, // Must run after siteContextMiddleware (entry key uses site id)
    i18nextMiddleware,
    pageDesignerResolutionMiddleware,
    // Registers a SCAPI forward of the client-written `dw_attribution` cookie onto the outbound
    // createOrder call (W-23493124). Order-independent — the factory reads the value off the
    // inbound request and closes over it; it depends on no other middleware's context.
    attributionForwardingMiddleware,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    selectedStoreMiddleware,
    performanceMetricsMiddlewareServer,
    maintenanceMiddleware,
    authMiddlewareServer,
    sharePreviewMiddleware,
    shopperContextMiddlewareServer,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    storeSelectionMiddleware,
    createBasketMiddleware(),
    // Must run after authMiddlewareServer (reads the final session userType). Writes the JS-readable
    // `__sfdc_usertype` hint in its response phase so AuthProvider can restore the header auth state
    // under a cached app shell. Writes only the userType hint — never the httpOnly token cookies.
    userTypeHintMiddleware,
    wishlistSessionMiddleware,
];

export const clientMiddleware: MiddlewareFunction<Record<string, DataStrategyResult>>[] = [
    // Client middleware functions have varying return types, but React Router expects Record<string, DataStrategyResult>
    // We cast through unknown to avoid type errors while maintaining runtime correctness
    appConfigMiddlewareClient as unknown as MiddlewareFunction<Record<string, DataStrategyResult>>, // Must run first to set config in context
    modeDetectionMiddlewareClient,
    legacyRoutesMiddlewareClient as unknown as MiddlewareFunction<Record<string, DataStrategyResult>>, // Checks hybrid.enabled, needs config from context
    performanceMetricsMiddlewareClient as unknown as MiddlewareFunction<Record<string, DataStrategyResult>>,
];

// Client-side i18next instance. Hydration is deferred until its initial-language
// namespaces have loaded — see `entry.client.tsx` / `whenI18nReady()` — so the
// first client render matches the server-rendered translated HTML (no hydration
// mismatch) without inlining the translation bundle into the document.
import { i18nextOnClient } from '@/i18n-client-init';

export { shouldRevalidate } from '@/lib/revalidation/routes/root';

export const loader = async ({
    context,
    request,
}: Route.LoaderArgs): Promise<{
    // Public auth data - only non-sensitive fields, safe to serialize
    clientAuth: PublicSessionData;
    // Client-safe view: extractClientConfig strips app.serverExtension before this loader
    // returns, since React Router serializes the loader return into the SSR hydration
    // payload and reaches the browser. Server-only reads of those values still go through
    // getConfig(context).serverExtension, which reads from appConfigContext (set by
    // appConfigMiddlewareServer with the full AppConfig), not the loader return.
    appConfig: ClientAppConfig;
    basketSnapshot: BasketSnapshot | null;
    maintenance: Maintenance;
    locale: Locale;
    site: Site;
    currency: string;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    shoppingContext: PublicShoppingContext | null;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    selectedStoreResolution: Promise<SelectedStoreResolution>;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    homeStorePromptDismissed: boolean;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    contextReadiness: PublicContextReadiness;
    correlationId: string;
    isSharePreviewActive: boolean;
    sharePreviewExpiry: number | undefined;
    pageDesignerMode: 'EDIT' | 'PREVIEW' | undefined;
    // Pre-computed in the loader (server-only) so seo.ts stays out of the client bundle
    seoMeta: MetaDescriptor[];
    // Return as function to prevent i18next instance serialization
    getI18next: () => i18n;
    // Serialized error namespace for the active locale — used by ErrorBoundary on SSR/hydration
    errorTranslations: Record<string, unknown>;
    // CSP nonce for inline scripts; null when security headers middleware is disabled
    nonce: string | null;
    agentLifecycle?: boolean;
}> => {
    const session = getAuthServer(context);

    const appConfig = getConfig(context);

    // On the server side, our middleware stores the translations in this i18next object
    // so we'll need to be careful not to accidentally serialize this object (to avoid bloating the html).
    const { i18next } = getTranslation(context);

    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const selectedStoreResolution = resolveSelectedStore(context).then(({ selectedStoreInfo, error, authError }) => ({
        selectedStoreInfo,
        error,
        authError,
    }));
    // One-shot client retry after a late 401: await the read so the auth middleware sees the 401 before the
    // response head is sent and can refresh. Skipped while a recovery guard is present (further 401s escalate or throw instead of retrying).
    const cookies = parseAllCookies(request.headers.get('cookie'));
    // The auth middleware namespaces its guard cookie by site, so read it under the same name.
    const recoveryStage = getAuthRecoveryStage(cookies[getCookieNameWithSiteId(COOKIE_AUTH_RECOVERY_GUARD, context)]);
    // The recover flag is namespaced by site too, so a flag set for another site on this host is ignored.
    if (cookies[getCookieNameWithSiteId(STORE_RECOVER_COOKIE, context)] && recoveryStage === 0)
        await selectedStoreResolution;
    const homeStorePromptDismissed = context.get(homeStorePromptDismissedContext) ?? false;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // Get resolved site, locale, and currency from site context middleware
    const siteCtx = context.get(siteContext);
    if (!siteCtx) {
        throw new Error('Site context not found. Ensure siteContextMiddleware runs before loaders.');
    }
    const { locale, site, currency } = siteCtx;

    // Load the application basket provider with the basket snapshot. We are actively not loading the basket, as
    // we want to lazy load the basket when the basket is needed. This prevents low-engagement users from causing
    // unnecessary resource usage in the form of basket creations.
    const basketSnapshot = context.get(basketResourceContext)?.snapshot ?? null;

    // Get correlation ID from middleware for request tracing
    const correlationId = context.get(correlationContext);

    // Get maintenance data from middleware
    const maintenance = context.get(maintenanceContext);

    // Extract only non-sensitive fields for client - tokens stay server-side only
    const clientAuth = getPublicSessionData(session);

    const requestUrl = new URL(request.url);
    const agentLifecycle = context.get(trustedAgentContext)?.lifecycleRoute ?? false;

    const seoMeta = agentLifecycle
        ? []
        : buildSeoMetaDescriptors({
              site,
              appConfig,
              // Use the resolved public origin (custom domain on MRT) rather than
              // requestUrl.origin (lambda-internal hostname on hybrid deployments)
              // so canonical/hreflang URLs match what the customer is actually browsing.
              origin: getAppOrigin(context),
              locale,
              location: { pathname: requestUrl.pathname, search: requestUrl.search },
          });

    // CSP nonce produced by securityHeadersMiddleware; null when middleware is disabled.
    const nonce = getSecurityNonce(context);

    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    const publicShoppingContext = toPublicShoppingContext(context.get(shoppingContext));

    return {
        // Read the precomputed client view from the context — `appConfigMiddlewareServer`
        // strips server-only namespaces once at module init and stashes the result, so this
        // is a zero-cost lookup, not a per-request allocation. The loader return is
        // serialized by React Router into the SSR hydration payload and reaches the browser
        // unconditionally; server-side reads of the stripped namespaces stay available
        // through getConfig(context), which reads the unstripped appConfigContext.
        appConfig: context.get(clientAppConfigContext) as ClientAppConfig,
        basketSnapshot,
        locale,
        site,
        currency,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        shoppingContext: publicShoppingContext,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        selectedStoreResolution,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        homeStorePromptDismissed,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        contextReadiness: toPublicContextReadiness(getContextReadiness(context)),
        correlationId,
        isSharePreviewActive: appConfig.features.sharePreview.enabled && isPreviewActive(request),
        sharePreviewExpiry: appConfig.features.sharePreview.enabled ? getPreviewExpiry(request) : undefined,
        maintenance,
        clientAuth,
        seoMeta,
        getI18next: () => i18next,
        errorTranslations: (i18next.getResourceBundle(i18next.language, 'routeError') as Record<string, unknown>) ?? {},
        pageDesignerMode: isDesignModeActive(request) ? 'EDIT' : isPreviewModeActive(request) ? 'PREVIEW' : undefined,
        nonce,
        ...(agentLifecycle && { agentLifecycle: true }),
    };
};

// This creates a union type where properties unique to either loader are optional
// Properties present in both loaders remain required
type ServerLoaderData = Awaited<ReturnType<typeof loader>>;
type LoaderData = ServerLoaderData;

// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
const LazyCartSlotOwner = lazy(() => import('@/extensions/delivery-slots/components/cart-slot-owner'));
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

export function Layout({ children }: PropsWithChildren) {
    useEffect(() => {
        // Remove the value written by older checkout registrations after an upgrade.
        try {
            sessionStorage.removeItem('checkoutRegistrationTokens');
        } catch {
            // Storage can be unavailable in restricted browser contexts.
        }
    }, []);
    const data = useRouteLoaderData<LoaderData>('root');
    // The root loader already strips server-only namespaces (app.serverExtension) from
    // `appConfig` before returning it, so window.__APP_CONFIG__ inherits the same clean
    // shape \u2014 the loader return is the single source of truth for the client view, since
    // React Router serializes that return into the SSR hydration payload regardless of
    // what the inline window.__APP_CONFIG__ script contains.
    const appConfig = data?.appConfig;
    const appConfigScript = appConfig
        ? `window.__APP_CONFIG__ = ${JSON.stringify(appConfig)
              .replace(/</g, '\\u003c')
              .replace(/>/g, '\\u003e')
              .replace(/&/g, '\\u0026')
              .replace(/\u2028/g, '\\u2028')
              .replace(/\u2029/g, '\\u2029')};`
        : '';

    // React 19 omits the attribute when the value is undefined, so coerce null/missing to undefined.
    // Falls back to the NonceContext so the error path (root loader threw → no
    // loader data) still gets a valid nonce on its inline scripts. The middleware
    // sets `securityContext` *before* `next()`, and `entry.server.tsx` wraps
    // the SSR tree with <NonceContext.Provider>, so the context is populated
    // even when the loader fails.
    const nonceFromContext = useSecurityNonceFromContext();
    const nonce = data?.nonce ?? nonceFromContext ?? undefined;

    const i18next = typeof window === 'undefined' ? data?.getI18next?.() : i18nextOnClient;
    const lang = i18next?.language ?? 'en';
    const dir = i18next?.dir(lang) ?? 'ltr';

    return (
        <html lang={lang} dir={dir}>
            <head>
                <meta charSet="utf-8" />
                <link rel="icon" type="image/x-icon" href={favicon} />
                {appConfig?.links?.preconnect?.map((origin: string) => (
                    <link key={origin} rel="preconnect" href={origin} />
                ))}
                {appConfig?.links?.prefetchDns?.map((origin: string) => (
                    <link key={origin} rel="dns-prefetch" href={origin} />
                ))}
                {appConfig?.links?.prefetch?.map((href: string) => (
                    <link key={href} rel="prefetch" href={href} />
                ))}
                <script
                    nonce={nonce}
                    // Browsers strip the `nonce` content attribute from the DOM after
                    // applying CSP (so scripts can't read each other's nonce), leaving
                    // `nonce=""` in the client DOM while the server rendered the real
                    // value. On this hand-written inline script that surfaces as a
                    // hydration attribute mismatch. React's own <Scripts>/<ScrollRestoration>
                    // handle this internally; here we suppress the warning for the same
                    // browser behavior. The CSP nonce itself still applies correctly.
                    //
                    // Note: this also suppresses any server/client divergence of the
                    // __APP_CONFIG__ body, not just the nonce attribute. Safe today
                    // because appConfig is server-rendered and never mutated on the
                    // client. If client-side config mutation is ever introduced, revisit
                    // this — a real config mismatch would be silently hidden here.
                    suppressHydrationWarning
                    dangerouslySetInnerHTML={{
                        __html: `
                        ${appConfigScript}
                    `,
                    }}
                />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <Meta />
                <PageJsonLdHead nonce={nonce} />
                <Links />
            </head>
            <body className="antialiased flex flex-col min-h-screen">
                <AuthProvider
                    value={data?.clientAuth}
                    siteId={data?.site?.id}
                    clientContextTokenEnabled={appConfig?.auth.clientContextTokenEnabled}
                    siteQueryParameter={appConfig?.siteDetectionConfig?.lookupQuerystring}
                    siteHeader={appConfig?.siteDetectionConfig?.lookupHeader}
                    analyticsIdentityUrl={
                        appConfig && data?.site && data?.locale
                            ? buildUrl({
                                  to: resourceRoutes.analyticsIdentity,
                                  urlConfig: appConfig.url,
                                  params: {
                                      siteId: data.site.alias ?? data.site.id,
                                      localeId: appConfig.localeAliasMap?.[data.locale.id] ?? data.locale.id,
                                  },
                              })
                            : undefined
                    }>
                    <TrackingConsentProvider
                        config={appConfig?.engagement.analytics.trackingConsent}
                        clientContextTokenEnabled={appConfig?.auth.clientContextTokenEnabled}
                        siteId={data?.site?.id}>
                        {children}
                    </TrackingConsentProvider>
                </AuthProvider>
                <AppToaster />
                <ScrollRestoration nonce={nonce} />
                <Scripts nonce={nonce} />
            </body>
        </html>
    );
}

/**
 * Error page content component with i18n support.
 * When called without an I18nextProvider (early error before loader ran), t falls back to
 * the key string — callers must pass translated strings directly via props in that case.
 */
function ErrorPageContent({
    status,
    details,
    stack,
    homepageUrl,
    title,
    message,
    secondaryMessage,
    statusDetails,
    goToHomepageLabel,
    allRightsReservedLabel,
    skipToMainContentLabel,
    recoveryAction,
}: {
    status: number | undefined;
    details: string | undefined;
    stack: string | undefined;
    homepageUrl: string;
    title: string;
    message?: string;
    secondaryMessage?: string;
    statusDetails?: string;
    goToHomepageLabel: string;
    allRightsReservedLabel: string;
    skipToMainContentLabel?: string;
    recoveryAction?: { action: string; label: string };
}) {
    return (
        <>
            {/* React 19 hoists this to <head>. The error page renders through Layout, but the
                root `meta` returns [] without loaderData, so <Meta/> emits no <title> on the
                error path — set one here to satisfy the document-title a11y rule. */}
            <title>{title}</title>
            <SkipLink label={skipToMainContentLabel} />
            {/* Simple Header */}
            <header className="bg-header-background text-header-foreground sticky top-0 z-50">
                <div className="section-container">
                    <div className="flex items-center gap-x-4 lg:gap-x-6 h-16">
                        <a href={homepageUrl} className="flex-shrink-0 flex items-center" data-testid="header-logo">
                            <Logo className="h-3 lg:h-4 w-auto [filter:var(--header-logo-filter)]" />
                        </a>
                    </div>
                </div>
            </header>

            {/* Main Content */}
            {/* data-testid lets E2E (a11y scan guard) detect an error-page landing — the SPA
                ErrorBoundary renders at the requested URL, so URL checks can't tell them apart. */}
            <main id="main-content" data-testid="error-page" tabIndex={-1} className="grow pt-8">
                <div className="flex items-center justify-center min-h-[60vh] px-4 py-12">
                    <div className="mx-auto max-w-3xl w-full text-center">
                        {/* Large status code */}
                        {status && <div className="text-error-status font-bold leading-none mb-8">{status}</div>}

                        <h1 className="text-4xl md:text-5xl font-bold mb-6">{title}</h1>

                        {message && <p className="text-lg text-muted-foreground mb-4 max-w-2xl mx-auto">{message}</p>}
                        {secondaryMessage && (
                            <p className="text-base text-muted-foreground mb-4 max-w-2xl mx-auto">{secondaryMessage}</p>
                        )}
                        {statusDetails && (
                            <p className="text-sm text-muted-foreground mb-12 max-w-2xl mx-auto opacity-50">
                                {statusDetails}
                            </p>
                        )}

                        {/* For non-route errors: show technical details */}
                        {!status && details && (
                            <p className="text-lg text-muted-foreground mb-12 max-w-2xl mx-auto">Error: {details}</p>
                        )}

                        {/* Back to home button */}
                        <div>
                            <a
                                href={homepageUrl}
                                className="inline-block bg-primary px-12 py-3 text-base font-semibold text-primary-foreground no-underline transition-colors hover:bg-primary/90">
                                {goToHomepageLabel}
                            </a>
                            {recoveryAction && (
                                // Keep sign-out usable on an early error before hydration or loader providers.
                                <form method="post" action={recoveryAction.action} className="mt-4">
                                    <button type="submit" className="underline underline-offset-4">
                                        {recoveryAction.label}
                                    </button>
                                </form>
                            )}
                        </div>

                        {/* Stack trace (only in dev mode with stack) */}
                        {stack && (
                            <div className="mt-16 border border-border bg-muted/30 text-left">
                                <div className="flex items-center px-4 py-3 border-b border-border">
                                    <h2 id="stack-trace-heading" className="text-sm font-semibold text-foreground">
                                        Stack Trace
                                    </h2>
                                </div>
                                {/* tabIndex=0 makes the scrollable block keyboard-reachable so
                                    keyboard-only users can scroll it (scrollable-region-focusable
                                    a11y rule); aria-labelledby names the region via the heading above. */}
                                <pre
                                    aria-labelledby="stack-trace-heading"
                                    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- intentional tab stop so keyboard users can scroll the overflowing stack trace
                                    tabIndex={0}
                                    className="p-4 overflow-auto max-h-80 text-xs leading-relaxed text-foreground/90 font-mono">
                                    <code>{stack}</code>
                                </pre>
                                <div className="px-4 py-3 border-t border-border">
                                    <p className="text-xs text-muted-foreground">
                                        Stack traces are shown in development only.
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </main>

            {/* Simple Footer */}
            <footer className="mt-auto bg-background border-t border-border">
                <div className="mx-auto max-w-7xl section-container py-8">
                    <p className="text-center text-sm text-muted-foreground">
                        © {new Date().getFullYear()} {allRightsReservedLabel}
                    </p>
                </div>
            </footer>
        </>
    );
}

/**
 * Renders the error page using translations from the root loader payload.
 * Requires an I18nextProvider wrapping it.
 */
function TranslatedErrorPageContent({
    status,
    details,
    stack,
    homepageUrl,
}: {
    status: number | undefined;
    details: string | undefined;
    stack: string | undefined;
    homepageUrl: string;
}) {
    const { t } = useTranslation('routeError');

    let title: string;
    let message: string | undefined;
    let secondaryMessage: string | undefined;
    let statusDetails: string | undefined;

    if (status === 404) {
        title = t('404.title');
        message = t('404.message');
        secondaryMessage = t('404.secondaryMessage');
        statusDetails = t('404.details');
    } else if (status === 403) {
        title = t('403.title');
        message = t('403.message');
        secondaryMessage = t('403.secondaryMessage');
    } else if (status === 500) {
        title = t('500.title');
        message = t('500.message');
        secondaryMessage = t('500.secondaryMessage');
    } else {
        title = t('defaultTitle');
    }

    return (
        <ErrorPageContent
            status={status}
            details={details}
            stack={stack}
            homepageUrl={homepageUrl}
            title={title}
            message={message}
            secondaryMessage={secondaryMessage}
            statusDetails={statusDetails}
            goToHomepageLabel={t('goToHomepage')}
            allRightsReservedLabel={t('allRightsReserved')}
        />
    );
}

/**
 * Renders in place of `App`, so it mounts Page Designer itself. Inside Page Designer, the error page's
 * plain links (home button, logo) then keep the mode; without it they load a page the frame can't show.
 */
export function ErrorBoundary({ error }: { error: unknown }) {
    const rootData = useRouteLoaderData<typeof loader>('root');
    return (
        <PageDesignerRoot mode={rootData?.pageDesignerMode}>
            <RootErrorContent error={error} />
        </PageDesignerRoot>
    );
}

function RootErrorContent({ error }: { error: unknown }) {
    // All hooks must be called unconditionally before any early returns.
    const rootData = useRouteLoaderData<typeof loader>('root');
    const authRecovery = useSyncExternalStore(subscribeAuthRecovery, getAuthRecovery, getServerAuthRecovery);
    const deploymentHomepageUrl = useHref('/');
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    const deploymentCartUrl = useHref(routes.cart);
    const { trackingConsent } = useTrackingConsent();

    const language =
        (typeof window !== 'undefined' && i18nextOnClient ? i18nextOnClient.language : undefined) ||
        (typeof document !== 'undefined' ? document.documentElement.lang : undefined) ||
        rootData?.locale?.id ||
        'en';

    const errorTranslations = rootData?.errorTranslations;
    const fallbackLng = rootData?.appConfig.i18n.fallbackLng ?? 'en';

    // Only created when errorTranslations is available (root loader ran).
    // When the loader did not run (e.g. middleware crash), errorTranslations is undefined and we
    // skip i18next entirely — rendering hardcoded English strings directly avoids any static import
    // of locale JSON that would cause Vite to bundle/preload locale chunks on every page.
    const i18nextInstance = useMemo(() => {
        if (!errorTranslations || Object.keys(errorTranslations).length === 0) return null;
        const resources: Record<string, { routeError: Record<string, unknown> }> = {
            [fallbackLng]: { routeError: errorTranslations },
            [language]: { routeError: errorTranslations },
        };
        const instance = createInstance();
        void instance.use(initReactI18next).init({
            lng: language,
            fallbackLng,
            resources,
            interpolation: { escapeValue: false },
            initAsync: false,
        });
        return instance;
    }, [language, errorTranslations, fallbackLng]);

    const homepageUrl = rootData?.site
        ? buildUrl({
              to: '/',
              urlConfig: rootData.appConfig.url,
              params: {
                  siteId: rootData.site.alias ?? rootData.site.id,
                  localeId: rootData.appConfig.localeAliasMap?.[rootData.locale.id] ?? rootData.locale.id,
              },
          })
        : deploymentHomepageUrl;

    // Capture first-touch `dw_attribution` here too (W-23493124). A campaign link that lands
    // directly on a 404/route error renders this ErrorBoundary instead of App, so the App-tree
    // `AttributionCapture` never mounts and first touch would be lost for that landing. The effect
    // is browser-only (never runs during SSR), and `applyAttribution` is fail-open, so it cannot
    // destabilize the error page. ErrorBoundary has no Site/Config providers, so resolve the cookie
    // domain from loader data with the same per-site-over-global precedence `useAttribution` uses;
    // effective local denial takes precedence, with the raw DNT cookie retained as a fallback.
    const attributionCookieDomain = rootData?.site?.cookies?.domain || rootData?.appConfig?.cookies?.domain;
    useEffect(() => {
        if (
            rootData?.agentLifecycle ||
            rootData?.clientAuth?.authMode === 'trusted-agent' ||
            /\/login\/agent(?:\/(authorize|callback|complete))?\/?$/.test(window.location.pathname)
        )
            return;
        applyAttribution(attributionCookieDomain, trackingConsent);
    }, [attributionCookieDomain, rootData?.agentLifecycle, rootData?.clientAuth?.authMode, trackingConsent]);

    if (
        authRecovery &&
        (!authRecovery.contextVersion ||
            !rootData?.clientAuth?.authContextVersion ||
            authRecovery.contextVersion === rootData.clientAuth.authContextVersion)
    ) {
        return i18nextInstance ? (
            <I18nextProvider i18n={i18nextInstance}>
                <AuthRecoveryView destination={authRecovery.url} />
            </I18nextProvider>
        ) : (
            // Without root loader data there are no translations, but the page is still a normal storefront
            // document, so it must use the same styled card rather than bare elements.
            <AuthRecoveryCard
                destination={authRecovery.url}
                title="Session update required"
                message="Your session needs authorization or has changed. Continue to review the current context. Your last action will not be resubmitted."
                continueLabel="Continue"
            />
        );
    }
    // Redirect maintenance errors before rendering.
    if (error && error.toString().includes('MAINTENANCE_ERROR')) {
        return <Navigate to={routes.maintenance} replace />;
    }

    let status: number | undefined;
    let details: string | undefined;
    let stack: string | undefined;

    if (isRouteErrorResponse(error)) {
        status = error.status;
        details = error.statusText;
    } else if (error instanceof Error) {
        details = error.message;
        // Stack traces are development-only. Source maps are emitted for every build, so a
        // production stack can expose source paths and server internals to shoppers.
        if (import.meta.env.DEV) {
            stack = error.stack;
        }
    } else if (typeof error === 'string' && import.meta.env.DEV) {
        // Thrown strings are not sanitized by React Router, so they can carry server internals.
        // Show them in development only; production falls back to the generic message.
        details = error;
    }

    // Recovery destinations come from server context, never the failed callback
    // URL: retry must not exchange an already-consumed token/code or repeat a POST.
    const failureData = isRouteErrorResponse(error) ? error.data : undefined;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    if (
        ['STORE_CART_REVIEW_REQUIRED', 'STORE_CART_STALE', 'STORE_CART_UNVERIFIED', 'STORE_CART_NO_BASKET'].includes(
            failureData?.code
        )
    ) {
        const translate = (key: string, fallback: string) =>
            i18nextInstance?.t(key, { ns: 'routeError', defaultValue: fallback }) ?? fallback;
        const cartUrl = rootData?.site
            ? buildUrl({
                  to: routes.cart,
                  urlConfig: rootData.appConfig.url,
                  params: {
                      siteId: rootData.site.alias ?? rootData.site.id,
                      localeId: rootData.appConfig.localeAliasMap?.[rootData.locale.id] ?? rootData.locale.id,
                  },
              })
            : deploymentCartUrl;
        return (
            <ErrorPageContent
                status={status}
                details={undefined}
                stack={undefined}
                homepageUrl={cartUrl}
                title={translate('storeCartReview.title', 'Review your cart before checkout')}
                message={translate(
                    'storeCartReview.message',
                    'Some items need attention or could not be verified for your selected store. Return to your cart to review them before paying.'
                )}
                goToHomepageLabel={translate('storeCartReview.returnToCart', 'Return to cart')}
                allRightsReservedLabel={translate('allRightsReserved', 'All rights reserved.')}
                skipToMainContentLabel={translate('storeCartReview.skipToContent', 'Skip to main content')}
            />
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    const recovery = failureData?.recovery;
    const internalPath = (value: unknown): value is string =>
        typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !/[\\\r\n]/.test(value);
    if (recovery && internalPath(recovery.retryUrl) && internalPath(recovery.logoutAction)) {
        const confirmation = failureData.code === 'STORE_CHANGE_CONFIRMATION_REQUIRED';
        const translate = (key: string, fallback: string) =>
            i18nextInstance?.t(key, { ns: 'routeError', defaultValue: fallback }) ?? fallback;
        return (
            <ErrorPageContent
                status={status}
                details={undefined}
                stack={undefined}
                homepageUrl={recovery.retryUrl}
                title={
                    confirmation
                        ? translate('commerceContext.confirmationTitle', 'Store confirmation required')
                        : translate('commerceContext.unavailableTitle', 'Your shopping session needs attention')
                }
                message={
                    confirmation
                        ? translate(
                              'commerceContext.confirmationMessage',
                              'Your current store and basket are unchanged. A store change needs confirmation before you can continue.'
                          )
                        : translate(
                              'commerceContext.unavailableMessage',
                              'We couldn’t finish preparing your shopping session. You can retry without signing in again.'
                          )
                }
                secondaryMessage={translate(
                    'commerceContext.signOutMessage',
                    'You can sign out to continue as a guest. Signing out clears your current basket.'
                )}
                goToHomepageLabel={translate('commerceContext.retry', 'Try again')}
                recoveryAction={{
                    action: recovery.logoutAction,
                    label: translate('commerceContext.signOut', 'Sign out'),
                }}
                allRightsReservedLabel={translate('allRightsReserved', 'All rights reserved.')}
                skipToMainContentLabel="Skip to main content"
            />
        );
    }

    // Root loader ran — render with active locale translations.
    if (i18nextInstance) {
        return (
            <I18nextProvider i18n={i18nextInstance}>
                <TranslatedErrorPageContent status={status} details={details} stack={stack} homepageUrl={homepageUrl} />
            </I18nextProvider>
        );
    }

    // Root loader did not run (e.g. middleware crash before loader executed).
    // No locale context available — render hardcoded English strings with no i18next dependency.
    const englishContent = {
        404: { title: 'Page not found', message: 'The requested page could not be found.' },
        403: { title: 'Access restricted', message: "You don't have permission to view this page." },
        500: { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again later.' },
    };
    const fallbackContent =
        status && status in englishContent
            ? englishContent[status as keyof typeof englishContent]
            : { title: 'Something went wrong', message: undefined };

    return (
        <ErrorPageContent
            status={status}
            details={details}
            stack={stack}
            homepageUrl={homepageUrl}
            title={fallbackContent.title}
            message={fallbackContent.message}
            goToHomepageLabel="Go to Homepage"
            allRightsReservedLabel="All rights reserved."
            skipToMainContentLabel="Skip to main content"
        />
    );
}

export default function App({
    loaderData: {
        clientAuth,
        basketSnapshot,
        getI18next,
        currency: loaderCurrency,
        correlationId,
        isSharePreviewActive,
        sharePreviewExpiry,
        pageDesignerMode,
        agentLifecycle = false,
        site,
        locale,
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        homeStorePromptDismissed,
        selectedStoreResolution,
        shoppingContext: committedShoppingContext,
        contextReadiness,
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    },
}: {
    loaderData: LoaderData;
}) {
    // Drops the history-cached listings when an ambient change (login, currency, ...) makes them stale.
    useHistoryCacheInvalidation();

    // Currency is always provided by loader (which reads from middleware)
    if (!loaderCurrency) {
        throw new Error('Currency is required but not provided by loader');
    }

    // Get app configuration from server loader data (initial load) or window.__APP_CONFIG__ (client nav)
    // This ensures config is read from MRT environment variables (via middleware), not baked at build time
    const serverData = useRouteLoaderData('root');
    const appConfig = serverData?.appConfig || (typeof window !== 'undefined' ? window.__APP_CONFIG__ : undefined);
    if (!appConfig) {
        throw new Error('App configuration not available - check server loader and window.__APP_CONFIG__');
    }

    // In server-only auth architecture:
    // - clientAuth contains only non-sensitive fields (userType, customerId, usid, etc.)
    // - These values are serialized directly from the server loader
    // - No client middleware or bootstrap needed - server is the single source of truth
    // - Tokens (accessToken, refreshToken) stay server-side only

    const i18next = (typeof window === 'undefined' ? getI18next?.() : i18nextOnClient) as i18n;

    // Under a cached shell the loader currency is frozen; restore from the cookie post-hydration.
    // The cookie name is bundled app config (never changes at runtime), so read it straight from
    // appConfig rather than threading it through the loader.
    const currency = useCurrency(loaderCurrency, site.supportedCurrencies, appConfig.siteContext?.currencyCookieName);

    // Memoize the providers array to prevent unnecessary remounting of providers on render
    const providers = useMemo(
        () =>
            [
                [I18nextProvider, { i18n: i18next }],
                [ConfigProvider, { config: appConfig }],
                // Site provider will contain info about site/locale/currency on single request.
                // include i18next.language since these infos tend to go together.
                // site will drive the language/locale and currency
                [SiteProvider, { site, locale, language: i18next.language, currency }],
                // Auth and tracking consent live in Layout so errors and identity changes preserve local denial.
                [CorrelationProvider, { value: correlationId }],
                // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                [
                    StoreLocatorProvider,
                    {
                        selectedStoreResolution,
                        contextRevision: committedShoppingContext?.contextRevision,
                        entryEnabled: appConfig.features.storeEntry?.enabled,
                        confirmedChangesEnabled: isStoreCartReviewEnabled(appConfig, currency),
                        preserveContextForPickupChoices:
                            appConfig.features.localInventory?.enabled === true ||
                            (appConfig.features.shopperContext.enabled &&
                                appConfig.features.shopperContext.storeSelectionEnabled === true),
                        homeStorePromptDismissed,
                        identity: JSON.stringify([
                            clientAuth?.userType,
                            clientAuth?.customerId,
                            clientAuth?.usid,
                            locale,
                            currency,
                        ]),
                    },
                ],
                // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                [BasketProvider, { snapshot: basketSnapshot }],
            ] as const,
        [
            correlationId,
            i18next,
            appConfig,
            currency,
            clientAuth,
            basketSnapshot,
            site,
            locale,
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            homeStorePromptDismissed,
            selectedStoreResolution,
            committedShoppingContext,
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        ]
    );

    const hybridEnabled = Boolean(appConfig?.hybrid?.enabled);

    const passkeyEnabled = Boolean(appConfig?.features?.passkey?.enabled);

    const shopperAgent = resolveShopperAgentConfig(appConfig);
    const shopperAgentEnabled = isCimulateEnabled(shopperAgent?.enabled);
    const assisted = clientAuth?.authMode === 'trusted-agent';
    const { pathname } = useLocation();
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const cartOwnerActive = useRef(false);
    if (pathname.replace(/\/$/, '').endsWith(routes.cart)) cartOwnerActive.current = true;
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    const shopperAgentDisabledByRoute = useMemo(() => {
        const patterns = shopperAgent?.disabledPathPatterns;
        if (!patterns || patterns.length === 0) return false;
        return patterns.some((pat: string) => {
            try {
                return new RegExp(pat).test(pathname);
            } catch {
                return false;
            }
        });
    }, [shopperAgent?.disabledPathPatterns, pathname]);

    const innerTree = (
        <UITargetProviders>
            {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
            {cartOwnerActive.current && (
                <Suspense fallback={null}>
                    <LazyCartSlotOwner />
                </Suspense>
            )}
            {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
            {isSharePreviewActive && (
                <Suspense fallback={null}>
                    <SharePreviewBanner expiry={sharePreviewExpiry} />
                </Suspense>
            )}
            {typeof window !== 'undefined' && <EngagementConsentObserver />}
            <TrustedAgentBanner />
            {/* @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR */}
            {contextReadiness?.status === 'degraded' && (
                <Suspense fallback={null}>
                    <ContextDegradedBanner />
                </Suspense>
            )}
            {/* @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR */}
            {(appConfig.features.trustedAgent?.enabled || clientAuth?.authContextVersion) && (
                <AuthFailureObserver version={clientAuth?.authContextVersion} />
            )}
            {!assisted && <AuthActionExecutor />}
            <BasketCookieReconciler />
            {hybridEnabled && <HybridBasketReconciler />}
            <CartMutationToastWatcher />
            <BasketHandoffWarning />
            {passkeyEnabled && !assisted && (
                <Suspense fallback={null}>
                    <PasskeyRegistrationTrigger />
                </Suspense>
            )}
            {hybridEnabled && <BackNavigationRevalidator />}
            <PageDesignerRoot mode={pageDesignerMode}>
                <Outlet />
            </PageDesignerRoot>
            {!assisted && <TrackingConsentBanner />}
            {!assisted && typeof window !== 'undefined' && <PageViewTracker />}
            {!assisted && typeof window !== 'undefined' && <AttributionCapture />}
        </UITargetProviders>
    );

    return (
        <ComposeProviders
            key={`${clientAuth?.authMode ?? 'shopper'}:${clientAuth?.customerId ?? 'guest'}:${clientAuth?.actingAgent?.agentId ?? ''}`}
            providers={providers}>
            {agentLifecycle ? (
                <Outlet />
            ) : passkeyEnabled ? (
                <PasskeyRegistrationProvider>{innerTree}</PasskeyRegistrationProvider>
            ) : (
                innerTree
            )}
            {!agentLifecycle && !assisted && shopperAgentEnabled && (
                <CimulateAgent cimulateConfiguration={shopperAgent} disabled={shopperAgentDisabledByRoute} />
            )}
            {!agentLifecycle && shopperAgentEnabled && shopperAgentDisabledByRoute && (
                <style>{'.commerce-client-shopper-agent{display:none !important;}'}</style>
            )}
        </ComposeProviders>
    );
}

/**
 * Component that executes pending actions after authentication
 * This runs on every route to check if there are actions queued from auth interception
 */
function AuthActionExecutor() {
    useExecutePendingAction();
    return null;
}

/**
 * Writes/clears the first-touch `dw_attribution` marketing cookie in the browser (W-23493124).
 * Client-only (mounted behind `typeof window`) — a CDN document-cache hit never runs the SSR
 * handler, so a server-written cookie would be lost on cached campaign landing pages; running in
 * the browser also lets it clear the cookie the instant a shopper opts out. See `useAttribution`.
 */
function AttributionCapture(): null {
    useAttribution();
    return null;
}

/**
 * Revalidates loader data once on back/forward (e.g. back from SFRA). Mounted only when
 * hybrid is enabled; ensures UI is fresh after a full-page redirect. No-op when hybrid is off.
 */
function BackNavigationRevalidator() {
    const revalidator = useRevalidator();
    const didRevalidateRef = useRef(false);
    useEffect(() => {
        if (didRevalidateRef.current) return;
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        if (nav?.type === 'back_forward' && revalidator.state === 'idle') {
            didRevalidateRef.current = true;
            void revalidator.revalidate();
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
}
