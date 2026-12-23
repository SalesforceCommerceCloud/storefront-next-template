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
 * The executor route end to end: a storefront's remote `execute` talks to the route, which runs the real engine over
 * stubbed SCAPI clients. The storefront side applies the effects it receives to mocked basket and auth modules, so what
 * the session would store is observable.
 */
import { RouterContextProvider } from 'react-router';
import { parse, buildSchema } from 'graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { asApiClients, bearerRouterContext } from '@/graphql/__fixtures__/harness';
import { remoteConnectionContext } from '@/graphql/execute/connection.server';
import { createRemoteExecutor } from '@/graphql/execute/remote.server';
import { authContext, scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { destroyBasket, getBasketSnapshot, updateBasketResource } from '@/middlewares/basket.server';
import { updateAuth } from '@/middlewares/auth.server';
import { action, loader } from './api.graphql-remote';

vi.mock('@/middlewares/basket.server', () => ({
    getBasketSnapshot: vi.fn(),
    updateBasketResource: vi.fn(),
    destroyBasket: vi.fn(),
}));
vi.mock('@/middlewares/auth.server', () => ({ updateAuth: vi.fn(), loginRegisteredUser: vi.fn() }));

const clients = vi.hoisted(() => ({ current: undefined as unknown }));
const engineLookups = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/graphql/engine.server', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/graphql/engine.server')>();
    let engine: ReturnType<typeof original.createGraphqlEngine> | undefined;
    return {
        ...original,
        getGraphqlEngine: () => {
            engineLookups.count += 1;
            return (engine ??= original.createGraphqlEngine({
                createClients: () => clients.current as never,
                rules: [],
                middleware: { operation: [] },
            }));
        },
    };
});

const BASKET = { basketId: 'b1', currency: 'USD', productTotal: 10, orderTotal: 12, productItems: [] };
const ADD = parse('mutation { addToCart(input: { productId: "p1", quantity: 2 }) { basketId } }');

function stubClients() {
    const stub = {
        shopperBasketsV2: {
            getBasket: vi.fn(() => Promise.resolve({ data: BASKET })),
            createBasket: vi.fn(() => Promise.resolve({ data: { basketId: 'new1' } })),
            addItemToBasket: vi.fn(() => Promise.resolve({ data: { ...BASKET, basketId: 'added' } })),
        },
    };
    clients.current = asApiClients(stub);
    return stub;
}

/** The BFF side of a request: the context the middlewares leave for a bearer request to the executor. */
function executorContext(currencies = ['USD', 'EUR']) {
    const context = bearerRouterContext('tok');
    context.set(siteContext, {
        site: { id: 'RefArch', supportedCurrencies: currencies },
        locale: { id: 'en-US' },
        currency: 'USD',
    } as never);
    return context;
}

/** The storefront's `execute` with its `fetch` replaced by the route; `seen` collects what the route was asked. */
function storefront({ currency = 'EUR', currencies }: { currency?: string; currencies?: string[] } = {}) {
    const seen: { request: Request; context: RouterContextProvider }[] = [];
    const context = new RouterContextProvider();
    context.set(authContext, { ref: Promise.resolve({ accessToken: 'tok' }) } as never);
    context.set(siteContext, { site: { id: 'RefArch' }, locale: { id: 'en-US' }, currency } as never);
    context.set(scapiAuthenticationContext, { type: 'session' });
    context.set(remoteConnectionContext, (target) => ({
        url: new URL(target.pathname, 'http://bff'),
        fetch(input, init) {
            const request = new Request(input, init);
            const bff = executorContext(currencies);
            seen.push({ request, context: bff });
            return action({ request, context: bff, params: {}, unstable_pattern: '' } as never);
        },
    }));
    const execute = createRemoteExecutor({
        url: 'service://graphql-engine/api/graphql-remote',
        schema: buildSchema(
            'type Query { basket: Basket } type Mutation { addToCart(input: AddInput!): Basket } input AddInput { productId: String! quantity: Int! } type Basket { basketId: String }'
        ),
    });
    const run = (document = ADD) =>
        execute(
            { request: new Request('http://storefront/p', { method: 'POST' }), context },
            { query: document as never }
        );
    return { run, seen };
}

beforeEach(() => {
    vi.mocked(getBasketSnapshot).mockReturnValue({ basketId: 'b1' } as never);
    vi.mocked(updateBasketResource).mockClear();
    vi.mocked(destroyBasket).mockClear();
    vi.mocked(updateAuth).mockClear();
});

describe('executor route', () => {
    // Keep this the first request of the file: the server is cached for the life of the module.
    test('builds the server once for concurrent first requests', async () => {
        stubClients();
        engineLookups.count = 0;
        const send = () =>
            action({
                request: new Request('http://bff/api/graphql-remote', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
                    body: JSON.stringify({ query: '{ __typename }', extensions: { state: { currency: 'USD' } } }),
                }),
                context: executorContext(),
                params: {},
            } as never);

        await Promise.all([send(), send(), send()]);

        expect(engineLookups.count).toBe(1);
    });

    test('runs a mutation on the BFF and hands the storefront the full basket as an effect', async () => {
        const scapi = stubClients();
        const { run } = storefront();

        const result = await run();

        expect(result.data).toEqual({ addToCart: { basketId: 'added' } });
        expect(scapi.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b1' } } })
        );
        expect(updateBasketResource).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ basketId: 'added' })
        );
    });

    test('takes the basket id from the forwarded state, not from a cookie', async () => {
        const scapi = stubClients();
        vi.mocked(getBasketSnapshot).mockReturnValue({ basketId: 'other' } as never);

        await storefront().run();

        expect(scapi.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'other' } } });
    });

    test('creates a basket for a session that has none', async () => {
        const scapi = stubClients();
        vi.mocked(getBasketSnapshot).mockReturnValue(undefined as never);

        await storefront().run();

        expect(scapi.shopperBasketsV2.createBasket).toHaveBeenCalled();
        expect(updateBasketResource).toHaveBeenCalled();
    });

    test('answers with NDJSON and no cookie', async () => {
        stubClients();
        const bff = executorContext();
        const response = await action({
            request: new Request('http://bff/api/graphql-remote', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: 'Bearer tok',
                    accept: 'application/x-ndjson',
                },
                body: JSON.stringify({
                    query: 'mutation { addToCart(input: { productId: "p1", quantity: 1 }) { basketId } }',
                    extensions: { state: { basketId: 'b1', currency: 'USD' } },
                }),
            }),
            context: bff,
            params: {},
        } as never);

        expect(response.headers.get('content-type')).toContain('application/x-ndjson');
        expect(response.headers.get('cache-control')).toContain('no-store');
        expect(response.headers.get('set-cookie')).toBeNull();
        const frames = (await response.text())
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line));
        expect(frames.map((frame) => frame.t)).toEqual(['effect', 'result']);
    });

    test('runs the operation in the currency the storefront sent', async () => {
        stubClients();
        const { run, seen } = storefront({ currency: 'EUR' });

        await run();

        expect(seen).toHaveLength(1);
        expect(seen[0].context.get(siteContext)?.currency).toBe('EUR');
    });

    test('rejects a currency the site does not support with 400, before any operation runs', async () => {
        const scapi = stubClients();
        const response = await action({
            request: new Request('http://bff/api/graphql-remote', {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
                body: JSON.stringify({
                    query: '{ __typename }',
                    extensions: { state: { basketId: null, currency: 'JPY' } },
                }),
            }),
            context: executorContext(),
            params: {},
        } as never);

        expect(response.status).toBe(400);
        expect(scapi.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
    });

    test('rejects a request without session state with 400', async () => {
        stubClients();
        const response = await action({
            request: new Request('http://bff/api/graphql-remote', {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
                body: JSON.stringify({ query: '{ __typename }' }),
            }),
            context: executorContext(),
            params: {},
        } as never);

        expect(response.status).toBe(400);
    });

    test('answers a GET through the same server, so it cannot skip the state check', async () => {
        stubClients();
        const response = await loader({
            request: new Request('http://bff/api/graphql-remote?query=%7B__typename%7D', {
                headers: { authorization: 'Bearer tok' },
            }),
            context: executorContext(),
            params: {},
        } as never);

        expect(response.status).toBe(400);
        expect(response.headers.get('cache-control')).toContain('no-store');
    });
});
