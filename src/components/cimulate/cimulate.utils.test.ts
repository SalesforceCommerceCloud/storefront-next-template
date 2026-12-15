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
import { afterEach, describe, expect, it, test, vi } from 'vitest';
import {
    buildMessagingWidgetOptions,
    flushPendingCimulateActions,
    hasDynamicShopperAgentFields,
    normalizeCimulateLocale,
    openAgentWidgetAndSendMessage,
    resolveShopperAgentConfig,
    SHOPPER_AGENT_DEFAULTS,
    type CimulateConfig,
} from './cimulate.utils';

const populated: CimulateConfig = {
    commerceClientScriptSourceUrl: 'https://cdn.example.cimulate.ai/widget.umd.js',
    scrt2Url: 'https://scrt2.example.salesforce.com',
    salesforceOrgId: 'org-A',
    esDeveloperName: 'ES_A',
};

const legacy: CimulateConfig = {
    commerceClientScriptSourceUrl: 'https://cdn.legacy.cimulate.ai/widget.umd.js',
    scrt2Url: 'https://scrt2.legacy.salesforce.com',
    salesforceOrgId: 'org-B',
    esDeveloperName: 'ES_B',
};

const emptyDefault: CimulateConfig = {
    commerceClientScriptSourceUrl: '',
    scrt2Url: '',
    salesforceOrgId: '',
    esDeveloperName: '',
};

describe('openAgentWidgetAndSendMessage', () => {
    afterEach(() => {
        window.CimulateMessaging = {
            injectMessagingWidget: vi.fn(),
            eventHandlers: {
                components: { toggleWidgetOpen: vi.fn() },
                messaging: { sendMessage: vi.fn() },
            },
        };
        flushPendingCimulateActions();
        delete window.CimulateMessaging;
    });

    test('opens the widget and sends when the SDK is ready', () => {
        const sendMessage = vi.fn();
        const toggleWidgetOpen = vi.fn();
        window.CimulateMessaging = {
            injectMessagingWidget: vi.fn(),
            eventHandlers: {
                components: { toggleWidgetOpen },
                messaging: { sendMessage },
            },
        };

        openAgentWidgetAndSendMessage('Help me find a watch.');

        expect(toggleWidgetOpen).toHaveBeenCalledWith(true);
        expect(sendMessage).toHaveBeenCalledWith('Help me find a watch.');
    });

    test('queues the message until the SDK is flushed', () => {
        const sendMessage = vi.fn();
        openAgentWidgetAndSendMessage('queued');
        expect(sendMessage).not.toHaveBeenCalled();

        window.CimulateMessaging = {
            injectMessagingWidget: vi.fn(),
            eventHandlers: {
                components: { toggleWidgetOpen: vi.fn() },
                messaging: { sendMessage },
            },
        };
        flushPendingCimulateActions();
        expect(sendMessage).toHaveBeenCalledWith('queued');
    });
});

describe('SHOPPER_AGENT_DEFAULTS', () => {
    it('defines every static setting in one place', () => {
        expect(SHOPPER_AGENT_DEFAULTS).toEqual({
            enabled: true,
            commerceClientDisplayMode: 'panel',
            commerceClientPanelWidth: '420px',
            commerceClientLogoUrl: '/images/shopper-agent-logo.svg',
        });
    });
});

describe('hasDynamicShopperAgentFields', () => {
    it('is true when every required field is a non-empty string', () => {
        expect(hasDynamicShopperAgentFields(populated)).toBe(true);
    });

    it.each([
        'commerceClientScriptSourceUrl',
        'scrt2Url',
        'salesforceOrgId',
        'esDeveloperName',
    ] as const)('is false when %s is missing or blank', (key) => {
        expect(hasDynamicShopperAgentFields({ ...populated, [key]: '' })).toBe(false);
        expect(hasDynamicShopperAgentFields({ ...populated, [key]: '   ' })).toBe(false);
        expect(hasDynamicShopperAgentFields({ ...populated, [key]: undefined })).toBe(false);
    });

    it('is false for a missing config', () => {
        expect(hasDynamicShopperAgentFields(undefined)).toBe(false);
        expect(hasDynamicShopperAgentFields(null)).toBe(false);
    });
});

describe('resolveShopperAgentConfig', () => {
    it('returns commerce.shopperAgent when it is populated', () => {
        const result = resolveShopperAgentConfig({
            commerce: { shopperAgent: populated },
            cimulateAgent: legacy,
        });
        expect(result).toEqual({ ...populated, ...SHOPPER_AGENT_DEFAULTS, enabled: true });
    });

    it('falls back to legacy cimulateAgent when commerce.shopperAgent is missing', () => {
        const result = resolveShopperAgentConfig({ cimulateAgent: legacy });
        expect(result).toEqual({ ...legacy, ...SHOPPER_AGENT_DEFAULTS, enabled: true });
    });

    it('falls back to legacy cimulateAgent when commerce.shopperAgent is the empty default', () => {
        // The shipped default has an empty scriptSourceUrl. The resolver must not treat that
        // as "user set the new env var" and shadow the legacy value.
        const result = resolveShopperAgentConfig({
            commerce: { shopperAgent: emptyDefault },
            cimulateAgent: legacy,
        });
        expect(result).toEqual({ ...legacy, ...SHOPPER_AGENT_DEFAULTS, enabled: true });
    });

    it('prefers commerce.shopperAgent when only commerceClientScriptSourceUrl is set, but leaves it disabled', () => {
        const shopperAgent: CimulateConfig = {
            ...emptyDefault,
            commerceClientScriptSourceUrl: 'https://cdn.example.cimulate.ai/widget.umd.js',
        };
        const result = resolveShopperAgentConfig({
            commerce: { shopperAgent },
            cimulateAgent: legacy,
        });
        expect(result).toEqual({ ...shopperAgent, ...SHOPPER_AGENT_DEFAULTS, enabled: false });
    });

    it('keeps an incomplete commerce.shopperAgent selected instead of falling back to a complete legacy config', () => {
        const shopperAgent: CimulateConfig = { ...populated, commerceClientScriptSourceUrl: '' };
        const result = resolveShopperAgentConfig({
            commerce: { shopperAgent },
            cimulateAgent: legacy,
        });
        expect(result).toEqual({ ...shopperAgent, ...SHOPPER_AGENT_DEFAULTS, enabled: false });
    });

    it('returns undefined when neither is set', () => {
        expect(resolveShopperAgentConfig({})).toBeUndefined();
        expect(resolveShopperAgentConfig(undefined)).toBeUndefined();
        expect(resolveShopperAgentConfig(null)).toBeUndefined();
    });

    it('returns commerce.shopperAgent when legacy is absent', () => {
        const result = resolveShopperAgentConfig({ commerce: { shopperAgent: populated } });
        expect(result).toEqual({ ...populated, ...SHOPPER_AGENT_DEFAULTS, enabled: true });
    });

    it('enables the agent by default when every required field is set and the env var has no enabled', () => {
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: populated } })?.enabled).toBe(true);
    });

    it.each([false, 'false'])('keeps the agent off when the env var sets enabled to %j', (enabled) => {
        const envDisabled: CimulateConfig = { ...populated, enabled };
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: envDisabled } })?.enabled).toBe(false);
        expect(resolveShopperAgentConfig({ cimulateAgent: { ...legacy, enabled } })?.enabled).toBe(false);
    });

    it('falls back to the default when the env var sets enabled to an empty string', () => {
        const envBlank: CimulateConfig = { ...populated, enabled: '' };
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: envBlank } })?.enabled).toBe(true);
    });

    it('disables the agent when a required field is missing, even if the env var says enabled', () => {
        const envEnabled: CimulateConfig = { ...populated, enabled: true, esDeveloperName: '' };
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: envEnabled } })?.enabled).toBe(false);
        const legacyMissing: CimulateConfig = { ...legacy, scrt2Url: '' };
        expect(resolveShopperAgentConfig({ cimulateAgent: legacyMissing })?.enabled).toBe(false);
    });

    it('keeps display settings supplied through the env var', () => {
        const envDisplay: CimulateConfig = {
            ...populated,
            commerceClientDisplayMode: 'modal',
            commerceClientPanelWidth: '999px',
            commerceClientLogoUrl: 'https://cdn.example.cimulate.ai/env-logo.svg',
        };
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: envDisplay } })).toMatchObject({
            commerceClientDisplayMode: 'modal',
            commerceClientPanelWidth: '999px',
            commerceClientLogoUrl: 'https://cdn.example.cimulate.ai/env-logo.svg',
        });
    });

    it('fills display settings the env var leaves unset or empty from the defaults', () => {
        const envPartial: CimulateConfig = {
            ...populated,
            commerceClientPanelWidth: '',
            commerceClientDisplayMode: 'dialog',
        };
        expect(resolveShopperAgentConfig({ commerce: { shopperAgent: envPartial } })).toMatchObject({
            commerceClientDisplayMode: 'dialog',
            commerceClientPanelWidth: SHOPPER_AGENT_DEFAULTS.commerceClientPanelWidth,
            commerceClientLogoUrl: SHOPPER_AGENT_DEFAULTS.commerceClientLogoUrl,
        });
    });

    it('returns a stable object for the same input so memoized consumers do not re-run', () => {
        const appConfig = { commerce: { shopperAgent: populated } };
        expect(resolveShopperAgentConfig(appConfig)).toBe(resolveShopperAgentConfig(appConfig));
    });

    it('does not mutate the input config', () => {
        const input: CimulateConfig = { ...populated };
        resolveShopperAgentConfig({ commerce: { shopperAgent: input } });
        expect(input).not.toHaveProperty('enabled');
    });
});

describe('buildMessagingWidgetOptions', () => {
    it.each([' Direct ', 'DIRECT'])('enables the widget and iframe for %s', (cc_cartTransport) => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_cartTransport: cc_cartTransport as 'direct',
            cc_storefrontCartPageUrl: '/embedded-cart',
        });
        expect(options.messagingConfig).toMatchObject({
            cartTransport: 'direct',
            storefrontCartPageUrl: '/embedded-cart',
        });
    });

    it('only forwards the cart iframe option when direct cart is enabled', () => {
        const cc_storefrontCartPageUrl = '/embedded-cart';
        expect(
            buildMessagingWidgetOptions({ ...populated, cc_storefrontCartPageUrl }).messagingConfig
        ).not.toHaveProperty('cartTransport');
        expect(
            buildMessagingWidgetOptions({ ...populated, cc_storefrontCartPageUrl }).messagingConfig
        ).not.toHaveProperty('storefrontCartPageUrl');
        expect(
            buildMessagingWidgetOptions({
                ...populated,
                cc_cartTransport: 'direct',
                cc_storefrontCartPageUrl,
            }).messagingConfig
        ).toMatchObject({ cartTransport: 'direct', storefrontCartPageUrl: '/embedded-cart' });
    });

    it.each([
        '//example.com/cart',
        '/\\example.com/cart',
        'http://example.com/cart',
        'https://user@example.com/cart',
    ])('ignores unsafe cart iframe URL %s', (cc_storefrontCartPageUrl) => {
        expect(
            buildMessagingWidgetOptions({
                ...populated,
                cc_cartTransport: 'direct',
                cc_storefrontCartPageUrl,
            }).messagingConfig
        ).not.toHaveProperty('storefrontCartPageUrl');
    });
    it('applies default options when no cc_ keys are set', () => {
        const options = buildMessagingWidgetOptions(populated);

        expect(options.elementId).toBe('cimulate-messaging-container');
        expect(options.mode).toBe('messaging');
        expect(options.globalClassName).toBe('commerce-client-shopper-agent');
        expect(options.isDevelopment).toBe(false);
        // Connection fields go to messagingConfig; the defaulted knobs fill the rest.
        expect(options.messagingConfig).toMatchObject({
            scrt2Url: 'https://scrt2.example.salesforce.com',
            orgId: 'org-A',
            esDeveloperName: 'ES_A',
            capabilitiesVersion: '65',
            enableDownloadTranscript: true,
            enableEscalationToAgent: false,
        });
        // 'panel' renders as a full-height dialog.
        expect(options.componentConfig).toEqual({
            isOpen: false,
            isMinimized: true,
            type: 'dialog',
            options: {
                dialogPosition: 'bottom-right',
                dialogFullHeight: true,
                dialogWidth: '420px',
            },
        });
        expect(options).not.toHaveProperty('locale');
        expect(options).not.toHaveProperty('translations');
        expect(options).not.toHaveProperty('translationOverrides');
    });

    it('uses the active storefront locale when cc_locale is unset', () => {
        expect(buildMessagingWidgetOptions(populated, 'fr-FR').locale).toBe('fr-FR');
    });

    it('normalizes locale identifiers and gives an explicit cc_locale precedence', () => {
        const options = buildMessagingWidgetOptions({ ...populated, cc_locale: 'pt_BR' }, 'fr_FR');
        expect(options.locale).toBe('pt-BR');
        expect(normalizeCimulateLocale(' zh_Hant_TW ')).toBe('zh-Hant-TW');
    });

    it('falls back to the storefront locale when cc_locale is empty or invalid', () => {
        expect(buildMessagingWidgetOptions({ ...populated, cc_locale: '  ' }, 'de_DE').locale).toBe('de-DE');
        expect(buildMessagingWidgetOptions({ ...populated, cc_locale: 42 as unknown as string }, 'it-IT').locale).toBe(
            'it-IT'
        );
    });

    it('forwards valid translation catalogs without manufacturing unset values', () => {
        const translations = { common: { close: 'Fermer' } };
        const translationOverrides = { searchBar: { placeholder: 'Parlez-nous' } };
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_translations: translations,
            cc_translationOverrides: translationOverrides,
        });

        expect(options.translations).toBe(translations);
        expect(options.translationOverrides).toBe(translationOverrides);
    });

    it('omits null-like and non-object translation catalogs so auto-locale can fetch from the CDN', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_translations: null as unknown as Record<string, unknown>,
            cc_translationOverrides: [] as unknown as Record<string, unknown>,
        });

        expect(options).not.toHaveProperty('translations');
        expect(options).not.toHaveProperty('translationOverrides');
    });

    it('does not set routingAttributes or showProductCaptions on messagingConfig when unset', () => {
        const { messagingConfig } = buildMessagingWidgetOptions(populated);
        expect(messagingConfig).not.toHaveProperty('routingAttributes');
        expect(messagingConfig).not.toHaveProperty('showProductCaptions');
    });

    it('honors explicit overrides of the defaulted keys', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_capabilitiesVersion: '64',
            cc_enableDownloadTranscript: 'false',
            cc_enableEscalationToAgent: 'true',
            cc_isOpen: 'true',
            cc_widgetPosition: 'bottom-left',
            cc_dialogFullHeight: 'false',
            commerceClientPanelWidth: '520px',
        });

        expect(options.messagingConfig).toMatchObject({
            capabilitiesVersion: '64',
            enableDownloadTranscript: false,
            enableEscalationToAgent: true,
        });
        expect(options.componentConfig).toEqual({
            isOpen: true,
            isMinimized: false,
            type: 'dialog',
            options: {
                dialogPosition: 'bottom-left',
                dialogFullHeight: false,
                dialogWidth: '520px',
            },
        });
    });

    it('omits optional pass-throughs when unset', () => {
        const options = buildMessagingWidgetOptions(populated);
        expect(options).not.toHaveProperty('messageAlignment');
        expect(options).not.toHaveProperty('autoScroll');
        expect(options).not.toHaveProperty('openLinksInNewTab');
        expect(options).not.toHaveProperty('showProductDescription');
        expect(options).not.toHaveProperty('progressStepsLimit');
        expect(options).not.toHaveProperty('headerConfig');
        expect(options).not.toHaveProperty('suggestionButtonConfig');
        expect(options).not.toHaveProperty('promptsConfig');
        expect(options).not.toHaveProperty('overrides');
        expect(options).not.toHaveProperty('overridesUrl');
    });

    it('forwards optional pass-throughs when set', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_messageAlignment: 'left',
            cc_autoScroll: 'true',
            cc_openLinksInNewTab: 'false',
            cc_showProductDescription: 'true',
            cc_progressStepsLimit: '4',
            cc_headerConfig: { title: 'Shop' },
            cc_suggestionButtonConfig: { max: 3 },
            cc_promptsConfig: { greeting: 'Hi' },
        });

        expect(options.messageAlignment).toBe('left');
        expect(options.autoScroll).toBe(true);
        expect(options.openLinksInNewTab).toBe(false);
        expect(options.showProductDescription).toBe(true);
        expect(options.progressStepsLimit).toBe(4);
        expect(options.headerConfig).toEqual({ title: 'Shop' });
        expect(options.suggestionButtonConfig).toEqual({ max: 3 });
        expect(options.promptsConfig).toEqual({ greeting: 'Hi' });
    });

    it('routes cc_showProductCaptions into messagingConfig', () => {
        const options = buildMessagingWidgetOptions({ ...populated, cc_showProductCaptions: 'true' });
        expect(options.messagingConfig.showProductCaptions).toBe(true);
    });

    it('coerces boolean-typed cc_ values, not just strings', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_isOpen: true,
            cc_autoScroll: false,
            cc_enableEscalationToAgent: true,
        });
        expect(options.componentConfig.isOpen).toBe(true);
        expect(options.autoScroll).toBe(false);
        expect(options.messagingConfig.enableEscalationToAgent).toBe(true);
    });

    it('coerces a numeric cc_progressStepsLimit and drops a non-numeric one', () => {
        expect(buildMessagingWidgetOptions({ ...populated, cc_progressStepsLimit: 6 }).progressStepsLimit).toBe(6);
        expect(buildMessagingWidgetOptions({ ...populated, cc_progressStepsLimit: 'abc' })).not.toHaveProperty(
            'progressStepsLimit'
        );
    });

    it('prefers an inline cc_overrides map over cc_overridesUrl', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_overrides: { ProductCard: 'CustomCard' },
            cc_overridesUrl: 'https://cdn.example.com/overrides.js',
        });
        expect(options.overrides).toEqual({ ProductCard: 'CustomCard' });
        expect(options).not.toHaveProperty('overridesUrl');
    });

    it('uses cc_overridesUrl when it is HTTPS and no inline overrides are set', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            cc_overridesUrl: 'https://cdn.example.com/overrides.js',
        });
        expect(options.overridesUrl).toBe('https://cdn.example.com/overrides.js');
        expect(options).not.toHaveProperty('overrides');
    });

    it('ignores a non-HTTPS cc_overridesUrl and an empty inline map', () => {
        const nonHttps = buildMessagingWidgetOptions({
            ...populated,
            cc_overridesUrl: 'http://cdn.example.com/overrides.js',
        });
        expect(nonHttps).not.toHaveProperty('overridesUrl');
        expect(nonHttps).not.toHaveProperty('overrides');

        const emptyMap = buildMessagingWidgetOptions({
            ...populated,
            cc_overrides: {},
            cc_overridesUrl: 'https://cdn.example.com/overrides.js',
        });
        // Empty inline map is not a real override — fall through to the HTTPS URL.
        expect(emptyMap.overridesUrl).toBe('https://cdn.example.com/overrides.js');
        expect(emptyMap).not.toHaveProperty('overrides');
    });

    it('keeps a non-panel display mode with its own type and position-only options', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            commerceClientDisplayMode: 'modal',
            cc_widgetPosition: 'top-right',
            cc_isOpen: 'true',
        });
        expect(options.componentConfig).toEqual({
            isOpen: true,
            isMinimized: false,
            type: 'modal',
            options: { dialogPosition: 'top-right' },
        });
    });

    it('defaults to Commerce and does not forward the removed layoutPreset option', () => {
        const options = buildMessagingWidgetOptions(populated);
        expect(options.theme).toEqual({ preset: 'commerce' });
        expect(options).not.toHaveProperty('layoutPreset');
    });

    it('passes existing flat themes through without injecting host defaults', () => {
        const options = buildMessagingWidgetOptions({ ...populated, commerceClientTheme: { primaryColor: '#ff0000' } });
        expect(options.theme).toEqual({ primaryColor: '#ff0000' });
    });

    it('forwards routingAttributes into messagingConfig when present', () => {
        const options = buildMessagingWidgetOptions({ ...populated, routingAttributes: { queue: 'sales' } });
        expect(options.messagingConfig.routingAttributes).toEqual({ queue: 'sales' });
    });

    it('falls back to the defaults for an unresolved config', () => {
        const options = buildMessagingWidgetOptions(populated);
        expect(options).not.toHaveProperty('headerText');
        expect(options).not.toHaveProperty('disclaimerMarkdown');
        expect(options.logoUrl).toBe(SHOPPER_AGENT_DEFAULTS.commerceClientLogoUrl);
        expect(options.componentConfig.type).toBe('dialog');
        expect(options.componentConfig.options.dialogWidth).toBe(SHOPPER_AGENT_DEFAULTS.commerceClientPanelWidth);
    });

    it('uses the translated labels passed by the caller', () => {
        const options = buildMessagingWidgetOptions(populated, {
            headerText: 'Ask us anything',
            disclaimerMarkdown: '_AI generated_',
        });
        expect(options.headerText).toBe('Ask us anything');
        expect(options.disclaimerMarkdown).toBe('_AI generated_');
    });

    it('prefers labels set in the env var over the translated labels', () => {
        const envLabels: CimulateConfig = {
            ...populated,
            headerText: 'From env',
            disclaimerMarkdown: 'Env disclaimer',
        };
        const options = buildMessagingWidgetOptions(envLabels, {
            headerText: 'Ask us anything',
            disclaimerMarkdown: '_AI generated_',
        });
        expect(options.headerText).toBe('From env');
        expect(options.disclaimerMarkdown).toBe('Env disclaimer');
    });

    it('prefixes a local logo path with the bundle path on Managed Runtime', () => {
        const originalDev = import.meta.env.DEV;
        import.meta.env.DEV = false;
        (window as { _BUNDLE_ID?: string })._BUNDLE_ID = '60';
        try {
            expect(buildMessagingWidgetOptions(populated).logoUrl).toBe(
                '/mobify/bundle/60/client/images/shopper-agent-logo.svg'
            );
            expect(
                buildMessagingWidgetOptions({ ...populated, commerceClientLogoUrl: 'https://cdn.example.com/logo.svg' })
                    .logoUrl
            ).toBe('https://cdn.example.com/logo.svg');
            const merchantPath = '/on/demandware.static/Sites-RefArch-Site/-/default/logo.svg';
            expect(buildMessagingWidgetOptions({ ...populated, commerceClientLogoUrl: merchantPath }).logoUrl).toBe(
                merchantPath
            );
        } finally {
            import.meta.env.DEV = originalDev;
            delete (window as { _BUNDLE_ID?: string })._BUNDLE_ID;
        }
    });

    it('passes through logoUrl and searchConfig when set', () => {
        const options = buildMessagingWidgetOptions({
            ...populated,
            commerceClientLogoUrl: 'https://cdn.example.cimulate.ai/logo.svg',
            commerceClientSearchConfig: { placeholder: 'Search…' },
        });
        expect(options.logoUrl).toBe('https://cdn.example.cimulate.ai/logo.svg');
        expect(options.searchConfig).toEqual({ placeholder: 'Search…' });
    });

    it('leaves the send button defaults to the widget and preserves explicit overrides', () => {
        expect(buildMessagingWidgetOptions(populated)).not.toHaveProperty('searchConfig');
        const options = buildMessagingWidgetOptions({
            ...populated,
            commerceClientSearchConfig: { buttonType: 'text' },
        });
        expect(options.searchConfig).toEqual({ buttonType: 'text' });
    });
});
