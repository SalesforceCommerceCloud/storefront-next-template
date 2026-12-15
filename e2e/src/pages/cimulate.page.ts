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

const { I } = inject();
import {
    CIMULATE_E2E_CONFIG,
    CIMULATE_E2E_CREATION_HISTORY_KEY,
    type CapturedCimulateCreation,
} from '../utils/cimulate-stub';

const conversationIdKey = `cim_af_conv_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
const conversationTokenKey = `cim_af_ct_${CIMULATE_E2E_CONFIG.salesforceOrgId}_${CIMULATE_E2E_CONFIG.esDeveloperName}`;
const metadataKey = `${conversationIdKey}_context_session`;

interface StorefrontContext {
    siteId: string;
    localeId: string;
    currency: string;
}

interface ContextSession {
    context: StorefrontContext;
    revision: number;
    conversation?: { id: string; shopperKey?: string };
}

/** Call counters recorded on `window.__cimulateFake` by the fake Commerce Client bundle. */
interface CimulateFakeState {
    injectCalls: number;
    authLinkKeyCalls: number;
    completedTokenBridgeCalls: number;
    endConversationCalls: number;
    endingConversation: boolean;
    resetConversationCalls: number;
    currentConversationId?: string;
    initialized: boolean;
    creationRoutingAttributes: Record<string, unknown>[];
    createdConversations: { conversationId: string; routingAttributes: Record<string, unknown> }[];
    sentMessages: { conversationId: string; message: string }[];
}

interface CimulateFakeWindow extends Window {
    __cimulateFake?: CimulateFakeState & { startConversation: () => void };
    CimulateMessaging?: {
        eventHandlers: {
            session: {
                sendMessage: (
                    message: string
                ) => Promise<{ outcome: 'success' } | { outcome: 'failure'; message: string } | { outcome: 'timeout' }>;
            };
        };
    };
    __APP_CONFIG__?: {
        commerce: {
            sites: {
                id: string;
                defaultLocale: string;
                supportedCurrencies: string[];
                supportedLocales: { id: string }[];
            }[];
        };
        siteAliasMap?: Record<string, string>;
        localeAliasMap?: Record<string, string>;
        url?: { prefix?: string };
    };
}

/**
 * Cimulate (Commerce Client) Widget Page Object
 * Reads state the fake bundle (`cimulate-stub.ts`) records on `window.__cimulateFake`,
 * and inspects the widget container it injects into.
 */
class CimulatePage {
    locators = {
        widgetContainer: locate('[data-testid="cimulate-agent-widget"]').as('Cimulate Widget Container'),
        fakeMessage: locate('[data-testid="cimulate-fake-message"]').as('Cimulate Fake Chat Message'),
        openChatButton: locate('[data-testid="header-chat-pill"]').as('Header Chat Button'),
        nativeLauncher: locate('.cim-widget-minimized-button').as('Native Shopper Assistant Launcher'),
        currencySelector: locate('select[aria-label^="Currency"]').as('Currency Selector'),
        localeSelector: locate('select[aria-label^="Language"]').as('Language Selector'),
    };

    async openWidget(): Promise<void> {
        await I.usePlaywrightTo(
            'open the shopper assistant from storefront or minimal auth chrome',
            async ({ page }) => {
                // SDK injection proves client hydration has attached the header action on a freshly loaded shell.
                await page.waitForFunction(() => ((window as CimulateFakeWindow).__cimulateFake?.injectCalls ?? 0) > 0);
                const header = page.getByTestId('header-chat-pill');
                if (await header.count()) await header.click();
                else await page.locator('.cim-widget-minimized-button').click();
            }
        );
    }

    reload(): void {
        I.refreshPage();
    }

    selectCurrency(currency: string): void {
        I.selectOption(this.locators.currencySelector, currency);
    }

    async selectLocale(locale: string): Promise<void> {
        await I.usePlaywrightTo('select a storefront language with a full navigation', async ({ page }) => {
            // The fetcher redirect can change the URL before LocaleSwitcher reloads the document.
            await Promise.all([
                page.waitForEvent('load'),
                page.locator('select[aria-label^="Language"]').selectOption(locale),
            ]);
            await page.waitForFunction(
                ({ key, expectedLocale }: { key: string; expectedLocale: string }) =>
                    JSON.parse(sessionStorage.getItem(key) ?? '{}').context?.localeId === expectedLocale,
                { key: metadataKey, expectedLocale: locale }
            );
        });
    }

    async navigateToSite(siteId: string): Promise<void> {
        await I.usePlaywrightTo(
            'navigate to a site using public configured aliases and URL prefix',
            async ({ page }) => {
                const target = await page.evaluate((id: string) => {
                    const config = (window as CimulateFakeWindow).__APP_CONFIG__;
                    const site = config?.commerce.sites.find((candidate) => candidate.id === id);
                    if (!site) return '';
                    const prefix = (config?.url?.prefix ?? '/:siteId/:localeId')
                        .replace(':siteId', config?.siteAliasMap?.[site.id] ?? site.id)
                        .replace(':localeId', config?.localeAliasMap?.[site.defaultLocale] ?? site.defaultLocale);
                    return new URL(`${prefix}/`, window.location.origin).href;
                }, siteId);
                await page.goto(target);
            }
        );
    }

    async getContextSession(): Promise<ContextSession> {
        return await (I.usePlaywrightTo(
            'read the current provider context recorded by the eager host',
            async ({ page }) => {
                await page.waitForFunction((key: string) => sessionStorage.getItem(key) !== null, metadataKey);
                return await page.evaluate(
                    (key: string) => JSON.parse(sessionStorage.getItem(key) ?? '{}'),
                    metadataKey
                );
            }
        ) as unknown as Promise<ContextSession>);
    }

    async getContextOptions() {
        const session = await this.getContextSession();
        return await (I.usePlaywrightTo('read public supported storefront contexts', async ({ page }) => {
            return await page.evaluate((context: StorefrontContext) => {
                const sites = (window as CimulateFakeWindow).__APP_CONFIG__?.commerce.sites ?? [];
                const site = sites.find((candidate) => candidate.id === context.siteId);
                return {
                    context,
                    selectedLocale: document.querySelector<HTMLSelectElement>('select[aria-label^="Language"]')?.value,
                    currencies: site?.supportedCurrencies ?? [],
                    locales: Array.from(
                        document.querySelector<HTMLSelectElement>('select[aria-label^="Language"]')?.options ?? []
                    ).map((option) => option.value),
                    siteIds: sites.map((candidate) => candidate.id),
                };
            }, session.context);
        }) as unknown as Promise<{
            context: StorefrontContext;
            selectedLocale?: string;
            currencies: string[];
            locales: string[];
            siteIds: string[];
        }>);
    }

    async sendFakeMessage(message: string): Promise<void> {
        await I.usePlaywrightTo('send through the fake SDK and capture its conversation ID', async ({ page }) => {
            await page.evaluate(
                (text: string) =>
                    (window as CimulateFakeWindow).CimulateMessaging?.eventHandlers.session.sendMessage(text),
                message
            );
        });
    }

    async getSettledConversation(previousId?: string, minLinkCalls: number = 1): Promise<CimulateFakeState> {
        await I.usePlaywrightTo('observe the engaged conversation and completed identity link', async ({ page }) => {
            await page
                .waitForFunction(
                    ({ previous, minLinks }: { previous?: string; minLinks: number }) => {
                        const state = (window as CimulateFakeWindow).__cimulateFake;
                        return (
                            !!state?.initialized &&
                            !!state.currentConversationId &&
                            state.currentConversationId !== previous &&
                            state.authLinkKeyCalls >= minLinks &&
                            state.completedTokenBridgeCalls >= state.authLinkKeyCalls
                        );
                    },
                    { previous: previousId, minLinks: minLinkCalls }
                )
                .catch(async (error: unknown) => {
                    const diagnostic = await page.evaluate(() => {
                        const state = (window as CimulateFakeWindow).__cimulateFake;
                        return {
                            conversationId: state?.currentConversationId,
                            initialized: state?.initialized,
                            authLinkKeyCalls: state?.authLinkKeyCalls,
                            completedTokenBridgeCalls: state?.completedTokenBridgeCalls,
                            quarantined: !!document.querySelector('[data-cimulate-quarantine]'),
                        };
                    });
                    throw new Error(`Conversation did not settle: ${JSON.stringify(diagnostic)}`, { cause: error });
                });
        });
        return await this.getFakeState();
    }

    /** Reads the actual creation's prechat fields even when navigation resumed it in a new document. */
    async getCreatedConversation(conversationId: string | undefined): Promise<CapturedCimulateCreation | undefined> {
        return await (I.usePlaywrightTo('read prechat captured for this created conversation', async ({ page }) => {
            return await page.evaluate(
                ({ key, id }: { key: string; id: string | undefined }) => {
                    const creations: CapturedCimulateCreation[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
                    return creations.find((creation) => creation.conversationId === id);
                },
                { key: CIMULATE_E2E_CREATION_HISTORY_KEY, id: conversationId }
            );
        }) as unknown as Promise<CapturedCimulateCreation | undefined>);
    }

    /** Reads the fake bundle's call counters. Missing fields default to 0 (bundle not yet loaded). */
    async getFakeState(): Promise<CimulateFakeState> {
        return await (I.usePlaywrightTo('read Cimulate fake bundle state', async ({ page }) => {
            return await page.evaluate(() => {
                const w = window as CimulateFakeWindow;
                return {
                    injectCalls: w.__cimulateFake?.injectCalls ?? 0,
                    authLinkKeyCalls: w.__cimulateFake?.authLinkKeyCalls ?? 0,
                    completedTokenBridgeCalls: w.__cimulateFake?.completedTokenBridgeCalls ?? 0,
                    endConversationCalls: w.__cimulateFake?.endConversationCalls ?? 0,
                    endingConversation: w.__cimulateFake?.endingConversation ?? false,
                    resetConversationCalls: w.__cimulateFake?.resetConversationCalls ?? 0,
                    currentConversationId: w.__cimulateFake?.currentConversationId,
                    initialized: w.__cimulateFake?.initialized ?? false,
                    creationRoutingAttributes: w.__cimulateFake?.creationRoutingAttributes ?? [],
                    createdConversations: w.__cimulateFake?.createdConversations ?? [],
                    sentMessages: w.__cimulateFake?.sentMessages ?? [],
                };
            });
        }) as unknown as Promise<CimulateFakeState>);
    }

    /** Observes completed bridge calls and reset, then snapshots after a bounded 1s duplicate window. */
    async getSettledFakeState(
        count: number,
        endConversationCount: number = 0,
        timeoutMs: number = 10000
    ): Promise<CimulateFakeState> {
        await (I.usePlaywrightTo('observe settled Cimulate identity links', async ({ page }) => {
            const complete = ({ links, ends }: { links: number; ends: number }): boolean => {
                const state = (window as CimulateFakeWindow).__cimulateFake;
                return (
                    !!state &&
                    state.authLinkKeyCalls >= links &&
                    state.completedTokenBridgeCalls >= state.authLinkKeyCalls &&
                    state.endConversationCalls >= ends &&
                    !state.endingConversation
                );
            };
            const expected = { links: count, ends: endConversationCount };
            await page.waitForFunction(complete, expected, { timeout: timeoutMs });
            await new Promise((resolve) => setTimeout(resolve, 1000));
            await page.waitForFunction(complete, expected, { timeout: timeoutMs });
        }) as unknown as Promise<void>);
        return await this.getFakeState();
    }

    /** Explicitly starts a fake conversation; ending one never starts a replacement. */
    async startFreshConversation(): Promise<void> {
        await (I.usePlaywrightTo('start a fresh Cimulate fake conversation', async ({ page }) => {
            await page.evaluate(() => {
                (window as CimulateFakeWindow).__cimulateFake?.startConversation();
            });
        }) as unknown as Promise<void>);
    }

    async isWidgetContainerPresent(): Promise<boolean> {
        const count = await (I.usePlaywrightTo('inspect the SDK host DOM presence', async ({ page }) => {
            return await page.getByTestId('cimulate-agent-widget').count();
        }) as unknown as Promise<number>);
        return count > 0;
    }

    async isFakeChatMessageVisible(): Promise<boolean> {
        const count = await I.grabNumberOfVisibleElements(this.locators.fakeMessage);
        return count > 0;
    }

    /**
     * Clears the Commerce Client's stored conversation keys so the next widget-ready
     * event is treated as a brand-new conversation. Must be called after a navigation has
     * loaded the storefront origin (storage access errors on an unloaded page).
     */
    async clearConversationState(): Promise<void> {
        await (I.usePlaywrightTo('clear Cimulate conversation storage', async ({ page }) => {
            await page.evaluate(
                (keys: string[]) => {
                    for (const store of [localStorage, sessionStorage]) {
                        for (const key of keys) store.removeItem(key);
                    }
                },
                [conversationIdKey, conversationTokenKey, metadataKey, CIMULATE_E2E_CREATION_HISTORY_KEY]
            );
        }) as unknown as Promise<void>);
    }
}

export = new CimulatePage();
