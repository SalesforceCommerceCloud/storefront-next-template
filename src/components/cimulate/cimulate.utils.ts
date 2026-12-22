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

import { createLogger } from '@/lib/logger';
import type { WidgetCart } from '@/lib/cimulate/cart';
import { getAppOrigin } from '@/lib/origin';
import { resolveAssetUrl } from '@/lib/utils';
import type { CommerceClientTheme } from '@/types/commerce-client-theme';

const logger = createLogger();

import { resolveWidgetTheme } from './cimulate-theme';
import type { CimulateIdentitySnapshot } from './cimulate-conversation';

const onClient = typeof window !== 'undefined';

let cimulateActionsBlocked = false;
let pendingOpen = false;
let pendingMessage: string | null = null;
const openIntentListeners = new Set<() => void>();

/** Trusted domains for the Commerce Client (Cimulate) messaging bundle. */
const TRUSTED_CIMULATE_DOMAINS = ['cimulate.ai', 'sfcc-store-internal.net'];

/** Fallbacks for shopper agent settings the env var leaves unset. A value set in the env var always wins. */
export interface ShopperAgentStaticDefaults {
    /**
     * Used when the env var has no `enabled`. Either way, the agent also needs every dynamic
     * connection field (see `hasDynamicShopperAgentFields`).
     */
    enabled: boolean;
    commerceClientDisplayMode: 'panel' | 'dialog' | 'modal';
    commerceClientPanelWidth: string;
    commerceClientLogoUrl: string;
}

/**
 * Shopper agent defaults. `resolveShopperAgentConfig` fills in each key the env var
 * (`PUBLIC__app__commerce__shopperAgent` or legacy `PUBLIC__app__cimulateAgent`) leaves unset or
 * empty; a value set in the env var wins. Default label text lives in the `shopperAgent`
 * namespace of `src/locales/<locale>/translations.json`.
 */
export const SHOPPER_AGENT_DEFAULTS = {
    enabled: true,
    commerceClientDisplayMode: 'panel',
    commerceClientPanelWidth: '420px',
    commerceClientLogoUrl: '/images/shopper-agent-logo.svg',
} as const satisfies ShopperAgentStaticDefaults;

export interface CimulateConfig {
    /**
     * Optional on/off switch from the env var (`true`/`'true'` or `false`/`'false'`); falls back to
     * `SHOPPER_AGENT_DEFAULTS.enabled`. `resolveShopperAgentConfig` returns it as a boolean that is
     * also `false` unless every required connection field is set.
     */
    enabled?: string | boolean;
    /** Messaging bundle URL; theme recipes require widget 1.57.0+ with matching CSS. */
    commerceClientScriptSourceUrl: string;
    scrt2Url: string;
    salesforceOrgId: string;
    esDeveloperName: string;
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientDisplayMode?: 'panel' | 'dialog' | 'modal';
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientPanelWidth?: string;
    commerceClientMode?: string;
    /** Falls back to `SHOPPER_AGENT_DEFAULTS` when unset. */
    commerceClientLogoUrl?: string;
    commerceClientElementId?: string;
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
    /** Merchant routing fields; current storefront/deployment fields take precedence. Cart controls remain opt-in. */
    routingAttributes?: Record<string, unknown>;
    isDevelopment?: string;
    /**
     * Optional regex patterns matched against the current pathname. When any pattern
     * matches, the agent widget is hidden on that page. See `ShopperAgentConfig`.
     */
    disabledPathPatterns?: string[];
    /** Optional widget options; the `cc_` prefix is stripped when mapped in `buildMessagingWidgetOptions`. */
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
    cc_locale?: string;
    cc_translations?: Record<string, unknown>;
    cc_translationOverrides?: Record<string, unknown>;
    cc_overridesUrl?: string;
    cc_overrides?: Record<string, unknown>;
    cc_progressStepsLimit?: string | number;
    cc_cartTransport?: 'agent' | 'direct';
    cc_storefrontCartPageUrl?: string;
}

const DEFAULT_ELEMENT_ID = 'cimulate-messaging-container';
const GLOBAL_CLASS = 'commerce-client-shopper-agent';
const DEFAULT_CAPABILITIES_VERSION = '65';
/** Coerces a string/boolean config value to a boolean; `undefined` when unset so callers can omit it. */
export function toWidgetBoolean(value: string | boolean | undefined | null): boolean | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value !== 'string') return false;
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return undefined;
    return normalized === 'true';
}

/** Coerces a string/number config value to a finite number; `undefined` when unset or non-numeric. */
export function toWidgetNumber(value: string | number | undefined | null): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : undefined;
}

/** True when the override script URL is HTTPS. */
export function validateOverridesUrl(url: string): boolean {
    try {
        return new URL(url).protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Resolves the single component-override source: an inline `cc_overrides` map wins over a
 * `cc_overridesUrl` (which must be HTTPS). Shared by the widget builder and the CSP contributor.
 */
export function resolveCimulateOverrideOptions(
    config: Pick<CimulateConfig, 'cc_overrides' | 'cc_overridesUrl'> | undefined | null
): { overrides?: Record<string, unknown>; overridesUrl?: string } {
    const overrides = config?.cc_overrides;
    if (overrides && typeof overrides === 'object' && Object.keys(overrides).length > 0) {
        return { overrides };
    }
    const overridesUrl = config?.cc_overridesUrl;
    if (overridesUrl && validateOverridesUrl(overridesUrl)) {
        return { overridesUrl };
    }
    return {};
}

export function isDirectCartTransport(value: unknown): boolean {
    return typeof value === 'string' && value.trim().toLowerCase() === 'direct';
}

export function resolveCartPageUrl(config?: {
    cc_cartTransport?: string;
    cc_storefrontCartPageUrl?: string;
}): string | undefined {
    if (!isDirectCartTransport(config?.cc_cartTransport) || typeof config?.cc_storefrontCartPageUrl !== 'string')
        return;
    const url = config.cc_storefrontCartPageUrl.trim();
    if (!url || /[\\\s]/u.test(url) || [...url].some((character) => character.charCodeAt(0) < 32)) return;
    if (url.startsWith('/') && !url.startsWith('//')) return url;

    try {
        const parsed = new URL(url);
        if (/^https:\/\/[^/]/iu.test(url) && !parsed.username && !parsed.password && !parsed.hostname.includes('*')) {
            return url;
        }
    } catch {
        // A malformed merchant URL leaves the built-in cart available.
    }
}

/** Current canonical storefront values attached when a conversation is created. */
export interface CimulateStorefrontContext {
    siteId: string;
    localeId: string;
    currency: string;
}

/** Prechat fields and callbacks supplied by the Commerce Client SDK before conversation creation. */
export interface CimulatePrechatDetail {
    routingAttributes?: Record<string, unknown>;
    setHiddenPrechatFields?: (fields: Record<string, unknown>) => void;
    done?: () => void;
    abort?: () => void;
}

/** Session state updates supplied by the Commerce Client SDK. */
export interface CimulateSessionUpdate {
    reason: string;
    snapshot?: {
        conversationId?: string;
        continuationToken?: string;
        lastEventId?: string;
        storedAt?: number;
    } | null;
}

/** Merges merchant routing fields without mutating them; current storefront context always wins. */
export function buildCimulateRoutingAttributes(
    merchantAttributes: Record<string, unknown> | undefined,
    context: CimulateStorefrontContext
): Record<string, unknown> {
    return {
        ...merchantAttributes,
        SiteId: context.siteId,
        Locale: context.localeId,
        Currency: context.currency,
    };
}

/** Builds applicable SFRA-compatible prechat fields from current, public storefront values. */
export function buildCimulatePrechatFields(
    config: CimulateConfig,
    context: CimulateStorefrontContext,
    identity?: CimulateIdentitySnapshot
): Record<string, unknown> {
    const configuredCartSupport = config.routingAttributes?.isCartMgmtSupported;
    const cartSupported =
        typeof configuredCartSupport === 'boolean' || typeof configuredCartSupport === 'string'
            ? (toWidgetBoolean(configuredCartSupport) ?? false)
            : false;

    return {
        ...buildCimulateRoutingAttributes(config.routingAttributes, context),
        Language: context.localeId.replaceAll('-', '_'),
        DomainUrl: getAppOrigin(),
        OrganizationId: config.salesforceOrgId,
        isCartMgmtSupported: String(cartSupported),
        // The SDK merges prechat into its initial options; clear an unavailable USID instead of reusing one.
        UsId: identity?.usid ?? '',
    };
}

/** Shape of the options object passed to `window.CimulateMessaging.injectMessagingWidget`. */
export interface MessagingWidgetOptions {
    elementId: string;
    mode?: string;
    messagingConfig: Record<string, unknown>;
    logoUrl?: string;
    headerText?: string;
    disclaimerMarkdown?: string;
    searchConfig?: Record<string, unknown>;
    globalClassName: string;
    isDevelopment: boolean;
    componentConfig: {
        isOpen: boolean;
        isMinimized: boolean;
        type: string;
        options: Record<string, unknown>;
    };
    theme: CommerceClientTheme;
    overrides?: Record<string, unknown>;
    overridesUrl?: string;
    headerConfig?: Record<string, unknown>;
    suggestionButtonConfig?: Record<string, unknown>;
    promptsConfig?: Record<string, unknown>;
    messageAlignment?: string;
    autoScroll?: boolean;
    openLinksInNewTab?: boolean;
    showProductDescription?: boolean;
    progressStepsLimit?: number;
    locale?: string;
    translations?: Record<string, unknown>;
    translationOverrides?: Record<string, unknown>;
}

/** Normalize SFCC-style POSIX locale identifiers to the BCP-47 form used by widget locale catalogs. */
export function normalizeCimulateLocale(locale: unknown): string | undefined {
    if (typeof locale !== 'string') return undefined;
    const normalized = locale.trim().replaceAll('_', '-');
    return normalized || undefined;
}

function isTranslationCatalog(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the `injectMessagingWidget` options from the resolved config without side effects.
 * Connection fields map to `messagingConfig`; `cc_` knobs map to widget option names — some
 * with defaults, the rest forwarded only
 * when set (so the widget's own default otherwise applies). Theme recipes are resolved by the widget.
 *
 * `labels` is the translated `shopperAgent:headerText` / `shopperAgent:disclaimerMarkdown` text,
 * used only when the config (env var) doesn't set `headerText` / `disclaimerMarkdown`.
 */
interface MessagingWidgetLabels {
    headerText?: string;
    disclaimerMarkdown?: string;
}

export function buildMessagingWidgetOptions(
    config: CimulateConfig,
    storefrontLocaleOrLabels?: string | MessagingWidgetLabels,
    labels: MessagingWidgetLabels = {},
    storefrontContext?: CimulateStorefrontContext,
    identity?: CimulateIdentitySnapshot
): MessagingWidgetOptions {
    const storefrontLocale = typeof storefrontLocaleOrLabels === 'string' ? storefrontLocaleOrLabels : undefined;
    const translatedLabels = typeof storefrontLocaleOrLabels === 'object' ? storefrontLocaleOrLabels : labels;
    const headerText = config.headerText || translatedLabels.headerText;
    const disclaimerMarkdown = config.disclaimerMarkdown || translatedLabels.disclaimerMarkdown;
    const {
        scrt2Url,
        salesforceOrgId,
        esDeveloperName,
        commerceClientMode = 'messaging',
        commerceClientLogoUrl = SHOPPER_AGENT_DEFAULTS.commerceClientLogoUrl,
        commerceClientElementId = DEFAULT_ELEMENT_ID,
        commerceClientDisplayMode = SHOPPER_AGENT_DEFAULTS.commerceClientDisplayMode,
        commerceClientPanelWidth = SHOPPER_AGENT_DEFAULTS.commerceClientPanelWidth,
        commerceClientSearchConfig,
        commerceClientTheme,
        routingAttributes,
        isDevelopment = 'false',
        cc_dialogFullHeight,
        cc_widgetPosition,
        cc_isOpen,
        cc_enableDownloadTranscript,
        cc_enableEscalationToAgent,
        cc_capabilitiesVersion = DEFAULT_CAPABILITIES_VERSION,
        cc_messageAlignment,
        cc_autoScroll,
        cc_openLinksInNewTab,
        cc_showProductDescription,
        cc_showProductCaptions,
        cc_headerConfig,
        cc_suggestionButtonConfig,
        cc_promptsConfig,
        cc_locale,
        cc_translations,
        cc_translationOverrides,
        cc_progressStepsLimit,
    } = config;

    const isPanel = commerceClientDisplayMode === 'panel';
    const dialogPosition = cc_widgetPosition || 'bottom-right';
    const isOpen = toWidgetBoolean(cc_isOpen) ?? false;
    const dialogFullHeight = toWidgetBoolean(cc_dialogFullHeight) ?? true;

    const messagingConfig: Record<string, unknown> = {
        scrt2Url,
        orgId: salesforceOrgId,
        esDeveloperName,
        capabilitiesVersion: cc_capabilitiesVersion,
        enableDownloadTranscript: toWidgetBoolean(cc_enableDownloadTranscript) ?? true,
        enableEscalationToAgent: toWidgetBoolean(cc_enableEscalationToAgent) ?? false,
    };
    if (storefrontContext) {
        messagingConfig.routingAttributes = buildCimulatePrechatFields(config, storefrontContext, identity);
    } else if (routingAttributes && typeof routingAttributes === 'object') {
        messagingConfig.routingAttributes = routingAttributes;
    }
    const showProductCaptions = toWidgetBoolean(cc_showProductCaptions);
    if (showProductCaptions !== undefined) {
        messagingConfig.showProductCaptions = showProductCaptions;
    }
    if (isDirectCartTransport(config.cc_cartTransport)) {
        messagingConfig.cartTransport = 'direct';
        const cartPageUrl = resolveCartPageUrl(config);
        if (cartPageUrl) messagingConfig.storefrontCartPageUrl = cartPageUrl;
    }

    // 'panel' renders as a full-height dialog; other modes keep their own type. A closed widget starts
    // minimized so its launcher (restyled as the sparkles FAB) renders.
    const componentConfig = isPanel
        ? {
              isOpen,
              isMinimized: !isOpen,
              type: 'dialog',
              options: {
                  dialogPosition,
                  dialogFullHeight,
                  dialogWidth: commerceClientPanelWidth,
              },
          }
        : {
              isOpen,
              isMinimized: !isOpen,
              type: commerceClientDisplayMode,
              options: { dialogPosition },
          };

    const autoScroll = toWidgetBoolean(cc_autoScroll);
    const openLinksInNewTab = toWidgetBoolean(cc_openLinksInNewTab);
    const showProductDescription = toWidgetBoolean(cc_showProductDescription);
    const progressStepsLimit = toWidgetNumber(cc_progressStepsLimit);
    // An explicit merchant locale wins; otherwise keep the widget synchronized with the
    // canonical active storefront locale. Supplying translations makes the widget skip its
    // locale CDN fetch, so omit invalid/unset catalogs instead of forwarding null-like values.
    const locale =
        normalizeCimulateLocale(cc_locale) ??
        normalizeCimulateLocale(storefrontLocale) ??
        normalizeCimulateLocale(storefrontContext?.localeId);
    const translations = isTranslationCatalog(cc_translations) ? cc_translations : undefined;
    const translationOverrides = isTranslationCatalog(cc_translationOverrides) ? cc_translationOverrides : undefined;

    return {
        elementId: commerceClientElementId,
        ...(commerceClientMode ? { mode: commerceClientMode } : {}),
        messagingConfig,
        // Only the bundled default logo needs the Managed Runtime bundle prefix; merchant URLs pass through as supplied.
        ...(commerceClientLogoUrl
            ? {
                  logoUrl:
                      commerceClientLogoUrl === SHOPPER_AGENT_DEFAULTS.commerceClientLogoUrl
                          ? resolveAssetUrl(commerceClientLogoUrl)
                          : commerceClientLogoUrl,
              }
            : {}),
        ...(headerText ? { headerText } : {}),
        ...(disclaimerMarkdown ? { disclaimerMarkdown } : {}),
        ...(commerceClientSearchConfig ? { searchConfig: commerceClientSearchConfig } : {}),
        globalClassName: GLOBAL_CLASS,
        isDevelopment: isDevelopment === 'true',
        componentConfig,
        theme: resolveWidgetTheme(commerceClientTheme),
        ...(locale ? { locale } : {}),
        ...(translations ? { translations } : {}),
        ...(translationOverrides ? { translationOverrides } : {}),
        ...resolveCimulateOverrideOptions(config),
        // Forwarded only when set.
        ...(cc_headerConfig && typeof cc_headerConfig === 'object' ? { headerConfig: cc_headerConfig } : {}),
        ...(cc_suggestionButtonConfig && typeof cc_suggestionButtonConfig === 'object'
            ? { suggestionButtonConfig: cc_suggestionButtonConfig }
            : {}),
        ...(cc_promptsConfig && typeof cc_promptsConfig === 'object' ? { promptsConfig: cc_promptsConfig } : {}),
        ...(cc_messageAlignment ? { messageAlignment: cc_messageAlignment } : {}),
        ...(autoScroll !== undefined ? { autoScroll } : {}),
        ...(openLinksInNewTab !== undefined ? { openLinksInNewTab } : {}),
        ...(showProductDescription !== undefined ? { showProductDescription } : {}),
        ...(progressStepsLimit !== undefined ? { progressStepsLimit } : {}),
    };
}

/**
 * Validates that a URL is served from a trusted Commerce Client domain.
 */
export function validateCimulateDomain(url: string): boolean {
    try {
        const { hostname } = new URL(url);
        return TRUSTED_CIMULATE_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
    } catch {
        return false;
    }
}

/**
 * Validates the Cimulate configuration. Required fields: scrt2Url, salesforceOrgId,
 * esDeveloperName, and commerceClientScriptSourceUrl.
 */
export function validateCimulateConfig(config: unknown): config is CimulateConfig {
    if (!config || typeof config !== 'object') {
        logger.error('Cimulate configuration must be an object.');
        return false;
    }

    const typedConfig = config as Record<string, unknown>;

    const requiredValues: Record<string, unknown> = {
        scrt2Url: typedConfig.scrt2Url,
        salesforceOrgId: typedConfig.salesforceOrgId,
        esDeveloperName: typedConfig.esDeveloperName,
        commerceClientScriptSourceUrl: typedConfig.commerceClientScriptSourceUrl,
    };

    const isValid = Object.values(requiredValues).every((value) => typeof value === 'string' && value.trim() !== '');

    if (!isValid) {
        logger.error(
            'Invalid Cimulate config. Required: scrt2Url, salesforceOrgId, esDeveloperName, and commerceClientScriptSourceUrl.'
        );
        return false;
    }

    if (!validateCimulateDomain(typedConfig.commerceClientScriptSourceUrl as string)) {
        logger.error(
            'Commerce Client script URL must be from a trusted cimulate.ai or sfcc-store-internal.net domain.'
        );
        return false;
    }

    return true;
}

/**
 * Checks if Cimulate is enabled via config. Does NOT gate on `typeof window`
 * so that server and client return the same value (avoids hydration mismatch).
 */
export function isCimulateEnabled(enabled: string | boolean | undefined): boolean {
    return enabled === 'true' || enabled === true;
}

/** Per-org connection fields (set via the env var) that must all be non-empty strings for the shopper agent to be enabled. */
const DYNAMIC_SHOPPER_AGENT_FIELDS = [
    'commerceClientScriptSourceUrl',
    'scrt2Url',
    'salesforceOrgId',
    'esDeveloperName',
] as const satisfies ReadonlyArray<keyof CimulateConfig>;

/** True when every dynamic connection field is a non-empty string. */
export function hasDynamicShopperAgentFields(config: Partial<CimulateConfig> | undefined | null): boolean {
    if (!config) return false;
    return DYNAMIC_SHOPPER_AGENT_FIELDS.every((key) => {
        const value = config[key];
        return typeof value === 'string' && value.trim() !== '';
    });
}

// Cache per input object so the resolved config keeps a stable identity across renders.
const resolvedConfigCache = new WeakMap<CimulateConfig, CimulateConfig>();

/** Returns the env-var value when it is set (not `undefined`, `null`, or `''`), else the fallback. */
function orDefault<T>(value: T | undefined | null, fallback: T): T {
    return value === undefined || value === null || value === '' ? fallback : value;
}

/**
 * Fills each `SHOPPER_AGENT_DEFAULTS` key the env-var config leaves unset, then derives `enabled`:
 * the env value when set, else the default — and `false` unless every connection field is set.
 */
function withShopperAgentDefaults(config: CimulateConfig): CimulateConfig {
    const cached = resolvedConfigCache.get(config);
    if (cached) return cached;
    const resolved: CimulateConfig = {
        ...config,
        enabled:
            isCimulateEnabled(orDefault(config.enabled, SHOPPER_AGENT_DEFAULTS.enabled)) &&
            hasDynamicShopperAgentFields(config),
        commerceClientDisplayMode: orDefault(
            config.commerceClientDisplayMode,
            SHOPPER_AGENT_DEFAULTS.commerceClientDisplayMode
        ),
        commerceClientPanelWidth: orDefault(
            config.commerceClientPanelWidth,
            SHOPPER_AGENT_DEFAULTS.commerceClientPanelWidth
        ),
        commerceClientLogoUrl: orDefault(config.commerceClientLogoUrl, SHOPPER_AGENT_DEFAULTS.commerceClientLogoUrl),
    };
    resolvedConfigCache.set(config, resolved);
    return resolved;
}

/**
 * Resolves the effective Shopper Agent configuration from the app config, preferring
 * the new `commerce.shopperAgent` (`PUBLIC__app__commerce__shopperAgent`) over the
 * legacy top-level `cimulateAgent` (`PUBLIC__app__cimulateAgent`).
 *
 * Precedence:
 *   1. `commerce.shopperAgent` when any required connection field is set. The shipped
 *      default leaves them all empty. A partial config stays selected (and disabled)
 *      rather than falling back to a complete legacy config.
 *   2. Otherwise the legacy top-level `cimulateAgent`, if any.
 *
 * The returned config fills unset display settings from `SHOPPER_AGENT_DEFAULTS` (env-var values
 * win) and carries a boolean `enabled`: the env-var `enabled` when set, else
 * `SHOPPER_AGENT_DEFAULTS.enabled` — and `false` unless every required connection field is set.
 *
 * Returning `undefined` means neither key is configured.
 */
export function resolveShopperAgentConfig<
    T extends {
        commerce?: { shopperAgent?: CimulateConfig };
        cimulateAgent?: CimulateConfig;
    },
>(appConfig: T | undefined | null): CimulateConfig | undefined {
    if (!appConfig) return undefined;
    const preferred = appConfig.commerce?.shopperAgent;
    const selected = preferred && isShopperAgentPopulated(preferred) ? preferred : appConfig.cimulateAgent;
    return selected ? withShopperAgentDefaults(selected) : undefined;
}

/** True when any connection field is set, i.e. the merchant chose the new env var. */
function isShopperAgentPopulated(cfg: CimulateConfig): boolean {
    return DYNAMIC_SHOPPER_AGENT_FIELDS.some((key) => {
        const value = cfg[key];
        return typeof value === 'string' && value.trim() !== '';
    });
}

/** Blocks SDK actions during a context transition and optionally discards actions from the old context. */
export function setCimulateActionsBlocked(blocked: boolean, discardPending = false): void {
    cimulateActionsBlocked = blocked;
    if (discardPending) {
        pendingOpen = false;
        pendingMessage = null;
    }
}

/** Remembers an open request across deferred widget loading. */
export function hasPendingCimulateOpenIntent(): boolean {
    return pendingOpen;
}

/** Lets conversation setup engage the SDK while the first host message stays queued. */
export function subscribeCimulateOpenIntent(listener: () => void): () => void {
    openIntentListeners.add(listener);
    return () => {
        openIntentListeners.delete(listener);
    };
}

/**
 * Opens the Commerce Client widget via the Cimulate SDK.
 * If the SDK hasn't loaded yet, queues the request for when it becomes available.
 */
export function openCimulateWidget(show = true): void {
    if (!onClient) return;
    if (show) {
        pendingOpen = true;
        for (const notify of openIntentListeners) notify();
    }
    if (cimulateActionsBlocked) {
        pendingOpen = show;
        return;
    }

    try {
        const components = window.CimulateMessaging?.eventHandlers?.components;
        if (components && typeof components.toggleWidgetOpen === 'function') {
            pendingOpen = false;
            components.toggleWidgetOpen(show);
        } else {
            pendingOpen = show;
        }
    } catch (error) {
        logger.error('Error toggling Cimulate widget', { error });
    }
}

/** The SDK resolves completed turns separately from rejected calls made before mounting. */
export type CimulateSendMessageResult =
    | { outcome: 'success' }
    | { outcome: 'failure'; message: string }
    | { outcome: 'timeout' };

type CimulateSendMessage = (message: string) => Promise<CimulateSendMessageResult>;

function getCimulateSendMessage(): CimulateSendMessage | undefined {
    const sdk = window.CimulateMessaging;
    const session = sdk?.eventHandlers?.session;
    if (typeof session?.sendMessage === 'function') return session.sendMessage.bind(session);
    if (typeof sdk?.sendMessage === 'function') return sdk.sendMessage.bind(sdk);
    return undefined;
}

/** Never retry an uncertain turn or log SDK responses, which can contain shopper data. */
function sendCimulateMessage(send: CimulateSendMessage, message: string): void {
    const rejected = (): void => {
        logger.error('Cimulate message send failed', { code: 'MESSAGE_SEND_REJECTED' });
    };
    try {
        void send(message).then((result) => {
            if (result.outcome === 'failure') {
                logger.error('Cimulate message send failed', { code: 'MESSAGE_SEND_FAILED' });
            } else if (result.outcome === 'timeout') {
                logger.error('Cimulate message send failed', { code: 'MESSAGE_SEND_TIMEOUT' });
            }
        }, rejected);
    } catch {
        rejected();
    }
}

/**
 * Flushes any pending open request queued before the SDK was ready.
 * Called by CimulateWindow after widget injection completes.
 */
export function flushPendingCimulateActions(): void {
    if (cimulateActionsBlocked) return;

    if (pendingOpen) {
        pendingOpen = false;
        openCimulateWidget(true);
    }
    if (pendingMessage) {
        const message = pendingMessage;
        const send = getCimulateSendMessage();
        if (typeof send === 'function') {
            pendingMessage = null;
            sendCimulateMessage(send, message);
        }
    }
}

/**
 * Opens the Cimulate (Commerce Client) agent widget.
 * Dispatches the load event first so the chunk loads eagerly if idle hasn't fired yet.
 */
export function openAgentWidget(): void {
    if (!onClient) return;

    try {
        window.dispatchEvent(new Event(CIMULATE_LOAD_EVENT));
        openCimulateWidget(true);
    } catch (error) {
        logger.error('Error opening agent widget', { error });
    }
}

/**
 * Opens the Commerce Client widget and sends a shopper message.
 * If the SDK hasn't loaded yet, queues the message for when it becomes available.
 */
export function openAgentWidgetAndSendMessage(message: string): void {
    if (!onClient) return;

    try {
        window.dispatchEvent(new Event(CIMULATE_LOAD_EVENT));
        openCimulateWidget(true);
        if (cimulateActionsBlocked) {
            pendingMessage = message;
            return;
        }
        const send = getCimulateSendMessage();
        if (typeof send === 'function') {
            sendCimulateMessage(send, message);
        } else {
            pendingMessage = message;
        }
    } catch (error) {
        logger.error('Error opening agent widget with message', { error });
    }
}

/** Custom event to trigger Cimulate chunk load when user interacts before idle. */
export const CIMULATE_LOAD_EVENT = 'cimulate:load';

declare global {
    interface Window {
        CimulateMessaging?: {
            CIMULATE_WIDGET_READY_EVENT?: string;
            injectMessagingWidget: (options: Record<string, unknown>) => void;
            getAuthLinkKey?: () => Promise<string>;
            sendMessage?: CimulateSendMessage;
            eventHandlers?: {
                cart?: {
                    update?: (cart: WidgetCart) => void;
                };
                session?: {
                    /** Widget 1.39.0+. Ends the conversation and clears the transcript without starting a new one. */
                    endConversation?: () => Promise<void> | void;
                    /** Clears the current conversation and starts a new one through prechat. */
                    resetConversation?: () => Promise<void> | void;
                    sendMessage?: CimulateSendMessage;
                };
                components?: {
                    toggleWidgetOpen?: (show: boolean) => void;
                    /** Minimizing also closes; the widget renders its launcher only while minimized. */
                    toggleWidgetMinimized?: (minimized: boolean) => void;
                };
            };
        };
    }
}
