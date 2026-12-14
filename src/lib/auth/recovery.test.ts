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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAuthRecovery, getAuthRecovery, observeAuthFailures } from '@/lib/auth/recovery';

afterEach(() => {
    vi.unstubAllGlobals();
    clearAuthRecovery();
});
const failure = (url = '/login/agent') =>
    new Response('{"error":"ORDER_OUTCOME_UNKNOWN"}', {
        status: 502,
        headers: { 'x-sfnext-auth-error': 'TAOB_REAUTH_REQUIRED', 'x-sfnext-auth-recovery-url': url },
    });

describe('authentication recovery observer', () => {
    it('preserves an ambiguous order response and body without retry or mount-time fetching', async () => {
        window.history.pushState({}, '', '/global/en-GB/checkout');
        const response = failure();
        const transport = vi.fn().mockResolvedValue(response);
        vi.stubGlobal('fetch', transport);
        const stop = observeAuthFailures('v1');
        expect(transport).not.toHaveBeenCalled();
        const observed = await fetch('/action/place-order?__authContext=v1', { method: 'POST' });
        expect(observed).toBe(response);
        expect(await observed.json()).toEqual({ error: 'ORDER_OUTCOME_UNKNOWN' });
        expect(transport).toHaveBeenCalledOnce();
        expect(getAuthRecovery()).toMatchObject({
            url: `/login/agent?returnUrl=${encodeURIComponent('/global/en-GB/checkout')}`,
            contextVersion: 'v1',
        });
        stop();
        expect(window.fetch).toBe(transport);
    });

    it('returns an expired action to the page the agent is on, keeping its query string', async () => {
        window.history.pushState({}, '', '/global/en-GB/p/25591227M?pid=701643477180M');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failure('/login/agent?returnUrl=%2Faction%2Fcart-item-add')));
        const stop = observeAuthFailures('v1');
        await fetch('/action/cart-item-add.data?__authContext=v1', { method: 'POST' });
        expect(getAuthRecovery()?.url).toBe(
            `/login/agent?returnUrl=${encodeURIComponent('/global/en-GB/p/25591227M?pid=701643477180M')}`
        );
        stop();
    });

    it('reloads the page the agent is on when an action reports its own endpoint after the session ended', async () => {
        window.history.pushState({}, '', '/global/en-GB/p/25591227M?pid=701643477180M');
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response('{"error":"AUTH_CONTEXT_CHANGED"}', {
                    status: 401,
                    headers: {
                        'x-sfnext-auth-error': 'AUTH_CONTEXT_CHANGED',
                        'x-sfnext-auth-recovery-url': '/action/cart-item-add',
                    },
                })
            )
        );
        const stop = observeAuthFailures();
        await fetch('/action/cart-item-add.data', { method: 'POST' });
        expect(getAuthRecovery()).toMatchObject({
            url: '/global/en-GB/p/25591227M?pid=701643477180M',
            code: 'AUTH_CONTEXT_CHANGED',
        });
        stop();
    });

    it('adds no return page to a changed-context recovery that is not the agent entry page', async () => {
        window.history.pushState({}, '', '/global/en-GB/cart');
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response('{"error":"AUTH_CONTEXT_CHANGED"}', {
                    status: 409,
                    headers: { 'x-sfnext-auth-error': 'AUTH_CONTEXT_CHANGED', 'x-sfnext-auth-recovery-url': '/' },
                })
            )
        );
        const stop = observeAuthFailures('v1');
        await fetch('/action/cart-item-update?__authContext=v1', { method: 'POST' });
        expect(getAuthRecovery()?.url).toBe('/');
        stop();
    });

    it('keeps the server-chosen return page for a failing page navigation', async () => {
        window.history.pushState({}, '', '/global/en-GB/cart');
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(failure('/login/agent?returnUrl=%2Fglobal%2Fen-GB%2Fwishlist'))
        );
        const stop = observeAuthFailures('v1');
        await fetch('/global/en-GB/wishlist.data?__authContext=v1');
        expect(getAuthRecovery()?.url).toBe('/login/agent?returnUrl=%2Fglobal%2Fen-GB%2Fwishlist');
        stop();
    });

    it.each([
        'https://unrelated.example/login/agent',
        '/resource/replay-order',
        '/action/place-order',
    ])('ignores unsafe recovery destinations %s', async (destination) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failure(destination)));
        const stop = observeAuthFailures('v1');
        await fetch('/action/place-order?__authContext=v1');
        expect(getAuthRecovery()).toBeNull();
        stop();
    });

    it('ignores failures from a previous context and from requests completed after unmount', async () => {
        let complete!: (response: Response) => void;
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValueOnce(failure())
                .mockImplementationOnce(
                    () =>
                        new Promise<Response>((resolve) => {
                            complete = resolve;
                        })
                )
        );
        const stop = observeAuthFailures('current');
        await fetch('/action/place-order?__authContext=previous');
        expect(getAuthRecovery()).toBeNull();
        const pending = fetch('/action/place-order?__authContext=current');
        stop();
        complete(failure());
        await pending;
        expect(getAuthRecovery()).toBeNull();
    });
});
