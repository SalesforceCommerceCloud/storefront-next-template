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
import { useEffect } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCurrency } from '@/lib/currency/use-currency';
import { buildConversationStorageKeys, type CimulateIdentitySnapshot } from './cimulate-conversation';
import { CIMULATE_LOAD_EVENT } from './cimulate.utils';
import type { PublicSessionData } from '@/lib/api/types';

const mocks = vi.hoisted(() => ({
    inject: vi.fn(),
    identity: vi.fn(),
    auth: { userType: 'guest', usid: 'guest-usid', customerId: 'guest-customer' } as PublicSessionData,
    loaderAuth: { userType: 'guest', usid: 'guest-usid', customerId: 'guest-customer' } as PublicSessionData,
    mount: vi.fn(),
    unmount: vi.fn(),
    error: vi.fn(),
    reload: vi.fn(),
    fetch: vi.fn<typeof fetch>(),
    useSite: vi.fn<typeof import('@salesforce/storefront-next-runtime/site-context').useSite>(),
}));

let CimulateAgent: typeof import('./index').default;
let SiteProvider: typeof import('@salesforce/storefront-next-runtime/site-context').SiteProvider;
let availability: typeof import('./cimulate-availability');

vi.mock('@/providers/auth', () => ({ useAuth: () => mocks.auth }));
vi.mock('react-router', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useRouteLoaderData: () => ({ clientAuth: mocks.loaderAuth }),
}));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: mocks.error }) }));
vi.mock('@/components/cimulate/cimulate-ui', async () => {
    const { useEffect: effect } = await import('react');
    return {
        default: function FakeCimulateUI({ identity }: { identity?: CimulateIdentitySnapshot }) {
            const { site, locale, currency } = mocks.useSite();
            effect(() => {
                mocks.identity(identity);
            }, [identity]);
            effect(() => {
                mocks.mount();
                return () => mocks.unmount();
            }, []);
            effect(() => {
                const raw = sessionStorage.getItem('cim_af_conv_org_agent_context_session');
                window.CimulateMessaging?.injectMessagingWidget({
                    context: { siteId: site.id, localeId: locale.id, currency },
                    session: raw ? JSON.parse(raw) : undefined,
                });
            }, [site.id, locale.id, currency]);
            return <div data-testid="cimulate-ui" />;
        },
    };
});

const config = {
    commerceClientScriptSourceUrl: 'https://cdn.example.com/messaging.js',
    scrt2Url: 'https://example.salesforce-scrt.com',
    salesforceOrgId: 'org',
    esDeveloperName: 'agent',
};
const keys = buildConversationStorageKeys(config.salesforceOrgId, config.esDeveloperName);
const metadataKey = `${keys.conversationIdKey}_context_session`;

function Harness({
    siteId = 'RefArch',
    localeId = 'en-US',
    currency = 'USD',
    restoreCurrency = false,
    loadImmediately = false,
    disabled = false,
}: {
    siteId?: string;
    localeId?: string;
    currency?: string;
    restoreCurrency?: boolean;
    loadImmediately?: boolean;
    disabled?: boolean;
}) {
    const supportedCurrencies = ['USD', 'GBP', 'EUR'];
    const restoredCurrency = useCurrency(currency, supportedCurrencies, 'currency');
    const selectedCurrency = restoreCurrency ? restoredCurrency : currency;
    const locale = { id: localeId, alias: 'locale-alias', preferredCurrency: 'USD' };
    const site = {
        id: siteId,
        alias: 'site-alias',
        defaultLocale: 'en-US',
        defaultCurrency: 'USD',
        supportedLocales: [locale],
        supportedCurrencies,
    };
    useEffect(() => {
        if (loadImmediately) window.dispatchEvent(new Event(CIMULATE_LOAD_EVENT));
    }, [loadImmediately]);
    return (
        <SiteProvider site={site} locale={locale} currency={selectedCurrency} language={localeId}>
            <output data-testid="currency">{selectedCurrency}</output>
            <CimulateAgent cimulateConfiguration={config} disabled={disabled} />
        </SiteProvider>
    );
}

function readSession() {
    const raw = sessionStorage.getItem(metadataKey);
    return raw ? JSON.parse(raw) : undefined;
}

beforeEach(async () => {
    vi.resetModules();
    mocks.auth = { userType: 'guest', usid: 'guest-usid', customerId: 'guest-customer' };
    mocks.loaderAuth = { ...mocks.auth };
    const siteContext = await import('@salesforce/storefront-next-runtime/site-context');
    SiteProvider = siteContext.SiteProvider;
    mocks.useSite.mockImplementation(siteContext.useSite);
    CimulateAgent = (await import('./index')).default;
    availability = await import('./cimulate-availability');
    vi.stubGlobal('location', { ...window.location, reload: mocks.reload });
    vi.stubGlobal('fetch', mocks.fetch);
    mocks.fetch.mockImplementation((url) =>
        Promise.resolve(
            new Response(
                JSON.stringify({
                    nonce: new URL(String(url)).searchParams.get('__cimulate_restore'),
                    storefrontContext: { siteId: 'RefArch', localeId: 'en-US', currency: 'USD' },
                    clientAuth: mocks.auth,
                }),
                { headers: { 'Content-Type': 'application/json' } }
            )
        )
    );
    vi.stubGlobal(
        'requestIdleCallback',
        vi.fn(() => 1)
    );
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    window.CimulateMessaging = { injectMessagingWidget: mocks.inject };
});

afterEach(() => {
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
    document.cookie = 'currency=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    delete window.CimulateMessaging;
    document.querySelectorAll('[data-cimulate-restoring], [data-cimulate-quarantine]').forEach((node) => node.remove());
    document.querySelector('[data-testid="cimulate-portal"]')?.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('CimulateAgent confirmed identity snapshots', () => {
    it('withholds a registered cookie hint that still carries the loader guest customer ID', async () => {
        const view = render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'guest', customerId: 'guest-customer' })
        );
        mocks.identity.mockClear();

        // AuthProvider changes only userType for the cookie hint; the guest IDs remain until loader revalidation.
        mocks.auth = { ...mocks.auth, userType: 'registered' };
        view.rerender(<Harness loadImmediately />);
        expect(mocks.identity).toHaveBeenLastCalledWith(undefined);
        expect(mocks.identity).not.toHaveBeenCalledWith(
            expect.objectContaining({ userType: 'registered', customerId: 'guest-customer' })
        );

        mocks.loaderAuth = { userType: 'registered', usid: 'registered-usid', customerId: 'registered-customer' };
        mocks.auth = { ...mocks.loaderAuth };
        view.rerender(<Harness loadImmediately />);
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'registered', customerId: 'registered-customer' })
        );
    });

    it('preserves authoritative registration with the same customer ID, real account switches, and guest rotation', async () => {
        const view = render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        mocks.loaderAuth = { ...mocks.auth, userType: 'registered' };
        mocks.auth = { ...mocks.loaderAuth };
        view.rerender(<Harness loadImmediately />);
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'registered', customerId: 'guest-customer' })
        );
        mocks.loaderAuth = { ...mocks.loaderAuth, customerId: 'other-account' };
        mocks.auth = { ...mocks.loaderAuth };
        view.rerender(<Harness loadImmediately />);
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'registered', customerId: 'other-account' })
        );
        mocks.auth = { userType: 'guest', usid: 'new-guest', customerId: 'new-guest-customer' };
        mocks.loaderAuth = { ...mocks.auth };
        view.rerender(<Harness loadImmediately />);
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'guest', usid: 'new-guest' })
        );
    });

    it('accepts a distinct resolved registered shopper while a cached loader still has guest data', async () => {
        mocks.auth = { userType: 'registered', customerId: 'resolved-customer', usid: 'resolved-usid' };
        render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        expect(mocks.identity).toHaveBeenLastCalledWith(
            expect.objectContaining({ userType: 'registered', customerId: 'resolved-customer' })
        );
    });
});

describe('CimulateAgent context observation', () => {
    it('records canonical context before idle loading or the widget is opened', () => {
        render(<Harness siteId="RefArchGlobal" localeId="fr-FR" currency="GBP" />);

        expect(readSession()).toEqual({
            version: 1,
            context: { siteId: 'RefArchGlobal', localeId: 'fr-FR', currency: 'GBP' },
            revision: 0,
        });
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it('observes A to unopened B to A and does not revise unchanged values', () => {
        const view = render(<Harness />);
        view.rerender(<Harness siteId="OtherSite" />);
        expect(readSession()?.revision).toBe(1);
        view.rerender(<Harness />);
        expect(readSession()?.revision).toBe(2);
        view.rerender(<Harness />);
        expect(readSession()?.revision).toBe(2);
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it('observes an initially disabled route without loading or injecting the UI', async () => {
        render(<Harness siteId="OtherSite" disabled loadImmediately />);
        await act(() => Promise.resolve());

        expect(readSession()).toEqual({
            version: 1,
            context: { siteId: 'OtherSite', localeId: 'en-US', currency: 'USD' },
            revision: 0,
        });
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it('observes A to disabled B to A, retires the conversation, and waits for Window to unblock actions', async () => {
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        window.CimulateMessaging = {
            injectMessagingWidget: mocks.inject,
            eventHandlers: { session: { sendMessage } },
        };
        const view = render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        const sessions = await import('./cimulate-context-session');
        const current = sessions.readCimulateContextSession(keys);
        if (!current) throw new Error('Expected the initial context to be observed');
        expect(sessions.rememberCimulateContextConversation(keys, current, 'conversation-a', 'shopper-a')).toBe(true);

        view.rerender(<Harness siteId="OtherSite" disabled loadImmediately />);

        expect(readSession()).toEqual({
            version: 1,
            context: { siteId: 'OtherSite', localeId: 'en-US', currency: 'USD' },
            revision: 1,
            retiredConversationId: 'conversation-a',
        });
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).toHaveBeenCalledTimes(1);
        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('while disabled');
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();

        view.rerender(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');

        expect(readSession()).toEqual({
            version: 1,
            context: { siteId: 'RefArch', localeId: 'en-US', currency: 'USD' },
            revision: 2,
            retiredConversationId: 'conversation-a',
        });
        actions.openAgentWidgetAndSendMessage('before Window validation');
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('discards previously queued SDK actions when a route disables the widget', async () => {
        const view = render(<Harness />);
        const actions = await import('./cimulate.utils');
        await act(() => {
            actions.openAgentWidgetAndSendMessage('queued before disabling');
            return Promise.resolve();
        });
        view.rerender(<Harness disabled />);
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        window.CimulateMessaging = {
            injectMessagingWidget: mocks.inject,
            eventHandlers: { session: { sendMessage } },
        };

        // The Window owns the eventual validation acknowledgment that releases the action gate.
        actions.setCimulateActionsBlocked(false);
        actions.flushPendingCimulateActions();

        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('quarantines and reloads a restored cached page without observing its frozen currency', async () => {
        render(<Harness restoreCurrency />);
        // Another document in this tab observed B while this A document was frozen.
        const currentSession = {
            version: 1,
            context: { siteId: 'OtherSite', localeId: 'fr-FR', currency: 'GBP' },
            revision: 1,
        };
        sessionStorage.setItem(metadataKey, JSON.stringify(currentSession));
        document.cookie = 'currency=IkdCUCI%3D';
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        window.CimulateMessaging = {
            injectMessagingWidget: mocks.inject,
            eventHandlers: { session: { sendMessage } },
        };

        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });

        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
        expect(mocks.reload).toHaveBeenCalledTimes(1);
        expect(readSession()).toEqual(currentSession);
        expect(write).not.toHaveBeenCalled();
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('before fresh bootstrap');
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('retains an unchanged unopened cached page without loading the SDK or rewriting metadata', async () => {
        render(<Harness />);
        const initial = readSession();
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        await waitFor(() => expect(availability.isCimulateRestoring()).toBe(false));
        expect(mocks.fetch).toHaveBeenCalledOnce();
        expect(mocks.reload).not.toHaveBeenCalled();
        expect(readSession()).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it.each([
        'idle callback',
        'load event',
    ])('does not start deferred widget loading from an existing %s after restoration begins', async (trigger) => {
        render(<Harness />);
        const idleCallback = vi.mocked(window.requestIdleCallback).mock.calls.at(-1)?.[0];
        if (!idleCallback) throw new Error('Expected deferred widget loading to be scheduled');
        await act(() => {
            // Both events run before React can clean up the pre-restore loading effect.
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            if (trigger === 'load event') window.dispatchEvent(new Event(CIMULATE_LOAD_EVENT));
            else idleCallback({ didTimeout: false, timeRemaining: () => 50 });
            return Promise.resolve();
        });
        expect(availability.isCimulateRestoring()).toBe(true);
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.mount).not.toHaveBeenCalled();
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it('keeps the mounted chat and body portal while hiding and blocking them until restore validation finishes', async () => {
        let resolveFetch: ((value: Response) => void) | undefined;
        mocks.fetch.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        );
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        mocks.inject.mockImplementationOnce(() => {
            const portal = document.createElement('div');
            portal.className = 'commerce-client-shopper-agent';
            portal.dataset.testid = 'cimulate-portal';
            document.body.appendChild(portal);
        });
        window.CimulateMessaging = { injectMessagingWidget: mocks.inject, eventHandlers: { session: { sendMessage } } };
        render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        const portal = screen.getByTestId('cimulate-portal');
        expect(portal).toBeVisible();
        const sessions = await import('./cimulate-context-session');
        const current = sessions.readCimulateContextSession(keys);
        if (!current) throw new Error('Expected the initial context to be observed');
        expect(
            sessions.rememberCimulateContextConversation(
                keys,
                current,
                'conversation-a',
                JSON.stringify(['guest', 'guest-usid'])
            )
        ).toBe(true);
        const initial = readSession();
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        });
        expect(screen.getByTestId('cimulate-ui')).toBeInTheDocument();
        expect(portal).not.toBeVisible();
        expect(mocks.unmount).not.toHaveBeenCalled();
        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('discard while restoring');
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();
        const [url] = mocks.fetch.mock.calls[0];
        await act(() => {
            resolveFetch?.(
                new Response(
                    JSON.stringify({
                        nonce: new URL(String(url)).searchParams.get('__cimulate_restore'),
                        storefrontContext: initial.context,
                        clientAuth: mocks.auth,
                    }),
                    { headers: { 'Content-Type': 'application/json' } }
                )
            );
            return Promise.resolve();
        });
        await waitFor(() => expect(availability.isCimulateRestoring()).toBe(false));
        expect(portal).toBeVisible();
        expect(mocks.reload).not.toHaveBeenCalled();
        expect(mocks.mount).toHaveBeenCalledOnce();
        expect(mocks.unmount).not.toHaveBeenCalled();
        expect(mocks.inject).toHaveBeenCalledOnce();
        expect(readSession()).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
    });

    it('does not observe a cookie-driven provider update while a frozen USD restore is pending', async () => {
        let resolveFetch: ((value: Response) => void) | undefined;
        mocks.fetch.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        );
        const view = render(<Harness restoreCurrency />);
        const initial = readSession();
        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        document.cookie = 'currency=IkdCUCI%3D; path=/';
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        view.rerender(<Harness restoreCurrency />);
        expect(screen.getByTestId('currency')).toHaveTextContent('GBP');
        expect(readSession()).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
        const [url] = mocks.fetch.mock.calls[0];
        await act(() => {
            resolveFetch?.(
                new Response(
                    JSON.stringify({
                        nonce: new URL(String(url)).searchParams.get('__cimulate_restore'),
                        storefrontContext: initial.context,
                        clientAuth: mocks.auth,
                    }),
                    { headers: { 'Content-Type': 'application/json' } }
                )
            );
            return Promise.resolve();
        });
        await waitFor(() => expect(mocks.reload).toHaveBeenCalledOnce());
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
        expect(readSession()).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
    });

    it('does not quarantine or reload a normal pageshow event', () => {
        render(<Harness />);
        const initialSession = readSession();
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();

        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
        });

        expect(availability.isCimulateWidgetQuarantined()).toBe(false);
        expect(mocks.reload).not.toHaveBeenCalled();
        expect(readSession()).toEqual(initialSession);
        expect(write).not.toHaveBeenCalled();
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
    });

    it('quarantines an injected body portal and public actions when storage fails after UI loading', async () => {
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        const toggleWidgetOpen = vi.fn();
        mocks.inject.mockImplementationOnce(() => {
            const portal = document.createElement('div');
            portal.className = 'commerce-client-shopper-agent';
            portal.dataset.testid = 'cimulate-portal';
            portal.textContent = 'SDK body portal';
            document.body.appendChild(portal);
        });
        window.CimulateMessaging = {
            injectMessagingWidget: mocks.inject,
            eventHandlers: { components: { toggleWidgetOpen }, session: { sendMessage } },
        };
        const view = render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        const portal = screen.getByTestId('cimulate-portal');
        expect(portal).toBeVisible();
        expect(availability.isCimulateWidgetQuarantined()).toBe(false);

        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('before storage failure');
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith('before storage failure');
        const conversation = await import('./cimulate-conversation');
        const generation = conversation.nextCimulateLinkGeneration();
        expect(conversation.isCurrentCimulateLinkGeneration(generation)).toBe(true);
        vi.spyOn(sessionStorage, 'setItem').mockImplementationOnce(() => {
            throw new Error('private SDK storage exception');
        });

        view.rerender(<Harness currency="GBP" loadImmediately />);

        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
        expect(document.querySelector('[data-cimulate-quarantine]')).toHaveTextContent(
            '.commerce-client-shopper-agent'
        );
        expect(portal).toBeInTheDocument();
        expect(portal).not.toBeVisible();
        expect(conversation.isCurrentCimulateLinkGeneration(generation)).toBe(false);
        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        actions.openAgentWidgetAndSendMessage('after storage failure');
        actions.flushPendingCimulateActions();
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith('before storage failure');
        expect(toggleWidgetOpen).toHaveBeenCalledExactlyOnceWith(true);
        expect(JSON.stringify(mocks.error.mock.calls)).not.toContain('private SDK storage exception');
    });

    it('keeps an already mounted UI mounted when context changes', async () => {
        const view = render(<Harness loadImmediately />);
        await screen.findByTestId('cimulate-ui');
        await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(1));

        view.rerender(<Harness siteId="OtherSite" loadImmediately />);
        expect(readSession()?.context.siteId).toBe('OtherSite');
        expect(mocks.mount).toHaveBeenCalledTimes(1);
        expect(mocks.unmount).not.toHaveBeenCalled();
    });

    it('fails closed and logs only a stable code when browser storage is unavailable', async () => {
        vi.spyOn(sessionStorage, 'getItem').mockImplementationOnce(() => {
            throw new Error('secret storage exception');
        });
        render(<Harness loadImmediately />);
        await act(() => Promise.resolve());

        expect(screen.queryByTestId('cimulate-ui')).toBeNull();
        expect(mocks.inject).not.toHaveBeenCalled();
        expect(mocks.error).toHaveBeenCalledWith('Cimulate context tracking failed', {
            code: 'cimulate_context_storage_unavailable',
        });
        expect(JSON.stringify(mocks.error.mock.calls)).not.toContain('secret storage exception');
    });

    it('hydrates server USD and records only restored GBP before an immediate available-SDK side effect', async () => {
        const serverHtml = renderToString(<Harness restoreCurrency loadImmediately />);
        expect(serverHtml).toContain('USD');
        expect(sessionStorage.getItem(metadataKey)).toBeNull();
        document.cookie = 'currency=IkdCUCI%3D';
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        const container = document.createElement('div');
        container.innerHTML = serverHtml;
        document.body.appendChild(container);
        const recoverableErrors: unknown[] = [];
        let root: ReturnType<typeof hydrateRoot> | undefined;
        try {
            await act(() => {
                root = hydrateRoot(container, <Harness restoreCurrency loadImmediately />, {
                    onRecoverableError: (error) => recoverableErrors.push(error),
                });
                return Promise.resolve();
            });
            await waitFor(() => expect(mocks.inject).toHaveBeenCalled());

            const expectedContext = { siteId: 'RefArch', localeId: 'en-US', currency: 'GBP' };
            expect(container.querySelector('output')?.textContent).toBe('GBP');
            expect(
                write.mock.calls.filter(([key]) => key === metadataKey).map(([, value]) => JSON.parse(value))
            ).toEqual([{ version: 1, context: expectedContext, revision: 0 }]);
            expect(mocks.inject.mock.calls[0][0]).toEqual({
                context: expectedContext,
                session: { version: 1, context: expectedContext, revision: 0 },
            });
            expect(JSON.stringify(mocks.inject.mock.calls)).not.toContain('USD');
            expect(recoverableErrors).toEqual([]);
        } finally {
            act(() => root?.unmount());
            container.remove();
        }
    });
});
