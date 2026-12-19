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
import { StrictMode, useLayoutEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { endCimulateConversation, linkCimulateIdentity } from './cimulate-identity-link';
import {
    installTestSdk,
    testConfig as config,
    testContext as storefrontContext,
    guestIdentity,
    registeredIdentity,
    seedOwnedConversation,
    conversationIdKey,
    tokenKey,
} from './cimulate-window.test-helpers';
import enGB from '@/locales/en-GB/translations.json';

const expectedPrechatMetadata = {
    Language: 'en_US',
    DomainUrl: window.location.origin,
    OrganizationId: config.salesforceOrgId,
    isCartMgmtSupported: 'false',
    UsId: '',
};

const logger = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock('./cimulate-cart', () => ({
    CimulateCart: ({ direct }: { direct: boolean }) => <div data-testid="cimulate-cart" data-direct={String(direct)} />,
}));
vi.mock('@/lib/logger', () => ({ createLogger: () => logger }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('./cimulate-identity-link', () => ({
    linkCimulateIdentity: vi.fn(),
    endCimulateConversation: vi.fn().mockResolvedValue({ success: true }),
}));
const mockLink = vi.mocked(linkCimulateIdentity);

async function flush(ms = 1) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}
async function confirm(sdk: ReturnType<typeof installTestSdk>, id = 'one') {
    await act(async () => {
        sdk.ready();
        sdk.created(id);
        await vi.advanceTimersByTimeAsync(1);
    });
}

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockLink.mockResolvedValue({ success: true });
    vi.mocked(endCimulateConversation).mockResolvedValue({ success: true });
});
afterEach(async () => {
    await act(async () => {
        (await import('./cimulate-availability')).quarantineCimulateWidget();
    });
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document
        .querySelectorAll('[data-cimulate-quarantine], [data-cimulate-context-pending], .commerce-client-shopper-agent')
        .forEach((element) => element.remove());
    localStorage.clear();
    sessionStorage.clear();
    delete window.CimulateMessaging;
});

describe('CimulateWindow SDK creation and availability', () => {
    it('uses the same current identity and cart capability for initial options and synchronous prechat', async () => {
        const sdk = installTestSdk();
        const fields = vi.fn();
        const currentIdentity = { ...registeredIdentity(), usid: 'current-registered-usid' };
        sdk.inject.mockImplementationOnce(() => {
            sdk.ready({ setHiddenPrechatFields: fields });
            sdk.created('one');
        });
        const { CimulateWindow } = await import('./cimulate-window');
        render(
            <CimulateWindow
                config={{ ...config, routingAttributes: { isCartMgmtSupported: true } }}
                storefrontContext={storefrontContext}
                identity={currentIdentity}
            />
        );
        await flush();
        expect(sdk.inject).toHaveBeenCalledOnce();
        expect(fields).toHaveBeenCalledExactlyOnceWith(sdk.options?.messagingConfig.routingAttributes);
        expect(sdk.options?.messagingConfig.routingAttributes).toEqual({
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
            Language: 'en_US',
            DomainUrl: window.location.origin,
            OrganizationId: config.salesforceOrgId,
            isCartMgmtSupported: 'true',
            UsId: 'current-registered-usid',
        });
    });

    it('supplies the latest storefront USID synchronously before new conversation creation', async () => {
        const sdk = installTestSdk();
        const fields = vi.fn();
        sdk.inject.mockImplementationOnce(() => {
            sdk.ready({ setHiddenPrechatFields: fields });
            expect(fields).toHaveBeenLastCalledWith({
                ...expectedPrechatMetadata,
                SiteId: 'RefArch',
                Locale: 'en-US',
                Currency: 'USD',
                UsId: 'usid-first',
            });
            sdk.created('one');
        });
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity('first')} />
        );
        await flush();
        rerender(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity('second')} />
        );
        act(() => {
            sdk.ready({ setHiddenPrechatFields: fields });
            expect(fields).toHaveBeenLastCalledWith({
                ...expectedPrechatMetadata,
                SiteId: 'RefArch',
                Locale: 'en-US',
                Currency: 'USD',
                UsId: 'usid-second',
            });
            sdk.created('two');
        });
        await flush();
        expect(mockLink).toHaveBeenCalledTimes(2);
        expect(sdk.inject).toHaveBeenCalledOnce();
    });

    it('quarantines an invalid prechat field setter before identity linking', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        let ready: ReturnType<typeof sdk.ready> | undefined;
        act(() => {
            ready = sdk.ready({ setHiddenPrechatFields: true as unknown as (fields: Record<string, unknown>) => void });
        });
        await flush();
        expect(ready?.event.defaultPrevented).toBe(true);
        expect(ready?.abort).toHaveBeenCalledOnce();
        expect(mockLink).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        expect(logger.error).toHaveBeenCalledWith('Cimulate context session unavailable', {
            code: 'PRECHAT_FIELDS_UNAVAILABLE',
        });
    });

    it.each([
        'agent',
        'direct',
    ] as const)('mounts the %s cart bridge only for a confirmed current context', async (transport) => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const cartConfig = { ...config, cc_cartTransport: transport };
        const { rerender } = render(
            <CimulateWindow config={cartConfig} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        expect(screen.queryByTestId('cimulate-cart')).not.toBeInTheDocument();
        await confirm(sdk);
        expect(screen.getByTestId('cimulate-cart')).toHaveAttribute('data-direct', String(transport === 'direct'));
        const gbp = { ...storefrontContext, currency: 'GBP' };
        rerender(<CimulateWindow config={cartConfig} storefrontContext={gbp} identity={guestIdentity()} />);
        expect(screen.queryByTestId('cimulate-cart')).not.toBeInTheDocument();
        await confirm(sdk, 'GBP');
        expect(screen.getByTestId('cimulate-cart')).toBeInTheDocument();
        const { quarantineCimulateWidget } = await import('./cimulate-availability');
        act(() => quarantineCimulateWidget());
        await flush();
        expect(screen.queryByTestId('cimulate-cart')).not.toBeInTheDocument();
    });

    it('sets immutable current routing fields synchronously before SDK creation without waiting for identity', async () => {
        const sdk = installTestSdk();
        const order: string[] = [];
        const fields = vi.fn(() => {
            order.push('fields');
        });
        const merchant = Object.freeze({ queue: 'sales', SiteId: 'old', Currency: 'CAD' });
        sdk.inject.mockImplementationOnce(() => {
            sdk.ready({ setHiddenPrechatFields: fields });
            expect(mockLink).not.toHaveBeenCalled();
            order.push('create');
            sdk.created('one');
        });
        const { CimulateWindow } = await import('./cimulate-window');
        render(
            <CimulateWindow config={{ ...config, routingAttributes: merchant }} storefrontContext={storefrontContext} />
        );
        expect(fields).toHaveBeenCalledExactlyOnceWith({
            ...expectedPrechatMetadata,
            queue: 'sales',
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
        });
        expect(sdk.options?.messagingConfig.routingAttributes).toEqual({
            ...expectedPrechatMetadata,
            queue: 'sales',
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
        });
        expect(order).toEqual(['fields', 'create']);
        expect(merchant).toEqual({ queue: 'sales', SiteId: 'old', Currency: 'CAD' });
        await flush();
        expect(mockLink).toHaveBeenCalledOnce();
    });

    it.each([false, true])('supplies fields before a failing bridge attempt (retryable: %s)', async (retryable) => {
        const sdk = installTestSdk();
        mockLink.mockResolvedValue({
            success: false,
            error: { code: 'TOKEN_BRIDGE_UNAVAILABLE', retryable, retryAfterSeconds: 0 },
        });
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        let fields: ReturnType<typeof sdk.ready> | undefined;
        act(() => {
            fields = sdk.ready();
        });
        expect(fields?.fields).toHaveBeenCalledExactlyOnceWith({
            ...expectedPrechatMetadata,
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'USD',
        });
        expect(mockLink).not.toHaveBeenCalled();
        act(() => sdk.created('one'));
        await flush(10);
        expect(mockLink).toHaveBeenCalledTimes(retryable ? 2 : 1);
        expect(screen.getByTestId('cimulate-agent-widget')).toBeVisible();
    });

    it('uses the latest tuple when a delayed SDK script loads', async () => {
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender } = render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        rerender(
            <CimulateWindow
                config={config}
                storefrontContext={{ siteId: 'Global', localeId: 'fr-FR', currency: 'GBP' }}
            />
        );
        const sdk = installTestSdk();
        act(() => {
            document
                .querySelector<HTMLScriptElement>(`script[src="${config.commerceClientScriptSourceUrl}"]`)
                ?.dispatchEvent(new Event('load'));
        });
        let ready: ReturnType<typeof sdk.ready> | undefined;
        act(() => {
            ready = sdk.ready();
        });
        expect(ready?.fields).toHaveBeenCalledWith({
            ...expectedPrechatMetadata,
            SiteId: 'Global',
            Locale: 'fr-FR',
            Language: 'fr_FR',
            Currency: 'GBP',
        });
        document.querySelector(`script[src="${config.commerceClientScriptSourceUrl}"]`)?.remove();
    });

    it('uses committed GBP from a sibling layout prechat before passive effects', async () => {
        const sdk = installTestSdk();
        const fields = vi.fn();
        const { CimulateWindow } = await import('./cimulate-window');
        function LayoutReady({ currency }: { currency: string }) {
            useLayoutEffect(() => {
                if (currency === 'GBP') sdk.ready({ setHiddenPrechatFields: fields });
            }, [currency]);
            return null;
        }
        const { rerender } = render(
            <>
                <CimulateWindow config={config} storefrontContext={storefrontContext} />
                <LayoutReady currency="USD" />
            </>
        );
        await confirm(sdk);
        rerender(
            <>
                <CimulateWindow config={config} storefrontContext={{ ...storefrontContext, currency: 'GBP' }} />
                <LayoutReady currency="GBP" />
            </>
        );
        expect(fields).toHaveBeenCalledExactlyOnceWith({
            ...expectedPrechatMetadata,
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'GBP',
        });
    });

    it('keeps an idle native launcher usable and hides pending chat before the SDK bubble handler', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        const portal = document.createElement('div');
        portal.className = 'commerce-client-shopper-agent';
        const button = document.createElement('button');
        button.className = 'cim-widget-minimized-button';
        portal.appendChild(button);
        document.body.appendChild(portal);
        expect(portal).toBeVisible();
        expect(mockLink).not.toHaveBeenCalled();
        button.addEventListener('click', () => {
            expect(document.querySelector('[data-cimulate-context-pending]')).not.toBeNull();
            sdk.ready();
        });
        act(() => {
            button.click();
        });
        expect(portal).not.toBeVisible();
        expect(portal).toHaveAttribute('inert');
        expect(sdk.toggleOpen).not.toHaveBeenCalled();
        expect(sdk.send).not.toHaveBeenCalled();
        act(() => sdk.created('one'));
        await flush();
        expect(portal).toBeVisible();
    });

    it('holds the first host message until the latest context is confirmed after stale initial creation', async () => {
        const sdk = installTestSdk();
        let opened = false;
        sdk.toggleOpen.mockImplementation(() => {
            if (!opened) {
                opened = true;
                sdk.ready();
            }
        });
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        const actions = await import('./cimulate.utils');
        act(() => {
            actions.openAgentWidgetAndSendMessage('Old request.');
        });
        expect(sdk.send).not.toHaveBeenCalled();
        rerender(
            <CimulateWindow
                config={config}
                storefrontContext={{ ...storefrontContext, currency: 'GBP' }}
                identity={guestIdentity()}
            />
        );
        act(() => {
            actions.openAgentWidgetAndSendMessage('Current request.');
            sdk.created('stale-USD');
        });
        expect(mockLink).not.toHaveBeenCalled();
        expect(sdk.reset).not.toHaveBeenCalled();
        await flush();
        expect(sdk.reset).toHaveBeenCalledOnce();
        expect(sdk.send).not.toHaveBeenCalled();
        expect(mockLink).not.toHaveBeenCalled();
        let fields: ReturnType<typeof sdk.ready> | undefined;
        act(() => {
            fields = sdk.ready();
            sdk.created('current-GBP');
        });
        await flush();
        expect(fields?.fields).toHaveBeenCalledWith({
            ...expectedPrechatMetadata,
            SiteId: 'RefArch',
            Locale: 'en-US',
            Currency: 'GBP',
            UsId: 'usid-1',
        });
        expect(sdk.send).toHaveBeenCalledExactlyOnceWith('Current request.');
        expect(mockLink).toHaveBeenCalledOnce();
    });

    it('does not authorize token rotation or refreshed callbacks without created proof', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        act(() => {
            sdk.ready();
            sdk.persist('one');
            sdk.update({ reason: 'refreshed', snapshot: { conversationId: 'one' } });
        });
        await flush();
        expect(mockLink).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        act(() => sdk.created('one'));
        await flush();
        expect(mockLink).toHaveBeenCalledOnce();
    });

    it('retains SDK callbacks through remount during creation and injects once', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const first = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        act(() => {
            sdk.ready();
        });
        first.unmount();
        act(() => sdk.created('one'));
        await flush();
        expect(mockLink).not.toHaveBeenCalled();
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await flush();
        expect(sdk.inject).toHaveBeenCalledOnce();
        expect(mockLink).toHaveBeenCalledOnce();
    });

    it('resumes owned known-shopper state only after the SDK resumed callback', async () => {
        const sdk = installTestSdk();
        sdk.persist('owned');
        await seedOwnedConversation('owned');
        const { CimulateWindow } = await import('./cimulate-window');
        const first = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        expect(mockLink).not.toHaveBeenCalled();
        act(() => sdk.resumed('owned'));
        await flush();
        expect(mockLink).toHaveBeenCalledOnce();
        first.unmount();
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await flush();
        expect(mockLink).toHaveBeenCalledOnce();
        expect(sdk.reset).not.toHaveBeenCalled();
    });

    it('clears unknown legacy state before injection and links only a freshly created conversation', async () => {
        const sdk = installTestSdk();
        sdk.persist('legacy');
        sdk.inject.mockImplementation(() => {
            expect(localStorage.getItem(conversationIdKey)).toBeNull();
            expect(sessionStorage.getItem(tokenKey)).toBeNull();
        });
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        expect(mockLink).not.toHaveBeenCalled();
        await confirm(sdk, 'fresh');
        expect(mockLink).toHaveBeenCalledOnce();
    });

    it.each([
        'missing-detail',
        'missing-setter',
        'throwing-setter',
        'missing-abort',
        'throwing-abort',
        'noncancelable',
    ])('quarantines unsupported %s through SDK timeout, actions, and remount without ending foreign storage', async (kind) => {
        const sdk = installTestSdk();
        sdk.inject.mockImplementation(() => {
            if (kind === 'missing-detail')
                window.dispatchEvent(new CustomEvent('onCimulateWidgetReady', { cancelable: true }));
            else
                sdk.ready(
                    {
                        ...(kind === 'missing-setter' || kind === 'throwing-abort'
                            ? { setHiddenPrechatFields: undefined }
                            : {}),
                        ...(kind === 'throwing-setter'
                            ? {
                                  setHiddenPrechatFields: () => {
                                      throw new Error('private');
                                  },
                              }
                            : {}),
                        ...(kind === 'missing-abort' ? { abort: undefined } : {}),
                        ...(kind === 'throwing-abort'
                            ? {
                                  abort: () => {
                                      throw new Error('private');
                                  },
                              }
                            : {}),
                    },
                    kind !== 'noncancelable'
                );
        });
        const { CimulateWindow } = await import('./cimulate-window');
        const first = render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        const portal = document.createElement('div');
        portal.className = 'commerce-client-shopper-agent';
        document.body.appendChild(portal);
        await flush(5000);
        act(() => {
            sdk.created('SDK-timeout');
            sdk.ready();
        });
        const actions = await import('./cimulate.utils');
        act(() => {
            actions.openAgentWidgetAndSendMessage('Blocked');
            actions.flushPendingCimulateActions();
        });
        first.unmount();
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        await flush();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        expect(portal).not.toBeVisible();
        expect(mockLink).not.toHaveBeenCalled();
        expect(sdk.send).not.toHaveBeenCalled();
        expect(sdk.reset).not.toHaveBeenCalled();
        expect(endCimulateConversation).not.toHaveBeenCalled();
        expect(localStorage.getItem(conversationIdKey)).toContain('SDK-timeout');
        expect(logger.error).toHaveBeenCalledWith('Cimulate context session unavailable', {
            code: 'PRECHAT_FIELDS_UNAVAILABLE',
        });
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private');
    });

    it('rejects a missing ready-event capability before injection or stored-session linking', async () => {
        const sdk = installTestSdk();
        sdk.persist('old');
        if (window.CimulateMessaging) delete window.CimulateMessaging.CIMULATE_WIDGET_READY_EVENT;
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        await flush();
        expect(sdk.inject).not.toHaveBeenCalled();
        expect(mockLink).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        expect(localStorage.getItem(conversationIdKey)).toContain('old');
    });

    it('cancels pending retries and hides a mounted widget after eager external quarantine', async () => {
        const sdk = installTestSdk();
        mockLink.mockResolvedValue({
            success: false,
            error: { code: 'TOKEN_BRIDGE_UNAVAILABLE', retryable: true, retryAfterSeconds: 3600 },
        });
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        await confirm(sdk);
        const availability = await import('./cimulate-availability');
        act(() => availability.quarantineCimulateWidget());
        await flush(3600000);
        act(() => {
            sdk.ready();
        });
        const actions = await import('./cimulate.utils');
        act(() => actions.openAgentWidgetAndSendMessage('Blocked'));
        expect(mockLink).toHaveBeenCalledOnce();
        expect(sdk.send).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
    });
});

describe('CimulateWindow appearance and identity transitions', () => {
    it('injects the Commerce recipe, default logo, and translated labels', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        expect(sdk.options?.theme).toEqual({ preset: 'commerce' });
        expect(sdk.options?.logoUrl).toBe('/images/shopper-agent-logo.svg');
        expect(sdk.options?.headerText).toBe(enGB.shopperAgent.headerText);
        expect(sdk.options?.disclaimerMarkdown).toBe(enGB.shopperAgent.disclaimerMarkdown);
        expect(document.querySelector('style[data-cimulate-theme]')).toBeNull();
    });
    it('uses merchant labels, updates theme layout without reinjection, and restores a closed launcher', async () => {
        const sdk = installTestSdk();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
        const main = document.createElement('main');
        document.body.appendChild(main);
        const button = document.createElement('button');
        button.className = 'cim-widget-minimized-button';
        document.body.appendChild(button);
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender, unmount } = render(
            <CimulateWindow
                config={{
                    ...config,
                    headerText: 'Merchant',
                    disclaimerMarkdown: 'Terms',
                    commerceClientTheme: { preset: 'commerce', fabIconLabel: 'Ask AI' },
                }}
                storefrontContext={storefrontContext}
            />
        );
        expect(sdk.options?.headerText).toBe('Merchant');
        expect(sdk.options?.disclaimerMarkdown).toBe('Terms');
        expect(button.getAttribute('data-label')).toBe('Ask AI');
        await confirm(sdk);
        act(() => {
            window.dispatchEvent(
                new CustomEvent('cimulate:ui-state-update', { detail: { property: 'isOpen', value: true } })
            );
        });
        await flush(20);
        expect(main.style.marginRight).toBe('var(--cc-panel-push)');
        rerender(
            <CimulateWindow
                config={{
                    ...config,
                    commerceClientPanelWidth: '480px',
                    commerceClientTheme: { preset: 'commerce', fabIconLabel: 'Updated' },
                }}
                storefrontContext={storefrontContext}
            />
        );
        expect(main.style.marginRight).toBe('var(--cc-panel-push)');
        expect(document.documentElement.style.getPropertyValue('--cc-panel-width')).toBe('480px');
        expect(sdk.inject).toHaveBeenCalledOnce();
        act(() => {
            window.dispatchEvent(
                new CustomEvent('cimulate:ui-state-update', { detail: { property: 'isOpen', value: false } })
            );
        });
        expect(sdk.toggleMinimized).toHaveBeenCalledWith(true);
        unmount();
        expect(document.querySelector('style[data-cimulate-fab]')).toBeNull();
        main.remove();
        button.remove();
    });
    it('keeps injection and linking stable through Strict Mode replay', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        render(
            <StrictMode>
                <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
            </StrictMode>
        );
        await confirm(sdk);
        expect(sdk.inject).toHaveBeenCalledOnce();
        expect(mockLink).toHaveBeenCalledOnce();
    });
    it.each([
        'login',
        'account-switch',
        'guest-rotation',
    ])('relinks an owned same-context %s without resetting', async (kind) => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const firstIdentity = kind === 'account-switch' ? registeredIdentity('1') : guestIdentity('1');
        const nextIdentity = kind === 'guest-rotation' ? guestIdentity('2') : registeredIdentity('2');
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={firstIdentity} />
        );
        await confirm(sdk);
        rerender(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={nextIdentity} />);
        await flush();
        expect(mockLink).toHaveBeenCalledTimes(2);
        expect(endCimulateConversation).not.toHaveBeenCalled();
        expect(sdk.reset).not.toHaveBeenCalled();
        const metadata = await import('./cimulate-context-session');
        expect(
            metadata.readCimulateContextSession({ conversationIdKey, conversationTokenKey: tokenKey })?.conversation
                ?.shopperKey
        ).toBe(metadata.buildCimulateShopperKey(nextIdentity));
    });
    it('keeps optional undefined identity from resetting an active same-context conversation', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        await confirm(sdk);
        rerender(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        await flush();
        expect(sdk.reset).not.toHaveBeenCalled();
        expect(mockLink).toHaveBeenCalledOnce();
    });
    it('keeps logout hidden until ended proof and waits for a fresh confirmed conversation before linking a guest', async () => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={registeredIdentity()} />
        );
        await confirm(sdk);
        rerender(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await flush();
        expect(endCimulateConversation).toHaveBeenCalledOnce();
        expect(sdk.reset).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        expect(mockLink).toHaveBeenCalledOnce();
        act(() => sdk.ended());
        await flush();
        expect(screen.getByTestId('cimulate-agent-widget')).toBeVisible();
        expect(mockLink).toHaveBeenCalledOnce();
        await confirm(sdk, 'guest');
        expect(mockLink).toHaveBeenCalledTimes(2);
    });
    it.each([false, true])('quarantines failed logout across remount (storage throws: %s)', async (storageThrows) => {
        const sdk = installTestSdk();
        const { CimulateWindow } = await import('./cimulate-window');
        const first = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={registeredIdentity()} />
        );
        await confirm(sdk);
        vi.mocked(endCimulateConversation).mockResolvedValue({ success: false });
        if (storageThrows)
            vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
                throw new Error('private');
            });
        first.rerender(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        await flush();
        first.unmount();
        render(
            <CimulateWindow
                config={config}
                storefrontContext={storefrontContext}
                identity={registeredIdentity('new')}
            />
        );
        await flush();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        expect(mockLink).toHaveBeenCalledOnce();
        expect(toast.error).toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith('Cimulate logout quarantined', {
            code: 'CONVERSATION_END_FAILED',
            reason: 'logout',
        });
    });
    it('logs only stable bridge error metadata and keeps a public confirmed chat available', async () => {
        const sdk = installTestSdk();
        mockLink.mockResolvedValue({ success: false, error: { code: 'TOKEN_BRIDGE_AUTHORIZATION', retryable: false } });
        const { CimulateWindow } = await import('./cimulate-window');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} />);
        await confirm(sdk);
        expect(logger.error).toHaveBeenCalledWith(
            'Cimulate identity linking failed',
            expect.objectContaining({ code: 'TOKEN_BRIDGE_AUTHORIZATION', reason: 'widget-ready', retryCount: 0 })
        );
        expect(screen.getByTestId('cimulate-agent-widget')).toBeVisible();
        expect(toast.error).toHaveBeenCalled();
    });
});
