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
 * Template-specific configuration types.
 *
 * `AppConfig` defines the full `app` shape for this template — SCAPI credentials,
 * pages, features, engagement, etc. `Config` wraps it in `BaseConfig<AppConfig>`
 * which adds `metadata` and `runtime` sections.
 */
import type { CommerceClientTheme } from '@/types/commerce-client-theme';
import type { BaseConfig, Url } from '@salesforce/storefront-next-runtime/config';
import type { ConsentCategory } from '@salesforce/storefront-next-runtime/events';
import type { SecurityConfig } from '@salesforce/storefront-next-runtime/security';
import type { EngagementAdapterConfig } from '@/lib/adapters';
// `import type` only — app-config-client.ts also imports `AppConfig` from this file,
// so a value import here would create a runtime cycle. Erased at emit by
// verbatimModuleSyntax; do not promote to `import { ClientAppConfig }`.
import type { ClientAppConfig } from '@/lib/app-config-client';
import type { EmbeddedAgentConfig } from '@/types/embedded-agent';

// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import type { StoreEntryConfig } from '@/extensions/store-locator/lib/store-entry';
import type { TrackingConsent } from '@/types/tracking-consent';
// Auto-generated barrel of installed extensions' config defaults. Its type is the source
// for `AppConfig['extension']`, so the type and the runtime value (config.server.ts) can't drift.
// Explicit `/config/index`: a bare `@/extensions/config` resolves to the sibling config.json
// extension registry instead of this barrel.
import type GeneratedExtensionConfig from '@/extensions/config/index';
// Auto-generated barrel of installed extensions' server-only config defaults. Its type is the
// source for `AppConfig['serverExtension']`. Values are reachable via getConfig(context) on the
// server only — the client extractor strips this namespace before window.__APP_CONFIG__, and a
// Vite plugin fails the build if any client chunk imports the runtime barrel.
import type GeneratedServerExtensionConfig from '@/extensions/config/server';

import type { DetectionConfig, Site, SiteConfig } from '@salesforce/storefront-next-runtime/site-context';

/** Server-only merchant selection policy, keyed by site then store; omitted from browser configuration. */
export type StoreSelectionConfig = {
    /** Explicit opt-in to sequential changes and current-state reconciliation, without native cross-writer fencing. Off by default.
     * Enable only with native selection, store-entry and validated merchant shipping-method IDs.
     */
    confirmedChanges?: {
        strategy: 'sequential' | 'recoverable-sequential';
        shippingMethodsByCurrency: Record<string, Partial<Record<'pickup' | 'delivery', string>>>;
        /** Server-only merchant assertion: these method/processor pairs never start a PSP session or authorization before order placement, including custom hooks. Omitted blocks reset. */
        unsubmittedCardProcessors?: Record<string, string>;
    };
    qualifierKeys: string[];
    /** Successful restore validation cache lifetime, 0–300 seconds. Default 30; 0 disables. */
    storeValidationTtlSeconds?: number;
    storesBySite: Record<
        string,
        Record<
            string,
            {
                inventoryId: string;
                assignmentQualifiers: Record<string, string>;
            }
        >
    >;
    /** Drain previously set qualifiers while enabled=false. Retain mappings until drain completes. */
    cleanup: boolean;
};

export type BadgeDetail = {
    propertyName: string;
    label: string;
    color: 'green' | 'yellow' | 'orange' | 'purple' | 'red' | 'blue' | 'pink';
    priority?: number;
    /**
     * Enum match: show only when the attribute equals this value (case-insensitive), so one attribute
     * such as `c_storageType` can drive several badges. Omit for boolean-style attributes.
     */
    value?: string;
    /**
     * Where the badge signal comes from. `attribute` (default) reads `propertyName` from the hit's
     * custom attributes; `promotion` shows when the hit has an applicable promotion with callout text;
     * `inventory` shows when the server flagged the hit as low stock (`c_localInventoryLow`).
     */
    source?: 'attribute' | 'promotion' | 'inventory';
};

export type SeoFallbackSitePolicy = {
    redirectOrigins: string[];
    allowedQueryParameters: {
        product: string[];
        category: string[];
        redirect: string[];
    };
    contentOwned: boolean;
};

/**
 * Shopper Agent (Commerce Client messaging widget) configuration.
 *
 * Preferred config path is `commerce.shopperAgent`, populated from
 * `PUBLIC__app__commerce__shopperAgent` (single JSON string).
 * The legacy top-level `cimulateAgent` (populated from `PUBLIC__app__cimulateAgent`)
 * still works for backward compatibility; when both are provided, the new
 * `commerce.shopperAgent` wins. Use `resolveShopperAgentConfig` from
 * `@/components/cimulate` to read the effective value from consumer code.
 */
export type ShopperAgentConfig = {
    /**
     * Optional on/off switch (`true`/`'true'` or `false`/`'false'`). When unset, falls back to
     * `SHOPPER_AGENT_DEFAULTS.enabled`. The agent also needs every required connection field.
     */
    enabled?: string | boolean;
    /** Messaging bundle URL; theme recipes require widget 1.57.0+ with matching CSS. */
    commerceClientScriptSourceUrl: string;
    scrt2Url: string;
    salesforceOrgId: string;
    esDeveloperName: string;
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientDisplayMode?: 'panel' | 'dialog' | 'modal';
    commerceClientElementId?: string;
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientLogoUrl?: string;
    /** Additional HTTPS image URLs whose origins may be used in agent messages. */
    commerceClientImageSourceUrls?: string[];
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientPanelWidth?: string;
    commerceClientMode?: string;
    /** Widget header and chat pill text; falls back to the `shopperAgent:headerText` translation. */
    headerText?: string;
    /** Widget disclaimer; falls back to the `shopperAgent:disclaimerMarkdown` translation. */
    disclaimerMarkdown?: string;
    commerceClientSearchConfig?: {
        placeholder?: string;
        buttonLabel?: string;
        buttonType?: string;
        buttonIconUrl?: string;
    };
    commerceClientTheme?: CommerceClientTheme;
    /** Merchant routing fields; current storefront/org/USID fields take precedence. Cart support defaults false. */
    routingAttributes?: Record<string, unknown>;
    isDevelopment?: string;
    /** Optional widget options; keep in sync with `CimulateConfig` in `@/components/cimulate`. */
    cc_dialogFullHeight?: string | boolean;
    cc_widgetPosition?: string;
    cc_isOpen?: string | boolean;
    cc_enableDownloadTranscript?: string | boolean;
    cc_enableEscalationToAgent?: string | boolean;
    cc_capabilitiesVersion?: string;
    cc_messageAlignment?: string;
    cc_autoScroll?: string | boolean;
    cc_openLinksInNewTab?: string | boolean;
    cc_showProductDescription?: string | boolean;
    cc_showProductCaptions?: string | boolean;
    cc_headerConfig?: Record<string, unknown>;
    cc_suggestionButtonConfig?: Record<string, unknown>;
    cc_promptsConfig?: Record<string, unknown>;
    /** BCP-47 widget locale. Defaults to the active storefront locale when omitted. */
    cc_locale?: string;
    /** Optional full or partial widget translation catalog; bypasses the locale CDN fetch. */
    cc_translations?: Record<string, unknown>;
    /** Merchant string overrides layered over the active widget translation catalog. */
    cc_translationOverrides?: Record<string, unknown>;
    cc_overridesUrl?: string;
    cc_overrides?: Record<string, unknown>;
    cc_progressStepsLimit?: string | number;
    /** Cart buttons use the agent by default. Direct mode requires widget 1.58.1+. */
    cc_cartTransport?: 'agent' | 'direct';
    /** Optional root-relative path or HTTPS URL for a merchant cart iframe in direct mode. */
    cc_storefrontCartPageUrl?: string;
    /** Optional provider identifier. Currently only `commerce-client` (Cimulate) is supported. */
    provider?: string;
    /**
     * Optional regex patterns matched against the current pathname (including site/locale
     * prefix, e.g. `/global/en-GB/category/gift-certificates`). When any pattern matches,
     * the agent widget is hidden on that page. Compiled with `new RegExp(pattern)`.
     */
    disabledPathPatterns?: string[];
};

/**
 * Inline PDP Embedded Agent configuration. The component defines the authoritative
 * shape in `@/components/embedded-agent`; re-export it here so merchant-facing
 * config and the component can never drift. Populated via
 * `PUBLIC__app__commerce__embeddedAgent` (single JSON string). Required:
 * `enabled`, `scrt2Url`, `orgId`, `esDeveloperName`.
 */
export type { EmbeddedAgentConfig };

/**
 * Recursively strip `readonly` so an extension config authored with `as const` still merges
 * into the mutable `AppConfig`. The generated barrel is the source of both the value (in
 * config.server.ts) and this type, so the two can never drift.
 */
type DeepWritable<T> = T extends object ? { -readonly [K in keyof T]: DeepWritable<T[K]> } : T;

/** Commerce settings; integrations can add their own typed namespaces through augmentation. */
export interface CommerceConfig {
    api: {
        clientId: string;
        organizationId: string;
        shortCode: string;
        callback?: string;
        registeredRefreshTokenExpirySeconds?: number;
        guestRefreshTokenExpirySeconds?: number;
        /** Override the CCT guest session lifetime in seconds. */
        guestSessionExpirySeconds?: number;
        /**
         * Client ID for the dedicated private SLAS notify client.
         * This client must be registered in SLAS Admin with the `c_sfnext_notify`
         * scope only, and must be configured as a private (confidential) client.
         * Its secret lives in the `COMMERCE_API_SLAS_NOTIFY_SECRET` environment variable.
         * Client IDs are not credentials, so this lives in config rather than an env var.
         */
        notifyClientId?: string;
    };
    sites: Array<Site>;
    /**
     * When on, live sites synced through the DAL replace the static `sites`
     * above for site/locale/currency resolution. Off (or a missing/empty DAL
     * entry) keeps the static `sites` as the source of truth. The shipped
     * template enables this by default in `config.server.ts`.
     */
    sitesFromDal?: boolean;
    /**
     * When on, pickup/BOPIS shipping method detection recognizes currency-suffixed
     * method IDs (e.g., `005-usd`, `005-gbp`) in addition to the base ID (`005`).
     * Off (default) keeps legacy exact-ID behavior for backward compatibility.
     */
    perCurrencyShippingMethodIds?: boolean;
    /**
     * Shopper Agent widget configuration. Preferred config path.
     * Override via `PUBLIC__app__commerce__shopperAgent` (single JSON string).
     * When both this and the legacy top-level `cimulateAgent` are set,
     * `commerce.shopperAgent` wins.
     */
    shopperAgent?: ShopperAgentConfig;
    /**
     * Inline PDP Embedded Agent (`<inline-agent-widget>` custom element).
     * Override via `PUBLIC__app__commerce__embeddedAgent` (single JSON string).
     * See `src/components/embedded-agent/README.md`.
     */
    embeddedAgent?: EmbeddedAgentConfig;
}

export type AppConfig = {
    auth: {
        /** Enable server-only Client Context Token authorization for eligible guest operations. */
        clientContextTokenEnabled?: boolean;
        otpLength: 6 | 8;
        sessionTimeoutSeconds?: number;
    };
    commerce: CommerceConfig;
    /**
     * Global default cookie attributes applied to ALL storefront cookies (auth/session and
     * site-context). The per-site `commerce.sites[].cookies.domain` overrides `domain`. When
     * unset (empty/absent), cookies use host-only scoping — setting a domain is opt-in.
     * Override via `PUBLIC__app__cookies__domain=.example.com`.
     */
    cookies?: {
        /** Cookie domain, e.g. `.example.com` to share across subdomains. */
        domain?: string;
    };
    /**
     * @deprecated Use `commerce.shopperAgent` (populated from
     * `PUBLIC__app__commerce__shopperAgent`). This top-level key remains supported
     * for backward compatibility; it is ignored when `commerce.shopperAgent` is set.
     */
    cimulateAgent?: ShopperAgentConfig;
    defaultSiteId: string;
    development: {
        enableDevtools: boolean;
        hotReload: boolean;
        strictMode: boolean;
    };
    engagement: {
        adapters: {
            einstein: EngagementAdapterConfig & {
                enabled: boolean;
                host: string;
                einsteinId: string;
                realm: string;
                siteId: string;
                isProduction: boolean;
            };
            data360: EngagementAdapterConfig & {
                enabled: boolean;
                appSourceId: string;
                tenantId: string;
                siteId: string;
                webStoreId: string;
            };
            activeData: EngagementAdapterConfig & {
                enabled: boolean;
                host: string;
                siteUUID: string;
            };
            tiktokAds: EngagementAdapterConfig & {
                enabled: boolean;
                pixelId: string;
            };
            [key: string]: EngagementAdapterConfig;
        };
        analytics: {
            trackingConsent?: {
                enabled: boolean;
                defaultTrackingConsent: TrackingConsent;
                consentCategories?: ConsentCategory[];
                position?: 'bottom-left' | 'bottom-right' | 'bottom-center';
            };
            pageViewsBlocklist: string[];
            pageViewsResetDuration: number;
        };
    };
    /**
     * Config defaults contributed by installed extensions, keyed by the camelCase of each
     * extension folder name. Auto-discovered from each extension's `config.ts` — the shape
     * is derived from the generated barrel, never hand-edited. See docs/README-CONFIG.md.
     */
    extension?: DeepWritable<typeof GeneratedExtensionConfig>;
    /**
     * Server-only config defaults contributed by installed extensions, keyed by the camelCase
     * of each extension folder name. Auto-discovered from each extension's `server-config.ts`.
     * Reachable via `getConfig(context).serverExtension.<key>` in server loaders, actions, and
     * middleware. The client config extractor strips this namespace before serializing into
     * `window.__APP_CONFIG__`, and a Vite plugin fails the build if any client chunk imports
     * the generated barrel. Use this for vendor-side defaults that aren't merchant-overridable
     * (SCAPI service overrides, retry budgets, internal endpoints) — for true secrets, read
     * `process.env` from a server route handler instead.
     */
    serverExtension?: DeepWritable<typeof GeneratedServerExtensionConfig>;
    features: {
        storeAvailability?: {
            enabled: boolean;
        };
        trustedAgent?: {
            enabled: boolean;
            /** Dedicated public SLAS client with sfcc.ta_ext_on_behalf_of scope. */
            clientId: string;
            /** Registered callback on the public storefront origin. */
            callbackUri: string;
            /**
             * Challenges the agent entry form before the shopper login reaches SLAS, so the form
             * can't be scripted to test which logins exist. Takes effect only where
             * `security.turnstile` is configured.
             */
            turnstile: {
                enabled: boolean;
            };
        };
        /** Resolved merchant page metadata. Defaults: enabled, 1500 ms network timeout. */
        pageMetaTags?: {
            enabled?: boolean;
            timeoutMs?: number;
            /** Verified Page Designer page ID to backing content ID mappings. */
            pageDesignerContentIds?: Record<string, string>;
        };
        passkey: {
            enabled?: boolean;
            callbackUri?: string;
            // SLAS does not support 'sms' for passkey authorization (unlike the other auth flows).
            mode: 'callback' | 'email';
        };
        passwordlessLogin: {
            enabled?: boolean;
            callbackUri?: string;
            landingUri?: string;
            mode: 'callback' | 'email' | 'sms';
        };
        otpRequest: {
            callbackUri?: string;
            mode: 'callback' | 'email' | 'sms';
        };
        resetPassword: {
            callbackUri?: string;
            landingUri?: string;
            mode: 'callback' | 'email' | 'sms';
        };
        socialLogin: {
            enabled: boolean;
            callbackUri: string;
            providers: Array<'Apple' | 'Google' | 'Facebook' | 'Twitter'>;
        };
        socialShare: {
            enabled: boolean;
            providers: Array<'Twitter' | 'Facebook' | 'LinkedIn' | 'Email'>;
        };
        guestCheckout: boolean;
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        storeEntry?: StoreEntryConfig;
        /** Opt in to native free-delivery promotion messaging in the cart. */
        deliveryProgress?: { enabled: boolean };
        localInventory?: {
            enabled: boolean;
            /** Trusted lists verified to exist with default-in-stock disabled. Server only. */
            inventoryListsBySite?: Record<string, string[]>;
            /** Enable only after proving strict store-only native filtering, including missing records. */
            nativeSearchVerified?: boolean;
            /**
             * Low Stock badge signal. Off by default. The server compares the active store's quantity to
             * `threshold` and sends only a boolean to the client, never the raw quantity.
             */
            lowStock?: { enabled: boolean; threshold: number };
        };
        shopperContext: {
            enabled: boolean;
            /** Opt in to native store ownership separately from generic URL qualifiers. */
            storeSelectionEnabled?: boolean;
            /** Server-only selection policy; removed from ClientAppConfig. */
            storeSelection?: StoreSelectionConfig;
        };
        googleCloudAPI: {
            apiKey: string;
        };
        sharePreview: {
            enabled: boolean;
        };
        mrtBasedPageDesignerResolution: boolean;
        // @sfdc-extension-block-start SFDC_EXT_APPOINTMENT_SCHEDULING
        appointment: {
            enabled: boolean;
            provider: 'bff' | 'scapi';
            /**
             * Minimum advance notice in minutes before a slot can be booked.
             * Slots starting sooner than this from now are hidden in the calendar.
             * Configurable in BM via site preference `sfnextAppointmentAdvanceNoticeMinutes`.
             * Default: 120 (2 hours).
             */
            advanceNoticeMinutes: number;
        };
        // @sfdc-extension-block-end SFDC_EXT_APPOINTMENT_SCHEDULING
        /**
         * Category ID used for the "New Arrivals" carousel shown to guest shoppers on the grocery
         * homepage. Falls back to `'new-arrivals'` when omitted.
         */
        newArrivalsCategory?: string;
        // TODO: finalize flag name before release
        tabBar?: {
            enabled: boolean;
        };
        // TODO: finalize flag name before release
        addedToCartToast?: {
            enabled: boolean;
        };
    };
    guestOrderLookup: {
        enabled: boolean;
        orderNumberPattern: string;
        cooldownSeconds: number;
        allowedFields: string[];
        turnstile: {
            enabled: boolean;
            failOpen: boolean;
        };
    };
    // @sfdc-extension-block-start SFDC_EXT_APPOINTMENT_SCHEDULING
    /**
     * Salesforce Scheduler (Core org) appointment booking. The storefront server (BFF) calls a
     * separate Salesforce Core org via OAuth 2.0 client-credentials, then Scheduler Connect REST
     * (availability) and the Data API (ServiceAppointment create). All values here are non-secret;
     * the OAuth consumer SECRET is read from `process.env.SCHEDULER_CLIENT_SECRET` in server code
     * only (never config, never `PUBLIC__`). See `src/lib/scheduler/` and docs/README-CONFIG.md.
     */
    scheduler?: {
        /** Master switch. When false, the scheduler resource routes return 404 (feature disabled). */
        enabled: boolean;
        /** Core org My Domain host, e.g. `example.my.salesforce.com`. */
        myDomain: string;
        /** OAuth client-credentials consumer key (client ID). Not a secret. */
        clientId: string;
        /** Salesforce API version used for Connect REST + Data API, e.g. `v64.0`. */
        apiVersion: string;
        /** Service territory offering the appointments (ServiceTerritory Id). */
        territoryId: string;
        /** Work type group whose availability is queried (WorkTypeGroup Id). */
        workTypeGroupId: string;
        /** Anchor Account used as `ParentRecordId` (no-Contact correlation design). */
        parentRecordId: string;
        /** Optional AppointmentSchedulingPolicy Id applied to availability lookups. */
        schedulingPolicyId?: string;
        siteId?: string;
    };
    // @sfdc-extension-block-end SFDC_EXT_APPOINTMENT_SCHEDULING
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    /**
     * Home-delivery slot scheduling via Salesforce Scheduler (Core org).
     * Surfaces as a shipping-step selector in checkout after the shopper enters a delivery address.
     * Coverage is checked against `SN_CoveragePostalCodes__c` on the ServiceTerritory.
     * All values here are non-secret; `SCHEDULER_CLIENT_SECRET` is read from env server-side only.
     */
    deliverySlots?: {
        /** Master switch. When false, delivery slot routes return 404. */
        enabled: boolean;
        /** BFF or SCAPI provider. BFF available immediately; SCAPI requires sfnext-delivery-slots domain whitelist. */
        provider: 'bff' | 'scapi';
        /** @deprecated WorkTypeGroup resolution is now driven purely by SN_ShippingMethodId__c on WorkType
         *  (gateway anchor pattern) — no name-based fallback. Remove from config. */
        standardWorkTypeGroupName?: string;
        /** @deprecated See standardWorkTypeGroupName. */
        premiumWorkTypeGroupName?: string;
        /** Number of days ahead to surface delivery windows (BM site pref sfnextSlotHorizonDays, default 14). */
        horizonDays: number;
        /** TTL in minutes for a Platform Cache slot hold (BM site pref sfnextSlotHoldDurationMinutes, default 30). */
        holdDurationMinutes: number;
        /** Minutes before hold TTL at which the UI shows a countdown (BM site pref sfnextSlotCountdownThresholdMinutes, default 5). */
        countdownThresholdMinutes: number;
        /** Max active future delivery slots per registered customer across all territories (default 2). */
        maxBookingsPerCustomer: number;
        /** 'address' = coverage check from shipping address (default); 'store' = shopper selects store first */
        mode?: 'address' | 'store';
        /** When true, include capacity-0 (fully booked) slots in results so the UI can show "is full" labels. Default false. */
        includeFullSlots?: boolean;
        /** SFCC shipping method ID for the collect-in-store tier method (used for WorkTypeGroup resolution). */
        collectShippingMethodId?: string;
        /** Core org SN_SiteId__c value scoping ServiceTerritories to this vertical (e.g. 'grocery'). */
        siteId?: string;
    };
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    global: {
        branding: {
            name: string;
            logoAlt: string;
        };
        productListing: {
            defaultProductTileImgAspectRatio: number;
        };
        inventory: {
            lowStockThreshold: number;
        };
        carousel: {
            defaultItemCount: number;
        };
        badges: BadgeDetail[];
        skeleton: {
            thumbnails: number;
            colorVariants: number;
            sizeVariants: number;
            accordionSections: number;
            defaultItemCount: number;
        };
        recommendations: {
            search_limit: {
                youMightLike: number;
                completeLook: number;
                recentlyViewed: number;
            };
            types: {
                'you-may-also-like': {
                    enabled: boolean;
                    priority: number;
                    sort: string;
                    titleKey: string;
                };
                'complete-the-look': {
                    enabled: boolean;
                    priority: number;
                    sort: string;
                    titleKey: string;
                };
                'recently-viewed': {
                    enabled: boolean;
                    priority: number;
                    sort: string;
                    titleKey: string;
                };
            };
        };
    };
    hybrid: {
        enabled: boolean;
        /**
         * Routes owned by the legacy backend (SFRA / SiteGenesis). A `<Link>` click to one of
         * these forces a full-page navigation so the CDN (eCDN in production, the Vite proxy
         * locally) can hand the request to the legacy backend.
         *
         * Each entry is either a bare pattern string or an object that pairs a pattern with a
         * `suffix` to append when rebuilding the redirect URL. The suffix exists because legacy
         * SEO URLs are not uniform: SFCC appends `.html` to product/category SEO URLs (when
         * `StorefrontURLsEnabled` is on) but serves routes like `/cart` and `/checkout` as clean
         * paths. A per-route suffix lets `/product/:id` redirect to `/product/123.html` while
         * `/cart` stays `/cart`.
         *
         * @example
         * legacyRoutes: ['/cart', '/checkout', { pattern: '/product/:id', suffix: '.html' }]
         */
        legacyRoutes?: Array<string | { pattern: string; suffix?: string }>;
    };
    i18n: {
        fallbackLng: string;
        supportedLngs: string[];
    };
    /**
     * Supported target formats of Salesforce's Dynamic Imaging Service are: avif, gif, jp2, jpg, jpeg, jxr, png, and webp.
     * @see {@link https://help.salesforce.com/s/articleView?id=cc.b2c_image_transformation_service.htm&type=5}
     * @see {@link https://help.salesforce.com/s/articleView?id=cc.b2c_creating_image_transformation_urls.htm&type=5}
     */
    images?: {
        quality?: number;
        formats?: Array<'avif' | 'gif' | 'jp2' | 'jpg' | 'jpeg' | 'jxr' | 'png' | 'webp'>;
        fallbackFormat?: 'avif' | 'gif' | 'jp2' | 'jpg' | 'jpeg' | 'jxr' | 'png' | 'webp';
        host?: string;
        enableDis?: boolean;
        /**
         * Custom host suffix → realm mappings for vanity domains and non-standard SFCC hosts.
         * Checked before built-in SFCC domain inference. Use this to support custom storefront
         * domains (e.g., `shop.example.com`), internal dev environments, or multi-realm setups
         * without forking `getRealmFromUrl`. Realm values are automatically uppercased.
         *
         * @example
         * realmHostMappings: [
         *   { hostSuffix: '.storefront-next-demo.com', realm: 'bjnl_dev' },
         *   { hostSuffix: 'shop.example.com', realm: 'prod_001' },
         * ]
         */
        realmHostMappings?: Array<{ hostSuffix: string; realm: string }>;
    };
    links?: {
        preconnect?: string[];
        prefetch?: string[];
        prefetchDns?: string[];
    };
    localeAliasMap?: Record<string, string>;
    localeDetectionConfig?: DetectionConfig;
    pages: {
        /** Product-listing (category/search) settings. */
        category?: {
            /**
             * Product grid density and tile style. Absent = the default 2/3/4-column grid with the standard
             * `ProductTile`. A vertical's `config.server.ts` sets it (e.g. Grocery's compact, dense grid).
             */
            grid?: GridLayoutConfig;
        };
        navigation: {
            rootCategoryId: string;
            maxDepth: number;
            /**
             * Grocery only: show the department bar in a second header row. When `false`, the header stays
             * one row and the departments move into a "Departments" dropdown. Default: `true`.
             */
            categoryRow?: boolean;
        };
        home: {
            featuredProductsCount: number;
            /** Number of products shown in the Buy It Again carousel on the home page. Default: 12. */
            buyItAgainCarouselLimit?: number;
            /** Promotion-backed homepage section IDs keyed by the shopper's selected currency. */
            promotionIdsByCurrency?: Record<string, string>;
        };
        cart: {
            quantityUpdateDebounce: number;
            enableRemoveConfirmation: boolean;
            /** Allow pickup and delivery items in one basket. Missing means true. */
            allowMixedFulfillment?: boolean;
            /** Enable unrelated-product item PATCH only after verifying this tenant's native behavior.
             * Missing/false limits replacement to variations of the same native master product.
             */
            nativeCrossProductReplacementVerified?: boolean;
            /** Enable shared cart shortage and substitution controls. Missing means false. */
            enableSubstitutions?: boolean;
            maxQuantityPerItem: number;
            enableSaveForLater: boolean;
            removeAction: string;
            ruleBasedProductLimit: number;
            confirmDescription?: string;
            /** When true, cart line items show product short/long description (default false). */
            showLineItemDescription?: boolean;
            miniCart?: {
                enableViewCartButton: boolean;
            };
        };
        search: {
            placeholder: string;
            enableSearchSuggestions: boolean;
            maxSuggestions: number;
            enableRecentSearches: boolean;
            suggestionsDebounce: number;
        };
        maintenancePage: {
            sharedMaintenancePage: boolean;
            cdnUrl: string;
            forwardedHost: string;
        };
        buyItAgain?: {
            /** Number of products per page on the Buy It Again full-page grid. Default: 24. */
            pageSize?: number;
        };
        orderDetail?: {
            allowReorders?: boolean;
        };
    };
    performance: {
        caching: {
            apiCacheTtl: number;
            staticAssetCacheTtl: number;
        };
        metrics?: {
            serverPerformanceMetricsEnabled?: boolean;
            serverTimingHeaderEnabled?: boolean;
            clientPerformanceMetricsEnabled?: boolean;
        };
    };
    search: {
        products: {
            refine?: {
                orderableOnly?: boolean;
            };
            hits: {
                limit: number;
                critical?: number;
            };
            /**
             * Discrete viewType declarations the storefront uses for product images. Each role
             * names the viewType that a specific consumer reads (the product tile hero, the
             * swatch builder, etc.). The search filter derives its SCAPI `imgTypes` query
             * parameter from these values, so the same declaration drives both what SCAPI
             * returns and what tile components render — preventing drift. Set a role to
             * `undefined` to opt out of search filtering for that role.
             */
            images?: {
                /** viewType the product tile reads for the hero image. Default: `'medium'`. */
                tile?: string;
                /** viewType the swatch builder reads for color thumbnails. Default: `'swatch'`. */
                swatch?: string;
            };
            /**
             * Request per-price-book `tieredPrices` and `priceRanges` (SCAPI `perPricebook=true`) on
             * search hits. Off by default: no out-of-the-box listing component reads them, and they can add
             * noticeably to the response (about 16% on the reference catalog's 24-hit category page). Enable when a customized tile or loader needs them.
             */
            perPricebook?: boolean;
            /**
             * Request `pageMetaTags` (SCAPI `expand=page_meta_tags`) on search results. Off by default:
             * listing pages build their own meta tags and never read this field.
             */
            pageMetaTags?: boolean;
        };
    };
    siteAliasMap?: Record<string, string>;
    /** Configuration for site-context cookies (site, locale, currency). */
    siteContext?: {
        /** Cookie name for persisting the selected currency. Defaults to 'currency'. */
        currencyCookieName?: string;
        /**
         * Cookie attributes (httpOnly, maxAge, secure, sameSite, etc.) applied to all site-context
         * cookies. NOTE: any `domain` here is ignored — the cookie domain is governed solely by the
         * global `app.cookies.domain` and the per-site `commerce.sites[].cookies.domain`.
         */
        cookieOptions?: SiteConfig['cookieOptions'];
    };
    siteDetectionConfig?: DetectionConfig;
    seoFallback?: {
        sites: Record<string, SeoFallbackSitePolicy>;
    };
    robots?: {
        /** When `false`, `/robots.txt` returns a deny-all policy. Set it to `false` on non-production environments. */
        allowCrawlers: boolean;
    };
    url?: Url;
    security?: {
        turnstile?: {
            sites: Record<string, Array<{ siteKey: string; domains: string[] }>>;
            enabled?: boolean;
            mode?: 'managed' | 'non-interactive' | 'invisible';
            verification?: {
                /** @deprecated Use `mode` instead. */
                enabled: boolean;
                /** Controls server-side verification behaviour. Takes precedence over `enabled`. */
                mode?: 'enforce' | 'log-only' | 'disabled';
            };
        };
        /**
         * Default security response headers (CSP, HSTS, X-Frame-Options, etc.)
         * applied by the SDK middleware. Any field omitted uses the SDK default.
         * See docs/README-SECURITY-HEADERS.md for the defaults table and recipes.
         */
        headers?: SecurityConfig;
        // @sfdc-extension-block-start SFDC_EXT_AUTH_SESSIONS
        /**
         * Headless session API (`/api/v1/sessions/*`): SLAS tokens as JSON for non-browser clients. A part that is
         * off answers `404 {"error":"not_found"}`. Set it in `config.server.ts`: the path is protected, so a
         * `PUBLIC__app__security__sessions__*` environment variable fails startup.
         */
        sessions?: {
            /** Guest sessions (`POST /api/v1/sessions`). Default: `true`. */
            guest?: boolean;
            /** Sign-in with credentials (`/login`, `/otp/*`, `/passwordless/*`). Default: `false`. */
            credentials?: boolean;
        };
        // @sfdc-extension-block-end SFDC_EXT_AUTH_SESSIONS
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        /**
         * Access policy of the HTTP GraphQL endpoint (`/api/graphql`) and its GraphiQL explorer (`/api/graphiql`).
         * In-process `execute` is not affected.
         */
        graphql?: {
            /**
             * Whether `/api/graphql` accepts storefront cookie sessions. When `false`, only `Authorization: Bearer`
             * requests (and CORS preflights) pass; any other request is answered
             * `401 {"error":"authentication_required"}`, cookies or not. Bearer requests and preflights never read or
             * write cookies, whatever this value: the `Cookie` request header is ignored and no response sets cookies.
             * Default: `false`. `/api/graphiql` is not affected: it always accepts cookie sessions while it answers.
             * Set it in `config.server.ts`: the path is protected, so a
             * `PUBLIC__app__security__graphql__allowCookieSessions` environment variable fails startup.
             */
            allowCookieSessions?: boolean;
            /**
             * Whether `/api/graphiql`, the GraphiQL explorer, answers; otherwise it is 404. The dev server always has the
             * route; a build has it only when made with `SFNEXT_GRAPHIQL=true`, so both are needed outside the dev server.
             * Default: `true` only when `NODE_ENV` is `development` (the dev server); any other value, or none, is `false`.
             * Set it in `config.server.ts`: the path is protected, so a
             * `PUBLIC__app__security__graphql__allowGraphiql` environment variable fails startup.
             */
            allowGraphiql?: boolean;
        };
        /**
         * OAuth 2.1 authorization-code + PKCE login for native apps and standards-compliant agents
         * (`/api/v1/oauth/*`). Disabled unless `enabled` is `true` and at least one client is registered.
         * Set it in `config.server.ts`: the path is protected, so a `PUBLIC__app__security__oauth__*`
         * environment variable fails startup.
         */
        oauth?: {
            /** Default: `false`. */
            enabled?: boolean;
            /** Guest OAuth authorization attempt lifetime in seconds (default 600, maximum 900). */
            guestAttemptTtlSeconds?: number;
            /** Lifetime of a sealed fallback code (passwordless, passkey), in seconds. Default: `60`. */
            fallbackCodeTtlSeconds?: number;
            /**
             * Client ID Metadata Documents: lets an agent (ChatGPT, Claude) use an HTTPS URL it hosts as its
             * `client_id`. The document is fetched only from `allowedHosts`. Default: off.
             */
            cimd?: {
                enabled?: boolean;
                /** Hosts a `client_id` URL may point at (a host or any subdomain). Default: `chatgpt.com`, `claude.ai`. */
                allowedHosts?: string[];
            };
            /**
             * Private-use URI schemes an app redirect may use: the scheme must equal a prefix or extend it with a
             * dot (`com.example.shop` allows `com.example.shop.app`). Default: the reversed storefront host
             * (`shop.example.com` gives `com.example.shop`). Set it explicitly in production.
             */
            schemePrefixes?: string[];
            /** Registered clients. A request whose `client_id` or exact `redirect_uri` is not listed is refused. */
            clients?: Array<{
                clientId: string;
                name: string;
                redirectUris: string[];
                /** `'agent'` clients use the agent redirect rules and the consent screen. Default: `'app'`. */
                kind?: 'app' | 'agent';
                /** Allow `http` loopback redirect URIs (`127.0.0.1`, `[::1]`, `localhost`, any port). Default: `false`; always on for agents. */
                allowLoopback?: boolean;
            }>;
        };
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    };
};

export type Config = BaseConfig<AppConfig>;

/**
 * Augment the SDK so `getConfig()` and `useConfig()` return the right shapes
 * without a generic argument at every call site. `getConfig(context)` (server)
 * returns the full `AppConfig` so server callers correctly read `serverExtension`;
 * `getConfig()` (no context, client) and `useConfig()` return the narrowed
 * `ClientAppConfig`, so client modules cannot read `.serverExtension` or the
 * server-only store-selection policy. Both slots are filled from
 * types defined in `src/lib/app-config-client.ts`, which keeps
 * `SERVER_ONLY_NAMESPACES` the single source: the runtime extractor and the
 * type narrow can't drift. Customers writing additional templates augment both
 * interfaces in their own template's types file.
 */
declare module '@salesforce/storefront-next-runtime/config' {
    // oxlint-disable-next-line @typescript-eslint/no-empty-object-type
    interface AppConfigShape extends AppConfig {}
    // oxlint-disable-next-line @typescript-eslint/no-empty-object-type
    interface ClientFacingAppConfigShape extends ClientAppConfig {}
}

/** Product-listing grid layout. `columns` counts are 1–8; unspecified breakpoints inherit the previous one. */
export interface GridLayoutConfig {
    tileVariant?: 'default' | 'compact';
    columns?: Partial<Record<'base' | 'sm' | 'md' | 'lg' | 'xl' | '2xl', number>>;
    criticalCount?: number;
    /** Corner quick-add behavior for compact tiles. Absent = the quick-add does not open the mini-cart. */
    quickAdd?: {
        /** Open the mini-cart after every confirmed Add. Default: `false`. */
        openMiniCartOnAdd?: boolean;
        /**
         * Add simple items straight from the search hit, with no product read per tap. The server validates
         * stock, quantity and eligibility. Quantity rules (min/step) are assumed 1/1 and the server rejects
         * anything else. Default: `false` (one product read per tap).
         */
        addFromSearchHit?: boolean;
    };
}
