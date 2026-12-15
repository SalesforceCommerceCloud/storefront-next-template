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

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicSessionData } from '@/lib/api/types';
import type { CimulateRestoreContextResponse } from '@/lib/cimulate/restore-context.types';
import type { CimulateContextSession } from './cimulate-context-session';
import type { CimulateRestoreInputs } from './cimulate-restoration';

let restoration: typeof import('./cimulate-restoration');
let availability: typeof import('./cimulate-availability');
const fetchMock = vi.fn<typeof fetch>();
const reload = vi.fn();
const context = { siteId: 'BeautyNext', localeId: 'en-US', currency: 'USD' };
const shopper: PublicSessionData = { userType: 'guest', usid: 'guest-a', customerId: 'guest-customer' };
const metadataKey = 'cim_af_conv_org_agent_context_session';

function inputs(overrides: Partial<CimulateRestoreInputs> = {}): CimulateRestoreInputs {
    return {
        context: { ...context },
        identity: { ...shopper, siteId: context.siteId, userType: 'guest' },
        publicSession: { ...shopper },
        config: {
            salesforceOrgId: 'org',
            esDeveloperName: 'agent',
            commerceClientScriptSourceUrl: 'https://cdn.example.com/messaging.js',
            scrt2Url: 'https://example.salesforce-scrt.com',
        },
        supportedCurrencies: ['USD', 'GBP'],
        enabled: true,
        ...overrides,
    };
}

function metadata(opened = false): CimulateContextSession {
    return {
        version: 1,
        context: { ...context },
        revision: 0,
        ...(opened && { conversation: { id: 'conversation-a', shopperKey: JSON.stringify(['guest', 'guest-a']) } }),
    };
}

function seed(opened = false) {
    const value = metadata(opened);
    sessionStorage.setItem(metadataKey, JSON.stringify(value));
    return value;
}

function fresh(url: string | URL | Request, overrides: Partial<CimulateRestoreContextResponse> = {}) {
    return {
        nonce: new URL(String(url)).searchParams.get('__cimulate_restore') ?? 'nonce',
        storefrontContext: { ...context },
        clientAuth: { ...shopper },
        ...overrides,
    };
}

function json(value: unknown, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function transition(type: 'pagehide' | 'pageshow', persisted = true) {
    act(() => {
        window.dispatchEvent(new PageTransitionEvent(type, { persisted }));
    });
}

beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('location', {
        origin: 'https://store.example',
        pathname: '/BeautyNext/en-US/login',
        search: '?code=private-code&state=private-state',
        href: 'https://store.example/BeautyNext/en-US/login?code=private-code&state=private-state',
        reload,
    });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation((url) => Promise.resolve(json(fresh(url))));
    restoration = await import('./cimulate-restoration');
    availability = await import('./cimulate-availability');
});

afterEach(() => {
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
    document.cookie = 'currency=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document.cookie = 'selectedCurrency=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document
        .querySelectorAll('[data-cimulate-restoring], [data-cimulate-quarantine], [data-test-portal]')
        .forEach((node) => node.remove());
    delete window.CimulateMessaging;
    delete window._BASE_PATH;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('Cimulate restore freshness transport', () => {
    it('bypasses caches and frozen auth headers, and sends only an origin referrer', async () => {
        const signal = new AbortController().signal;
        await restoration.fetchCimulateRestoreContext(context, undefined, 'nonce', signal);
        const [rawUrl, options] = fetchMock.mock.calls[0];
        const url = new URL(String(rawUrl));
        expect(url.origin).toBe('https://store.example');
        expect(url.pathname).toBe('/resource/cimulate-context');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            __cimulate_site: 'BeautyNext',
            __cimulate_locale: 'en-US',
            __cimulate_restore: 'nonce',
            site: 'BeautyNext',
            lng: 'en-US',
        });
        expect(options).toMatchObject({
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            referrer: 'https://store.example/',
            referrerPolicy: 'same-origin',
            signal,
        });
        expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
            accept: 'application/json',
            'accept-language': 'en-US',
            'x-site-id': 'BeautyNext',
        });
        expect(JSON.stringify([rawUrl, options])).not.toMatch(/private-code|private-state|auth-context/i);
    });

    it('honors the app base path and custom site/locale query and header names', async () => {
        window._BASE_PATH = '/custom';
        await restoration.fetchCimulateRestoreContext(
            context,
            {
                siteDetectionConfig: { order: [], lookupQuerystring: 'store', lookupHeader: 'X-Store' },
                localeDetectionConfig: { order: [], lookupQuerystring: 'language', lookupHeader: 'X-Language' },
            },
            'nonce',
            new AbortController().signal
        );
        const [rawUrl, options] = fetchMock.mock.calls[0];
        const url = new URL(String(rawUrl));
        expect(url.pathname).toBe('/custom/resource/cimulate-context');
        expect(url.searchParams.get('store')).toBe('BeautyNext');
        expect(url.searchParams.get('language')).toBe('en-US');
        expect(url.searchParams.has('site')).toBe(false);
        expect(url.searchParams.has('lng')).toBe(false);
        expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
            accept: 'application/json',
            'x-store': 'BeautyNext',
            'x-language': 'en-US',
        });
    });

    it('honors explicitly disabled detection hints', async () => {
        await restoration.fetchCimulateRestoreContext(
            context,
            {
                siteDetectionConfig: { order: [], lookupQuerystring: '', lookupHeader: '' },
                localeDetectionConfig: { order: [], lookupQuerystring: '', lookupHeader: '' },
            },
            'nonce',
            new AbortController().signal
        );
        const [rawUrl, options] = fetchMock.mock.calls[0];
        expect([...new URL(String(rawUrl)).searchParams.keys()]).toEqual([
            '__cimulate_site',
            '__cimulate_locale',
            '__cimulate_restore',
        ]);
        expect(Object.fromEntries(new Headers(options?.headers))).toEqual({ accept: 'application/json' });
    });

    it.each([
        { siteDetectionConfig: { order: [], lookupQuerystring: '__cimulate_restore' } },
        { siteDetectionConfig: { order: [], lookupQuerystring: 'lng' } },
        { siteDetectionConfig: { order: [], lookupHeader: 'accept-language' } },
    ])('rejects ambiguous detection configuration before fetching: %j', async (config) => {
        await expect(
            restoration.fetchCimulateRestoreContext(context, config, 'nonce', new AbortController().signal)
        ).rejects.toThrow('RESTORE_DETECTION_INVALID');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        null,
        [],
        { nonce: 'wrong', storefrontContext: context, clientAuth: shopper },
        { nonce: 'nonce', storefrontContext: { ...context, currency: '' }, clientAuth: shopper },
        { nonce: 'nonce', storefrontContext: context, clientAuth: { userType: 'anonymous' } },
        { nonce: 'nonce', storefrontContext: context, clientAuth: { ...shopper, usid: 7 } },
        ...['accessToken', 'refreshToken', 'idToken', 'codeVerifier'].map((key) => ({
            nonce: 'nonce',
            storefrontContext: context,
            clientAuth: { ...shopper, [key]: 'private-value' },
        })),
    ])('rejects stale or malformed freshness responses: %j', async (value) => {
        fetchMock.mockResolvedValueOnce(json(value));
        await expect(
            restoration.fetchCimulateRestoreContext(context, undefined, 'nonce', new AbortController().signal)
        ).rejects.toThrow('RESTORE_CONTEXT_INVALID');
    });

    it('rejects non-success responses without exposing a private response body', async () => {
        fetchMock.mockResolvedValueOnce(new Response('private server exception', { status: 503 }));
        await expect(
            restoration.fetchCimulateRestoreContext(context, undefined, 'nonce', new AbortController().signal)
        ).rejects.toThrow(/^RESTORE_CONTEXT_UNAVAILABLE$/);
    });
});

describe('Cimulate restore ownership checks', () => {
    it('requires the shopper subject even when a CCT or registered type hint is present', () => {
        expect(
            restoration.cimulateRestoreIdentityKey(
                { siteId: 'BeautyNext', userType: 'guest' },
                { authMode: 'client-context-token' }
            )
        ).toBeUndefined();
        expect(
            restoration.cimulateRestoreIdentityKey({ siteId: 'BeautyNext', userType: 'registered' }, {})
        ).toBeUndefined();
        expect(
            restoration.matchesCimulateRestoreIdentity(inputs({ identity: undefined }), fresh('https://store.example'))
        ).toBe(false);
    });

    it('matches identity only when subject, auth version and mode remain the same', () => {
        const current = inputs();
        expect(restoration.matchesCimulateRestoreIdentity(current, fresh('https://store.example'))).toBe(true);
        expect(
            restoration.matchesCimulateRestoreIdentity(
                current,
                fresh('https://store.example', { clientAuth: { ...shopper, authContextVersion: 'new' } })
            )
        ).toBe(false);
        expect(
            restoration.matchesCimulateRestoreIdentity(
                current,
                fresh('https://store.example', { clientAuth: { ...shopper, authMode: 'client-context-token' } })
            )
        ).toBe(false);
    });

    it('rejects missing metadata, changed revisions and changed conversation ownership', () => {
        const current = metadata(true);
        expect(restoration.sameCimulateRestoreMetadata(current, structuredClone(current))).toBe(true);
        expect(restoration.sameCimulateRestoreMetadata(undefined, undefined)).toBe(false);
        expect(restoration.sameCimulateRestoreMetadata(current, { ...current, revision: 2 })).toBe(false);
        expect(
            restoration.sameCimulateRestoreMetadata(current, {
                ...current,
                conversation: { id: 'conversation-a', shopperKey: 'different-shopper' },
            })
        ).toBe(false);
        expect(restoration.sameCimulateRestoreMetadata(current, { ...current, retiredConversationId: 'old' })).toBe(
            false
        );
    });
});

describe('Cimulate cached-page restore coordinator', () => {
    it.each([
        false,
        true,
    ])('keeps an unchanged %s-opened conversation without reload or metadata writes', async (opened) => {
        const initial = seed(opened);
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        const { result } = renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        expect(result.current).toBe(true);
        transition('pageshow');
        await waitFor(() => expect(result.current).toBe(false));
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(reload).not.toHaveBeenCalled();
        expect(availability.isCimulateWidgetQuarantined()).toBe(false);
        expect(document.querySelector('[data-cimulate-restoring]')).toBeNull();
        expect(JSON.parse(sessionStorage.getItem(metadataKey) ?? 'null')).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
    });

    it('keeps SDK portals hidden and discards actions while freshness validation is pending', async () => {
        seed(true);
        let resolveFetch: ((value: Response) => void) | undefined;
        fetchMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        );
        const sendMessage = vi.fn().mockResolvedValue({ outcome: 'success' });
        window.CimulateMessaging = { injectMessagingWidget: vi.fn(), eventHandlers: { session: { sendMessage } } };
        const portal = document.createElement('div');
        portal.className = 'commerce-client-shopper-agent';
        portal.setAttribute('data-test-portal', '');
        document.body.appendChild(portal);
        const { result } = renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        expect(portal).not.toBeVisible();
        transition('pageshow');
        expect(result.current).toBe(true);
        const actions = await import('./cimulate.utils');
        actions.openAgentWidgetAndSendMessage('discard while restoring');
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
        const request = fetchMock.mock.calls[0][0];
        await act(() => {
            resolveFetch?.(json(fresh(request)));
            return Promise.resolve();
        });
        await waitFor(() => expect(result.current).toBe(false));
        expect(portal).toBeVisible();
        // A live controller must authorize actions after its own identity linking completes.
        actions.flushPendingCimulateActions();
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('rejects an A to B to A metadata revision without rewriting the final A tuple', () => {
        const initial = seed(true);
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        const changed = { ...initial, revision: 2 };
        sessionStorage.setItem(metadataKey, JSON.stringify(changed));
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        transition('pageshow');
        expect(reload).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(JSON.parse(sessionStorage.getItem(metadataKey) ?? 'null')).toEqual(changed);
        expect(write).not.toHaveBeenCalled();
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });

    it.each([
        { name: 'fresh currency changed', response: { storefrontContext: { ...context, currency: 'GBP' } } },
        { name: 'fresh site changed', response: { storefrontContext: { ...context, siteId: 'MarketStreet' } } },
        { name: 'fresh locale changed', response: { storefrontContext: { ...context, localeId: 'en-GB' } } },
        { name: 'guest rotated', response: { clientAuth: { ...shopper, usid: 'guest-b' } } },
        { name: 'auth context changed', response: { clientAuth: { ...shopper, authContextVersion: 'new' } } },
        {
            name: 'unknown CCT subject',
            response: { clientAuth: { userType: 'guest' as const, authMode: 'client-context-token' as const } },
        },
    ])('falls back when $name', async ({ response }) => {
        const initial = seed();
        fetchMock.mockImplementationOnce((url) => Promise.resolve(json(fresh(url, response))));
        const write = vi.spyOn(sessionStorage, 'setItem').mockClear();
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        transition('pageshow');
        await waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
        expect(JSON.parse(sessionStorage.getItem(metadataKey) ?? 'null')).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
    });

    it('falls back for registered account A to B even when the guest-independent USID matches', async () => {
        seed();
        const accountA = { ...shopper, userType: 'registered' as const, customerId: 'account-a' };
        fetchMock.mockImplementationOnce((url) =>
            Promise.resolve(json(fresh(url, { clientAuth: { ...accountA, customerId: 'account-b' } })))
        );
        renderHook(() =>
            restoration.useCimulateRestoration(
                inputs({ identity: { ...accountA, siteId: 'BeautyNext' }, publicSession: accountA })
            )
        );
        transition('pagehide');
        transition('pageshow');
        await waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });

    it.each([
        undefined,
        'selectedCurrency',
    ])('rejects a live GBP cookie against frozen USD providers using cookie %s', async (name) => {
        const initial = seed();
        renderHook(() =>
            restoration.useCimulateRestoration(inputs({ appConfig: { siteContext: { currencyCookieName: name } } }))
        );
        transition('pagehide');
        document.cookie = `${name ?? 'currency'}=IkdCUCI%3D; path=/`;
        transition('pageshow');
        await waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(JSON.parse(sessionStorage.getItem(metadataKey) ?? 'null')).toEqual(initial);
    });

    it('does not override a merchant-disabled currency cookie', async () => {
        seed();
        renderHook(() =>
            restoration.useCimulateRestoration(inputs({ appConfig: { siteContext: { currencyCookieName: '' } } }))
        );
        transition('pagehide');
        document.cookie = 'currency=IkdCUCI%3D; path=/';
        transition('pageshow');
        await waitFor(() => expect(availability.isCimulateRestoring()).toBe(false));
        expect(reload).not.toHaveBeenCalled();
    });

    it.each(['rejection', 'wrong nonce', 'malformed JSON'] as const)('keeps the gate closed on %s', async (failure) => {
        seed();
        fetchMock.mockImplementationOnce(() =>
            failure === 'rejection'
                ? Promise.reject(new Error('private network failure'))
                : Promise.resolve(
                      failure === 'wrong nonce'
                          ? json(fresh('https://store.example', { nonce: 'stale' }))
                          : new Response('{invalid')
                  )
        );
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        transition('pageshow');
        await waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(availability.isCimulateRestoring()).toBe(true);
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });

    it('aborts a timed-out freshness request and reloads with the gate still closed', async () => {
        vi.useFakeTimers();
        seed();
        fetchMock.mockImplementationOnce(
            (_url, options) =>
                new Promise((_resolve, reject) => {
                    options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                })
        );
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        transition('pageshow');
        await act(() => vi.advanceTimersByTimeAsync(15000));
        expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(reload).toHaveBeenCalledOnce();
        expect(availability.isCimulateRestoring()).toBe(true);
    });

    it('does not treat an in-flight SDK transition as safe when the tuple matches', () => {
        seed();
        availability.subscribeCimulateRestoration((phase) => phase !== 'suspend');
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        transition('pageshow');
        expect(reload).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rechecks metadata after an asynchronous response before revealing the widget', async () => {
        const initial = seed();
        let resolveFetch: ((value: Response) => void) | undefined;
        fetchMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        );
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide');
        transition('pageshow');
        sessionStorage.setItem(metadataKey, JSON.stringify({ ...initial, revision: 2 }));
        await act(() => {
            resolveFetch?.(json(fresh(fetchMock.mock.calls[0][0])));
            return Promise.resolve();
        });
        await waitFor(() => expect(reload).toHaveBeenCalledOnce());
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });

    it('ignores ordinary page transitions', () => {
        seed();
        const { result } = renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pagehide', false);
        transition('pageshow', false);
        expect(result.current).toBe(false);
        expect(reload).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reloads a restored document without a captured baseline', () => {
        seed();
        renderHook(() => restoration.useCimulateRestoration(inputs()));
        transition('pageshow');
        expect(reload).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(availability.isCimulateWidgetQuarantined()).toBe(true);
    });
});
