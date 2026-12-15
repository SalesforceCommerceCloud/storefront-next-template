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
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    installTestSdk,
    testConfig as config,
    testContext as storefrontContext,
    guestIdentity,
    registeredIdentity,
    conversationIdKey,
    tokenKey,
} from './cimulate-window.test-helpers';

vi.mock('./cimulate-cart', () => ({ CimulateCart: () => null }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));

async function flush(ms = 1) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}
async function setup(fetchMock = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ success: true })))) {
    const sdk = installTestSdk();
    vi.stubGlobal('fetch', fetchMock);
    const { CimulateWindow } = await import('./cimulate-window');
    const confirm = async (id = 'one') => {
        await act(async () => {
            sdk.ready();
            sdk.created(id);
            await vi.advanceTimersByTimeAsync(1);
        });
    };
    return { sdk, CimulateWindow, confirm, fetchMock };
}

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
});
afterEach(async () => {
    await act(async () => {
        (await import('./cimulate-availability')).quarantineCimulateWidget();
    });
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    delete window.CimulateMessaging;
    document
        .querySelectorAll('[data-cimulate-quarantine], [data-cimulate-context-pending], .commerce-client-shopper-agent')
        .forEach((element) => element.remove());
});

describe('CimulateWindow confirmed-conversation identity bridge integration', () => {
    it('supersedes a 3600-second retry immediately on same-context login', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({
                    success: false,
                    error: { code: 'TOKEN_BRIDGE_RATE_LIMITED', retryable: true, retryAfterSeconds: 3600 },
                })
            )
            .mockImplementation(() => Promise.resolve(Response.json({ success: true })));
        const { sdk, CimulateWindow, confirm } = await setup(fetchMock);
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        await confirm();
        expect(fetchMock).toHaveBeenCalledOnce();
        rerender(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={registeredIdentity()} />
        );
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await flush(3600000);
        expect(sdk.getAuthLinkKey).toHaveBeenCalledTimes(2);
        expect(sdk.reset).not.toHaveBeenCalled();
    });

    it.each([
        'queued',
        'pending',
        'waited',
    ])('keeps token rotation unlinked through login until created proof (%s)', async (phase) => {
        let release: (() => void) | undefined;
        const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ success: true })));
        if (phase === 'queued')
            fetchMock.mockImplementationOnce(
                () =>
                    new Promise<Response>((resolve) => {
                        release = () => resolve(Response.json({ success: true }));
                    })
            );
        const { sdk, CimulateWindow, confirm } = await setup(fetchMock);
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        await confirm();
        act(() => {
            sdk.ready();
            sdk.persist('next', 'rotated-token');
        });
        rerender(
            <CimulateWindow
                config={config}
                storefrontContext={storefrontContext}
                identity={{ ...registeredIdentity(), authContextVersion: 'registered-version' }}
            />
        );
        await act(async () => {
            release?.();
            await Promise.resolve();
        });
        if (phase === 'waited') await flush(9000);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        act(() => sdk.created('next', 'rotated-token'));
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[1][0])).toContain('registered-version');
    });

    it('serializes newer conversation links behind an active request without linking superseded ready events', async () => {
        let release: (() => void) | undefined;
        let inFlight = 0;
        let maximum = 0;
        const fetchMock = vi.fn().mockImplementation(() => {
            inFlight++;
            maximum = Math.max(maximum, inFlight);
            inFlight--;
            return Promise.resolve(Response.json({ success: true }));
        });
        fetchMock.mockImplementationOnce(() => {
            inFlight++;
            maximum = Math.max(maximum, inFlight);
            return new Promise<Response>((resolve) => {
                release = () => {
                    inFlight--;
                    resolve(Response.json({ success: true }));
                };
            });
        });
        const { sdk, CimulateWindow, confirm } = await setup(fetchMock);
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await confirm();
        act(() => {
            sdk.ready();
            sdk.ready();
            sdk.created('latest');
        });
        await flush();
        expect(fetchMock).toHaveBeenCalledOnce();
        await act(async () => {
            release?.();
            await Promise.resolve();
        });
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(maximum).toBe(1);
    });

    it('keeps logout blocked through void dispatch, rapid login, and queued intent until ended then new creation', async () => {
        const { sdk, CimulateWindow, confirm, fetchMock } = await setup();
        sdk.end.mockImplementation(() => {
            setTimeout(() => sdk.ended(), 500);
        });
        let opened = false;
        sdk.toggleOpen.mockImplementation(() => {
            if (!opened) {
                opened = true;
                sdk.ready();
            }
        });
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={registeredIdentity()} />
        );
        await confirm();
        rerender(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await flush();
        rerender(
            <CimulateWindow
                config={config}
                storefrontContext={storefrontContext}
                identity={registeredIdentity('new')}
            />
        );
        const actions = await import('./cimulate.utils');
        act(() => actions.openAgentWidgetAndSendMessage('New shopper request.'));
        expect(sdk.end).toHaveBeenCalledOnce();
        expect(sdk.reset).not.toHaveBeenCalled();
        expect(sdk.toggleOpen).not.toHaveBeenCalled();
        expect(sdk.send).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(screen.getByTestId('cimulate-agent-widget')).not.toBeVisible();
        await flush(500);
        expect(sdk.toggleOpen).toHaveBeenCalledOnce();
        expect(fetchMock).toHaveBeenCalledOnce();
        act(() => sdk.created('new-shopper'));
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sdk.send).toHaveBeenCalledExactlyOnceWith('New shopper request.');
    });

    it('does not transfer durable shopper ownership until the bridge acknowledges', async () => {
        let release: (() => void) | undefined;
        const fetchMock = vi.fn().mockImplementation(
            () =>
                new Promise<Response>((resolve) => {
                    release = () => resolve(Response.json({ success: true }));
                })
        );
        const { CimulateWindow, confirm } = await setup(fetchMock);
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await confirm();
        const metadata = await import('./cimulate-context-session');
        const keys = { conversationIdKey, conversationTokenKey: tokenKey };
        expect(metadata.readCimulateContextSession(keys)?.conversation).toEqual({ id: 'one' });
        await act(async () => {
            release?.();
            await Promise.resolve();
        });
        await flush();
        expect(metadata.readCimulateContextSession(keys)?.conversation?.shopperKey).toBe(
            metadata.buildCimulateShopperKey(guestIdentity())
        );
    });

    it('waits Retry-After and obtains a new AuthLink key for the bounded retry', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({
                    success: false,
                    error: { code: 'TOKEN_BRIDGE_RATE_LIMITED', retryable: true, retryAfterSeconds: 2 },
                })
            )
            .mockResolvedValueOnce(Response.json({ success: true }));
        const { sdk, CimulateWindow, confirm } = await setup(fetchMock);
        sdk.getAuthLinkKey.mockResolvedValueOnce('key-1').mockResolvedValueOnce('key-2');
        render(<CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />);
        await confirm();
        expect(fetchMock).toHaveBeenCalledOnce();
        await flush(1998);
        expect(fetchMock).toHaveBeenCalledOnce();
        await flush(2);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ auth_link_key: 'key-1' });
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ auth_link_key: 'key-2' });
    });

    it('relinks a same-context login after an owned token refresh and reconnect without duplicate bridge calls', async () => {
        const { sdk, CimulateWindow, confirm, fetchMock } = await setup();
        const { rerender } = render(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={guestIdentity()} />
        );
        await confirm();
        act(() => {
            sdk.persist('one', 'refreshed');
            sdk.update({ reason: 'refreshed', snapshot: { conversationId: 'one' } });
            sdk.resumed('one', 'reconnected');
        });
        await flush();
        expect(fetchMock).toHaveBeenCalledOnce();
        rerender(
            <CimulateWindow config={config} storefrontContext={storefrontContext} identity={registeredIdentity()} />
        );
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(sdk.reset).not.toHaveBeenCalled();
        expect(screen.getByTestId('cimulate-agent-widget')).toBeVisible();
    });
});
