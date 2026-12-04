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
/** The fetch calls of one operation: counted from where it began, capped by the limits it registers. */
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApiClients } from '@/lib/api-clients.server';
import { createApiClientStats } from '@/lib/api-clients.stats.server';
import { loggerContext } from '@/lib/logger.server';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import type { Logger } from '@/lib/logger';
import { authContext, authStorageContext } from '@/middlewares/auth.utils';
import { createUpstream } from './upstream.server';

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

const TOO_MANY = 'Too many upstream calls in one request.';

/** An operation's own clients inside a request: their calls count in both layers, as `getApiClientStats` chains them. */
function setupInRequest() {
    const request = createApiClientStats();
    const operation = createApiClientStats(request);
    const sendWith = (layer: typeof request) => {
        const send = layer.count(() => Promise.resolve(new Response('ok')));
        return () => send('https://scapi.test/x');
    };
    return { operation: operation.stats, sendOperation: sendWith(operation), sendRequest: sendWith(request) };
}

function setup() {
    const { stats, count } = createApiClientStats();
    const send = count(() => Promise.resolve(new Response('ok')));
    return { stats, send: () => send('https://scapi.test/x') };
}

describe('calls', () => {
    test('count the calls made since the operation began, not those of the request before it', async () => {
        const { stats, send } = setup();
        await send();
        const upstream = createUpstream(stats);

        expect(upstream.calls()).toBe(0);
        await send();
        await send();

        expect(upstream.calls()).toBe(2);
        expect(stats.calls()).toBe(3);
    });
});

describe('scopes', () => {
    test('count the calls of the whole request by default, from where the operation began', async () => {
        const { operation, sendOperation, sendRequest } = setupInRequest();
        await sendRequest();
        const upstream = createUpstream(operation);

        await sendOperation();
        await sendRequest();

        expect(upstream.calls()).toBe(2);
        expect(upstream.calls('request')).toBe(2);
    });

    test('count only the calls of the operation own clients with the operation scope', async () => {
        const { operation, sendOperation, sendRequest } = setupInRequest();
        const upstream = createUpstream(operation);

        await sendOperation();
        await sendRequest();
        await sendRequest();

        expect(upstream.calls('operation')).toBe(1);
    });

    test('limit the request: the calls of the request own clients use up the budget of the operation', async () => {
        const { operation, sendOperation, sendRequest } = setupInRequest();
        const upstream = createUpstream(operation);
        upstream.limit(2);

        await sendRequest();
        await sendOperation();

        await expect(sendOperation()).rejects.toThrow(TOO_MANY);
    });

    test('limit the operation alone with the operation scope, however many calls the rest of the request makes', async () => {
        const { operation, sendOperation, sendRequest } = setupInRequest();
        const upstream = createUpstream(operation);
        upstream.limit(2, 'operation');

        await sendRequest();
        await sendRequest();
        await sendRequest();
        await sendOperation();
        await sendOperation();

        await expect(sendOperation()).rejects.toThrow(TOO_MANY);
    });

    test('apply both limits: the one reached first refuses', async () => {
        const { operation, sendOperation, sendRequest } = setupInRequest();
        const upstream = createUpstream(operation);
        upstream.limit(5, 'request');
        upstream.limit(1, 'operation');

        await sendOperation();

        await expect(sendOperation()).rejects.toThrow(TOO_MANY);
        await sendRequest();
        expect(upstream.calls('request')).toBe(2);
    });

    test('are the same for clients that are the request own', async () => {
        const { stats, send } = setup();
        await send();
        const upstream = createUpstream(stats);
        upstream.limit(1, 'operation');

        await send();

        expect(upstream.calls('operation')).toBe(1);
        expect(upstream.calls('request')).toBe(1);
        await expect(send()).rejects.toThrow(TOO_MANY);
    });
});

describe('limit', () => {
    test('lets exactly max calls through and refuses the next with TOO_MANY_UPSTREAM_CALLS', async () => {
        const { stats, send } = setup();
        const upstream = createUpstream(stats);
        upstream.limit(2);

        await send();
        await send();

        await expect(send()).rejects.toThrow(TOO_MANY);
        expect(stats.calls()).toBe(2);
    });

    test('counts only the calls since the operation began', async () => {
        const { stats, send } = setup();
        await send();
        await send();
        const upstream = createUpstream(stats);
        upstream.limit(1);

        await send();

        await expect(send()).rejects.toThrow(TOO_MANY);
    });

    test('applies to calls already made when set late', async () => {
        const { stats, send } = setup();
        const upstream = createUpstream(stats);
        await send();
        await send();

        upstream.limit(2);

        await expect(send()).rejects.toThrow(TOO_MANY);
    });

    test('lets the strictest of several limits apply', async () => {
        const { stats, send } = setup();
        const upstream = createUpstream(stats);
        upstream.limit(3);
        upstream.limit(1);
        upstream.limit(5);

        await send();

        await expect(send()).rejects.toThrow(TOO_MANY);
    });

    test('refuses a call of any clients that share the statistics, such as the sign-in of the session', async () => {
        const { stats, count } = createApiClientStats();
        const otherClients = count(() => Promise.resolve(new Response('ok')));
        const upstream = createUpstream(stats);
        upstream.limit(0);

        await expect(otherClients('https://scapi.test/slas/login')).rejects.toThrow(TOO_MANY);
    });

    test('creates a fresh error for each refused call', async () => {
        const { stats, send } = setup();
        createUpstream(stats).limit(0);

        const first = await send().catch((caught: unknown) => caught);
        const second = await send().catch((caught: unknown) => caught);

        expect(first).toMatchObject({ extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
        expect(second).toMatchObject({ extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
        expect(second).not.toBe(first);
    });

    test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s as max', (max) => {
        const { stats } = setup();

        expect(() => createUpstream(stats).limit(max)).toThrow(RangeError);
    });
});

describe('clients without statistics', () => {
    test.each<unknown>([
        undefined,
        null,
        {},
        { calls: () => 0 },
        { guard: () => undefined },
        { calls: () => 0, guard: () => undefined },
        { calls: () => 0, guard: () => undefined, request: {} },
    ])('fail loudly instead of running without a limit: %j', (stats) => {
        expect(() => createUpstream(stats as never)).toThrow('createClients must return clients from createApiClients');
    });
});

describe('over the real SCAPI clients', () => {
    const network = vi.fn(() => Promise.resolve(Response.json({ id: 'category' })));

    beforeEach(() => {
        network.mockClear();
        vi.stubGlobal('window', undefined);
        vi.stubGlobal('fetch', network);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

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
        context.set(loggerContext, {
            debug: vi.fn(),
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        } as unknown as Logger);
        return context;
    };

    const category = (clients: ReturnType<typeof createApiClients>, id: string) =>
        clients.shopperProducts.getCategory({ params: { path: { id } } });

    test('refuses the call over the limit before it reaches the network, with TOO_MANY_UPSTREAM_CALLS', async () => {
        const clients = createApiClients(createContext());
        createUpstream(clients.stats).limit(1);

        await category(clients, 'a');
        const refusal = await category(clients, 'b').catch((caught: unknown) => caught);

        expect(refusal).toMatchObject({ extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
        expect(network).toHaveBeenCalledTimes(1);
    });

    test('counts and refuses the calls of the clients bound to the operation signal, its sign-in clients included', async () => {
        const context = createContext();
        const { signal } = new AbortController();
        const clients = createApiClients(context, { signal });
        const loginClients = createApiClients(context, { signal });
        await category(clients, 'before');
        const upstream = createUpstream(clients.stats);
        upstream.limit(1);

        await category(loginClients, 'a');

        expect(upstream.calls()).toBe(1);
        await expect(category(clients, 'b')).rejects.toThrow(TOO_MANY);
        expect(network).toHaveBeenCalledTimes(2);
    });

    test('counts the calls other code makes in the same request in the request scope, but refuses only the operation own', async () => {
        const context = createContext();
        const operationClients = createApiClients(context, { signal: new AbortController().signal });
        const loaderClients = createApiClients(context);
        const upstream = createUpstream(operationClients.stats);
        upstream.limit(3);

        await category(loaderClients, 'a');
        await category(loaderClients, 'b');
        await category(operationClients, 'c');

        expect([upstream.calls(), upstream.calls('operation')]).toEqual([3, 1]);
        await expect(category(operationClients, 'd')).rejects.toThrow(TOO_MANY);
        await category(loaderClients, 'e');
        expect(network).toHaveBeenCalledTimes(4);
    });

    test('ignores the calls other code makes in the same request in the operation scope', async () => {
        const context = createContext();
        const operationClients = createApiClients(context, { signal: new AbortController().signal });
        const loaderClients = createApiClients(context);
        const upstream = createUpstream(operationClients.stats);
        upstream.limit(1, 'operation');

        await category(loaderClients, 'a');
        await category(loaderClients, 'b');
        await category(operationClients, 'c');

        expect(upstream.calls('operation')).toBe(1);
        await expect(category(operationClients, 'd')).rejects.toThrow(TOO_MANY);
    });

    test('gives each of two operations on one request its own count and limit in the operation scope', async () => {
        const context = createContext();
        const first = createApiClients(context, { signal: new AbortController().signal });
        const second = createApiClients(context, { signal: new AbortController().signal });
        const firstUpstream = createUpstream(first.stats);
        const secondUpstream = createUpstream(second.stats);
        firstUpstream.limit(1, 'operation');
        secondUpstream.limit(2, 'operation');

        await category(first, 'a');
        await category(second, 'b');
        await category(second, 'c');

        expect([firstUpstream.calls('operation'), secondUpstream.calls('operation')]).toEqual([1, 2]);
        await expect(category(first, 'd')).rejects.toThrow(TOO_MANY);
        await expect(category(second, 'e')).rejects.toThrow(TOO_MANY);
    });

    test('shares one budget among two operations on one request in the request scope', async () => {
        const context = createContext();
        const first = createApiClients(context, { signal: new AbortController().signal });
        const second = createApiClients(context, { signal: new AbortController().signal });
        createUpstream(first.stats).limit(3);

        await category(first, 'a');
        await category(second, 'b');
        await category(second, 'c');

        await expect(category(first, 'd')).rejects.toThrow(TOO_MANY);
        await category(second, 'e');
    });
});
