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
 * The statistics of the real SCAPI clients: `clients.stats` counts the calls that reach the network, below the
 * request-scoped dedupe and above whichever runtime fetch sends them, and lets its guards refuse a call first. Clients
 * bound to the same request signal share them; clients without a signal share those of their router context.
 */
import { RouterContextProvider } from 'react-router';
import {
    runWithCloudflareContext,
    type CloudflarePlatformContext,
} from '@salesforce/storefront-next-runtime/cloudflare';
import { Runtime, registerRuntime } from '@salesforce/storefront-next-runtime/runtime';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApiClients } from '@/lib/api-clients.server';
import { loggerContext } from '@/lib/logger.server';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import type { Logger } from '@/lib/logger';
import { authContext, authStorageContext } from '@/middlewares/auth.utils';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(() => ({
        commerce: {
            api: {
                shortCode: 'short-code',
                clientId: 'client-id',
                organizationId: 'organization-id',
                callback: '/callback',
            },
        },
        i18n: { fallbackLng: 'en-US' },
    })),
}));

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://storefront.example.com'),
}));

const createContext = () => {
    const context = new RouterContextProvider();
    context.set(siteContext, { site: { id: 'site-id' }, locale: { id: 'en-US' } } as never);
    context.set(authContext, {
        ref: Promise.resolve({ accessToken: 'access-token', userType: 'guest' as const }),
    });
    context.set(
        authStorageContext,
        new Map([
            ['accessToken', 'access-token'],
            ['userType', 'guest'],
        ])
    );
    context.set(maintenanceContext, createMaintenance());
    context.set(loggerContext, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger);
    return context;
};

describe('statistics of the SCAPI clients', () => {
    const network = vi.fn(() => Promise.resolve(Response.json({ id: 'category' })));

    beforeEach(() => {
        network.mockReset();
        network.mockImplementation(() => Promise.resolve(Response.json({ id: 'category' })));
        vi.stubGlobal('window', undefined);
        vi.stubGlobal('fetch', network);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        registerRuntime(undefined);
    });

    const category = (clients: ReturnType<typeof createApiClients>, id: string) =>
        clients.shopperProducts.getCategory({ params: { path: { id } } });

    /** Refuses every call after the first `max` of the request, as a limit of the GraphQL layer does. */
    const refuseAfter = (clients: ReturnType<typeof createApiClients>, max: number) =>
        clients.stats.guard((calls) => {
            if (calls >= max) throw new Error('over the limit');
        });

    test('refuses the call after the limit before it reaches the network', async () => {
        const clients = createApiClients(createContext());
        refuseAfter(clients, 2);

        await category(clients, 'a');
        await category(clients, 'b');
        await expect(category(clients, 'c')).rejects.toThrow('over the limit');

        expect(network).toHaveBeenCalledTimes(2);
        expect(clients.stats.calls()).toBe(2);
    });

    test('counts several identical reads that the request-scoped dedupe collapses once, as it sends them once', async () => {
        const clients = createApiClients(createContext());

        await Promise.all([category(clients, 'a'), category(clients, 'a')]);

        expect(network).toHaveBeenCalledTimes(1);
        expect(clients.stats.calls()).toBe(1);
    });

    test('keeps the count of one request apart from another', async () => {
        const first = createApiClients(createContext());
        const second = createApiClients(createContext());
        refuseAfter(first, 1);

        await category(first, 'a');
        await category(second, 'a');
        await category(second, 'b');

        expect([first.stats.calls(), second.stats.calls()]).toEqual([1, 2]);
    });

    test('shares the count and the guards among all clients bound to one signal, such as the sign-in with its own clients', async () => {
        const context = createContext();
        const { signal } = new AbortController();
        const requestClients = createApiClients(context, { signal });
        const loginClients = createApiClients(context, { signal });
        refuseAfter(requestClients, 1);

        await category(loginClients, 'a');

        expect(requestClients.stats).toBe(loginClients.stats);
        expect(requestClients.stats.calls()).toBe(1);
        await expect(category(requestClients, 'b')).rejects.toThrow('over the limit');
        expect(network).toHaveBeenCalledTimes(1);
    });

    test('shares the count and the guards among the clients of one request that have no signal', async () => {
        const context = createContext();
        const first = createApiClients(context);
        const second = createApiClients(context);

        await category(first, 'a');

        expect(first.stats).toBe(second.stats);
        expect(second.stats.calls()).toBe(1);
    });

    test('keeps the guards and the count of a signal apart from other signals and from the clients without one', async () => {
        const context = createContext();
        const bound = createApiClients(context, { signal: new AbortController().signal });
        const otherBound = createApiClients(context, { signal: new AbortController().signal });
        const unbound = createApiClients(context);
        refuseAfter(bound, 0);

        await category(unbound, 'a');
        await category(otherBound, 'b');
        await expect(category(bound, 'c')).rejects.toThrow('over the limit');

        expect([bound.stats.calls(), otherBound.stats.calls(), unbound.stats.calls()]).toEqual([0, 1, 2]);
        expect(new Set([bound.stats, otherBound.stats, unbound.stats]).size).toBe(3);
    });

    test('counts the calls of every signal in the request, which is the statistics of the clients without one', async () => {
        const context = createContext();
        const bound = createApiClients(context, { signal: new AbortController().signal });
        const otherBound = createApiClients(context, { signal: new AbortController().signal });
        const unbound = createApiClients(context);

        await category(unbound, 'a');
        await category(bound, 'b');
        await category(otherBound, 'c');

        expect(bound.stats.request).toBe(unbound.stats);
        expect(otherBound.stats.request).toBe(unbound.stats);
        expect(unbound.stats.request).toBe(unbound.stats);
        expect([bound.stats.calls(), otherBound.stats.calls(), unbound.stats.calls()]).toEqual([1, 1, 3]);
    });

    test('hands the error of a guard to the caller unchanged through the real clients', async () => {
        const clients = createApiClients(createContext());
        const error = Object.assign(new Error('over the limit'), { extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
        clients.stats.guard(() => {
            throw error;
        });

        await expect(category(clients, 'a')).rejects.toBe(error);
    });

    test('counts the calls of every client, whatever its API', async () => {
        const clients = createApiClients(createContext());

        await category(clients, 'a');
        await clients.shopperSearch.productSearch({ params: { query: { q: 'shirt' } } });

        expect(clients.stats.calls()).toBe(2);
    });

    test('counts the calls of the SLAS sign-in', async () => {
        const clients = createApiClients(createContext());
        network.mockImplementation(() =>
            Promise.resolve(
                Response.json(
                    { access_token: 'access', refresh_token: 'refresh' },
                    { headers: { location: 'https://storefront.example.com/callback?code=code&usid=usid' } }
                )
            )
        );

        await clients.auth.loginWithCredentials({ username: 'shopper@example.com', password: 'secret' });

        expect(clients.stats.calls()).toBe(network.mock.calls.length);
        expect(clients.stats.calls()).toBeGreaterThan(0);
    });

    test('counts and refuses the calls that the platform sends on Cloudflare, which never reach globalThis.fetch', async () => {
        const fetchScapi = vi.fn(() => Promise.resolve(Response.json({ id: 'category' })));
        registerRuntime(Runtime.CLOUDFLARE);

        const { refusal, calls } = await runWithCloudflareContext(
            { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
            async () => {
                const clients = createApiClients(createContext());
                refuseAfter(clients, 1);
                await category(clients, 'a');
                const second = await category(clients, 'b').catch((error: unknown) => error);
                return { refusal: second, calls: clients.stats.calls() };
            }
        );

        expect(refusal).toMatchObject({ message: 'over the limit' });
        expect(fetchScapi).toHaveBeenCalledOnce();
        expect(network).not.toHaveBeenCalled();
        expect(calls).toBe(1);
    });

    test('counts identical concurrent reads once on Cloudflare as well, where the platform sends them', async () => {
        const fetchScapi = vi.fn(() => Promise.resolve(Response.json({ id: 'category' })));
        registerRuntime(Runtime.CLOUDFLARE);

        const calls = await runWithCloudflareContext(
            { scapi: { fetch: fetchScapi } } as unknown as CloudflarePlatformContext,
            async () => {
                const clients = createApiClients(createContext());
                await Promise.all([category(clients, 'a'), category(clients, 'a')]);
                return clients.stats.calls();
            }
        );

        expect(fetchScapi).toHaveBeenCalledOnce();
        expect(calls).toBe(1);
    });
});
