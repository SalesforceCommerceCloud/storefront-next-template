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
/** The remote executor: the session state it sends, the effects it applies, and the transport it uses. */
import { RouterContextProvider } from 'react-router';
import { buildSchema, parse } from 'graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { correlationContext } from '@/lib/correlation';
import { authContext, scapiAuthenticationContext, signedUsidContext } from '@/middlewares/auth.utils';
import { destroyBasket, getBasketSnapshot, updateBasketResource } from '@/middlewares/basket.server';
import { updateAuth } from '@/middlewares/auth.server';
import { EXECUTOR_GUEST_SESSION_HEADER } from './headers.server';
import { buildContractSchema, createConfiguredRemoteExecutor, createRemoteExecutor } from './remote.server';
import { remoteConnectionContext } from './connection.server';

vi.mock('@/middlewares/basket.server', () => ({
    getBasketSnapshot: vi.fn(),
    updateBasketResource: vi.fn(),
    destroyBasket: vi.fn(),
}));
vi.mock('@/middlewares/auth.server', () => ({ updateAuth: vi.fn() }));

const schema = buildSchema('type Query { ping: String } type Mutation { touch: String }');
const URL_ = 'https://bff.example.com/api/graphql-remote';
const ndjson = (...frames: unknown[]) =>
    Promise.resolve(
        new Response(`${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`, {
            headers: { 'content-type': 'application/x-ndjson' },
        })
    );

function routerContext({
    accessToken = 'tok',
    currency = 'EUR',
}: {
    accessToken?: string | null;
    currency?: string;
} = {}) {
    const context = new RouterContextProvider();
    context.set(authContext, { ref: Promise.resolve(accessToken ? { accessToken } : undefined) } as never);
    context.set(siteContext, { site: { id: 'RefArch' }, locale: { id: 'en-US' }, currency } as never);
    context.set(correlationContext, 'corr-1');
    context.set(scapiAuthenticationContext, { type: 'session' });
    return context;
}

const run = (context: RouterContextProvider, fetchStub: typeof fetch, query = '{ ping }') => {
    vi.stubGlobal('fetch', fetchStub);
    const execute = createRemoteExecutor({ url: URL_, schema });
    return execute(
        { request: new Request('http://storefront/p', { method: 'POST' }), context },
        { query: parse(query) as never }
    );
};

afterEach(() => {
    vi.unstubAllGlobals();
});

beforeEach(() => {
    vi.mocked(getBasketSnapshot).mockReturnValue({ basketId: 'b-1' } as never);
});

describe('request', () => {
    test('sends the token, the site, the locale and the correlation id as headers and the session state in the body', async () => {
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        const result = await run(routerContext(), fetchStub as never);

        expect(result.data).toEqual({ ping: 'pong' });
        const [url, init] = fetchStub.mock.calls[0];
        expect(url).toBe(URL_);
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer tok');
        expect(headers.get('x-site-id')).toBe('RefArch');
        expect(headers.get('accept-language')).toBe('en-US');
        expect(headers.get('correlation-id')).toBe('corr-1');
        expect(JSON.parse(String(init?.body)).extensions).toEqual({ state: { basketId: 'b-1', currency: 'EUR' } });
    });

    test('sends a null basket id when the session tracks no basket', async () => {
        vi.mocked(getBasketSnapshot).mockReturnValue(undefined as never);
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        await run(routerContext(), fetchStub as never);

        expect(JSON.parse(String(fetchStub.mock.calls[0][1]?.body)).extensions.state.basketId).toBeNull();
    });

    test('forwards the context headers of a bearer request', async () => {
        const context = routerContext();
        context.set(scapiAuthenticationContext, {
            type: 'bearer',
            token: 'tok',
            contextHeaders: { sfdc_usid: 'u-1', sfdc_dw_dnt: '1' },
        });
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        await run(context, fetchStub as never);

        const headers = new Headers(fetchStub.mock.calls[0][1]?.headers);
        expect(headers.get('sfdc_usid')).toBe('u-1');
        expect(headers.get('sfdc_dw_dnt')).toBe('1');
    });

    test('sends no context headers for a bearer request that carries none', async () => {
        const context = routerContext();
        context.set(scapiAuthenticationContext, { type: 'bearer', token: 'tok' });
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        await run(context, fetchStub as never);

        const headers = new Headers(fetchStub.mock.calls[0][1]?.headers);
        expect(headers.has('sfdc_usid')).toBe(false);
        expect(headers.get('x-site-id')).toBe('RefArch');
    });

    test('fails on the storefront when the request has no site, instead of sending an empty currency', async () => {
        const context = new RouterContextProvider();
        context.set(authContext, { ref: Promise.resolve({ accessToken: 'tok' }) } as never);
        context.set(scapiAuthenticationContext, { type: 'bearer', token: 'tok' });
        const fetchStub = vi.fn();

        await expect(run(context, fetchStub as never)).rejects.toThrow('Remote GraphQL execution needs the site');
        expect(fetchStub).not.toHaveBeenCalled();
    });

    test('sends the signed USID of a client-context-token guest instead of a bearer token', async () => {
        const context = routerContext();
        context.set(authContext, {
            ref: Promise.resolve({
                authMode: 'client-context-token',
                userType: 'guest',
                usid: 'u-1',
                trackingConsent: '1',
            }),
        } as never);
        context.set(signedUsidContext, 'v1.payload.signature');
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        const result = await run(context, fetchStub as never);

        expect(result.data).toEqual({ ping: 'pong' });
        const headers = new Headers(fetchStub.mock.calls[0][1]?.headers);
        expect(headers.get(EXECUTOR_GUEST_SESSION_HEADER)).toBe('v1.payload.signature');
        expect(headers.has('authorization')).toBe(false);
        expect(headers.get('sfdc_dw_dnt')).toBe('1');
        expect(headers.get('x-site-id')).toBe('RefArch');
    });

    test('sends no tracking consent for a guest who has not chosen one', async () => {
        const context = routerContext();
        context.set(authContext, {
            ref: Promise.resolve({ authMode: 'client-context-token', userType: 'guest', usid: 'u-1' }),
        } as never);
        context.set(signedUsidContext, 'v1.payload.signature');
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { ping: 'pong' } } })
        );

        await run(context, fetchStub as never);

        expect(new Headers(fetchStub.mock.calls[0][1]?.headers).has('sfdc_dw_dnt')).toBe(false);
    });

    test.each([
        ['has no session credentials', { accessToken: null }, undefined],
        [
            'is a client-context-token guest without a signed USID',
            { accessToken: null },
            { authMode: 'client-context-token', userType: 'guest', usid: 'u-1' },
        ],
    ])('says what is missing when the request %s', async (_name, options, session) => {
        const context = routerContext(options);
        if (session) context.set(authContext, { ref: Promise.resolve(session) } as never);
        const fetchStub = vi.fn();

        await expect(run(context, fetchStub as never)).rejects.toThrow(/access token or a signed guest session/i);
        expect(fetchStub).not.toHaveBeenCalled();
    });
});

describe('effects', () => {
    test.each([
        ['a basket', 'basket', { basketId: 'b-2' }, () => updateBasketResource],
        ['a cleared basket', 'basketCleared', undefined, () => destroyBasket],
        ['new tokens', 'auth', { access_token: 'new' }, () => updateAuth],
    ] as const)('applies %s before it returns the result', async (_label, name, payload, spy) => {
        const context = routerContext();
        const fetchStub = vi.fn(() =>
            ndjson({ t: 'effect', n: name, p: payload }, { t: 'result', r: { data: { touch: 'ok' } } })
        );

        const result = await run(context, fetchStub as never, 'mutation { touch }');

        expect(result.data).toEqual({ touch: 'ok' });
        expect(spy()).toHaveBeenCalledTimes(1);
        const [applied, appliedPayload] = vi.mocked(spy() as (...args: unknown[]) => unknown).mock.calls[0];
        expect(applied).toBe(context);
        if (payload) expect(appliedPayload).toEqual(payload);
    });

    test('rejects an effect this project does not handle', async () => {
        const fetchStub = vi.fn(() =>
            ndjson({ t: 'effect', n: 'newer', p: {} }, { t: 'result', r: { data: { touch: 'ok' } } })
        );

        await expect(run(routerContext(), fetchStub as never, 'mutation { touch }')).rejects.toThrow(
            'The executor sent the effect "newer", which this project does not handle'
        );
    });
});

describe('transport', () => {
    test('uses global fetch for HTTPS even when a service resolver is registered', async () => {
        const fetchStub = vi.fn(() => ndjson({ t: 'result', r: { data: { ping: 'pong' } } }));
        const context = routerContext();
        const resolve = vi.fn();
        context.set(remoteConnectionContext, resolve);
        await run(context, fetchStub);
        expect(resolve).not.toHaveBeenCalled();
        expect(fetchStub).toHaveBeenCalledTimes(1);
    });
});

const CONTRACT = 'type Query { _ping: Boolean }';

describe('createConfiguredRemoteExecutor', () => {
    test('needs the executor target', () => {
        expect(() => createConfiguredRemoteExecutor({}, CONTRACT)).toThrow('SFNEXT_GRAPHQL_REMOTE_TARGET is not set.');
    });

    test.each([
        ['without a secret', {}],
        ['with a legacy secret', { SFNEXT_GRAPHQL_EXECUTOR_SECRET: 'legacy' }],
    ] as const)('calls the configured URL with shopper credentials only %s', async (_name, extra) => {
        const url = 'https://private.example.com/store/api/graphql-remote';
        const execute = createConfiguredRemoteExecutor({ SFNEXT_GRAPHQL_REMOTE_TARGET: url, ...extra }, CONTRACT);
        expect(execute).toBeTypeOf('function');
        const context = routerContext();
        const fetchStub = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
            ndjson({ t: 'result', r: { data: { _ping: true } } })
        );
        vi.stubGlobal('fetch', fetchStub);
        await execute(
            { request: new Request('https://storefront.example.com'), context },
            { query: parse('{ _ping }') as never }
        );

        expect(fetchStub).toHaveBeenCalledTimes(1);
        const [destination, init] = fetchStub.mock.calls[0];
        expect(destination).toBe(url);
        expect(init?.redirect).toBe('error');
        expect(JSON.stringify([...new Headers(init?.headers)])).not.toContain('legacy');
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer tok');
    });

    test('isolates private URLs and binding transports across concurrent calls to one executor', async () => {
        const target = 'service://graphql-engine/api/graphql-remote';
        const execute = createConfiguredRemoteExecutor({ SFNEXT_GRAPHQL_REMOTE_TARGET: target }, CONTRACT);
        const reply = (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            expect(request.headers.get('authorization')).toBe('Bearer tok');
            expect(request.method).toBe('POST');
            expect(request.redirect).toBe('error');
            return ndjson({ t: 'result', r: { data: { _ping: true } } });
        };
        const network = vi.fn(reply);
        const binding = vi.fn(reply);
        vi.stubGlobal('fetch', network);
        const privateContext = routerContext();
        privateContext.set(remoteConnectionContext, (service) => {
            expect(service.href).toBe(target);
            service.pathname = `/store${service.pathname}`;
            return Promise.resolve({
                url: new URL(service.pathname, 'https://private.example.com'),
                fetch: globalThis.fetch,
            });
        });
        const boundContext = routerContext();
        boundContext.set(remoteConnectionContext, (service) => ({
            url: new URL(service.pathname, 'https://binding.internal'),
            fetch: binding,
        }));
        const call = (context: RouterContextProvider) =>
            execute(
                { request: new Request('https://storefront.example.com'), context },
                { query: parse('{ _ping }') as never }
            );

        await Promise.all([call(privateContext), call(boundContext)]);
        expect(network.mock.calls[0][0]).toBe('https://private.example.com/store/api/graphql-remote');
        expect(binding.mock.calls[0][0]).toBe('https://binding.internal/api/graphql-remote');

        await expect(call(routerContext())).rejects.toThrow('No GraphQL connection resolver');
        boundContext.set(remoteConnectionContext, () => {
            throw new Error('Unknown service');
        });
        await expect(call(boundContext)).rejects.toThrow('Unknown service');
        expect(network).toHaveBeenCalledTimes(1);
        expect(binding).toHaveBeenCalledTimes(1);
    });

    test.each([
        'ftp://bff/api',
        'service:///api',
        'https://user:pass@bff/api',
        'https://user@bff/api',
        'https://:pass@bff/api',
        'BFF',
    ])('rejects invalid target %s', (target) => {
        expect(() => createConfiguredRemoteExecutor({ SFNEXT_GRAPHQL_REMOTE_TARGET: target }, CONTRACT)).toThrow();
    });

    test('names the contract file when the project has none', () => {
        expect(() => buildContractSchema(undefined)).toThrow('src/graphql/generated/schema.graphql');
    });
});
