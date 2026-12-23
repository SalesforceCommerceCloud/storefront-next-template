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
 * Tests for the storefront engine: `createGraphqlEngine` and `getGraphqlEngine`, their defaults (rules, operation
 * middleware, SCAPI clients and session) and the options that replace them, run through the HTTP adapter and over the
 * instance of the storefront. SCAPI is stubbed; nothing touches the network.
 */
import { RouterContextProvider } from 'react-router';
import { parse } from 'graphql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { loggerContext } from '@/lib/logger.server';
import { createApiClientStats } from '@/lib/api-clients.stats.server';
import type { SchemaExtension } from './schema/types';
import { createGraphqlEngine, getGraphqlEngine } from './engine.server';
import { createGraphqlServer } from './graphql.server';
import type { GraphqlEngineOptions } from './types';
import {
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    DEFAULT_OPERATION_DEADLINE_MS,
    DEFAULT_OPERATION_MIDDLEWARE,
} from './config.server';
import { createExecutor } from './execute/local.server';
import { runWithInjectedExtensions } from './__fixtures__/schema-extensions';
import {
    bearerRouterContext,
    createRouterContext,
    asApiClients,
    ENDPOINT,
    JSON_HEADERS,
    sendingClients,
    type TestGraphql,
} from './__fixtures__/harness';

vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('./__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);
vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('./__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const DEEP = `{ ${'a { '.repeat(20)}x${' }'.repeat(20)} }`;
const EXCLUSIVE_MUTATION =
    'mutation { updateCustomerPassword(input: { currentPassword: "x", password: "y" }) { updated } removeCustomerAddress(addressId: "x") }';

describe('createGraphqlEngine', () => {
    test('returns the engine and the context factory, without an HTTP server', () => {
        const gql = createGraphqlEngine();

        expect(gql).not.toHaveProperty('fetch');
        expect(gql.engine).toBeDefined();
        expect(gql.createContext).toBeInstanceOf(Function);
    });

    test('applies the default rules', () => {
        const { engine } = createGraphqlEngine();

        expect(engine.validate(parse(DEEP)).map((error) => error.message)).toContain(
            'Operation depth 21 exceeds the limit of 20.'
        );
    });

    test('rules: [] removes the default rules', () => {
        const { engine } = createGraphqlEngine({ rules: [] });

        expect(engine.validate(parse(DEEP)).map((error) => error.message)).not.toContain(
            'Operation depth 21 exceeds the limit of 20.'
        );
    });

    test('creates the SCAPI clients through `createClients` for the context of an operation', () => {
        const createClients = vi.fn((_context: unknown, _signal: AbortSignal) => asApiClients({}));
        const { createContext } = createGraphqlEngine({ createClients });
        const routerContext = createRouterContext();

        createContext(routerContext, new Request('http://localhost/api/graphql'), 'in-process');

        expect(createClients).toHaveBeenCalledWith(routerContext, expect.any(AbortSignal));
    });
});

describe('getGraphqlEngine', () => {
    test('returns the same instance on every call', () => {
        expect(getGraphqlEngine()).toBe(getGraphqlEngine());
    });

    test('applies the storefront mutation rules', () => {
        const errors = getGraphqlEngine().engine.validate(parse(EXCLUSIVE_MUTATION));

        expect(errors.map((error) => error.message)).toContain(
            'updateCustomerPassword must be the only root field in its operation'
        );
    });
});

describe('default SCAPI clients', () => {
    const createApiClients = vi.fn((..._args: unknown[]) => {
        const { stats, count } = createApiClientStats();
        return { stats, send: count(() => Promise.resolve(new Response('{}'))) };
    });
    const createRouterSessionSpy = vi.fn();
    const createBearerSessionSpy = vi.fn();
    let createServer: (options?: GraphqlEngineOptions) => ReturnType<typeof createGraphqlServer>;
    let freshRouterContext: typeof createRouterContext;
    let freshBearerRouterContext: typeof bearerRouterContext;

    beforeAll(async () => {
        vi.resetModules();
        vi.doMock('@/lib/api-clients.server', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/api-clients.server')>()),
            createApiClients,
        }));
        vi.doMock('./context/session.server', async (importOriginal) => {
            const original = await importOriginal<typeof import('./context/session.server')>();
            return {
                ...original,
                createRouterSession: createRouterSessionSpy.mockImplementation(original.createRouterSession),
                createBearerSession: createBearerSessionSpy.mockImplementation(original.createBearerSession),
            };
        });
        const { createGraphqlEngine: freshEngine } = await import('./engine.server');
        const { createGraphqlServer: freshServer } = await import('./graphql.server');
        createServer = (options) => freshServer(freshEngine(options), { endpoint: '/api/graphql' });
        ({ createRouterContext: freshRouterContext, bearerRouterContext: freshBearerRouterContext } = await import(
            './__fixtures__/harness'
        ));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    afterAll(() => {
        vi.doUnmock('@/lib/api-clients.server');
        vi.doUnmock('./context/session.server');
        vi.resetModules();
    });

    const ping = (options: GraphqlEngineOptions = {}, routerContext = freshRouterContext()) => {
        createApiClients.mockClear();
        return createServer(options).fetch(
            'http://localhost/api/graphql',
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ query: '{ __typename }' }) },
            { routerContext }
        );
    };

    const optionsOf = (call: unknown[]) => call[1] as { signal: AbortSignal };
    /** The clients that the server created for the `index`th request. */
    const clientsOf = (index: number) => createApiClients.mock.results[index].value;

    test('binds the clients to the request signal, and gives callers no way to choose their credentials', async () => {
        await ping();

        expect(optionsOf(createApiClients.mock.calls[0])).toEqual({ signal: expect.any(AbortSignal) });
    });

    test('hands the clients no fetch client, so the runtime fetch stays what sends their calls', async () => {
        await ping();

        expect(optionsOf(createApiClients.mock.calls[0])).not.toHaveProperty('fetch');
    });

    test('keeps the call count and limit of one request apart from another on the same server', async () => {
        const server = createServer();
        createApiClients.mockClear();
        const first = server.createContext(freshRouterContext(), new Request('http://localhost/api/graphql'), 'http');
        const second = server.createContext(freshRouterContext(), new Request('http://localhost/api/graphql'), 'http');

        first.upstream.limit(1);
        await clientsOf(0).send('https://scapi.example/a');
        await expect(clientsOf(0).send('https://scapi.example/b')).rejects.toThrow();
        await clientsOf(1).send('https://scapi.example/a');
        await clientsOf(1).send('https://scapi.example/b');

        expect([first.upstream.calls(), second.upstream.calls()]).toEqual([1, 2]);
    });

    test.each([
        ['a session request', createRouterSessionSpy, () => freshRouterContext()],
        ['a bearer request', createBearerSessionSpy, () => freshBearerRouterContext()],
    ])('creates the default session of %s from the router context and the request signal', async (_name, spy, routerContext) => {
        createApiClients.mockClear();
        spy.mockClear();

        await ping({}, routerContext());

        expect(spy.mock.calls[0]).toEqual([expect.any(RouterContextProvider), expect.any(AbortSignal)]);
    });

    test('builds a forwarded session from the executor request over the defaults, which reports its effects through the emitter', async () => {
        const { forwardedSessionContext } = await import('./context/session.server');
        const emit = vi.fn();
        const routerContext = freshBearerRouterContext();
        routerContext.set(forwardedSessionContext, { state: { basketId: 'abc123', currency: 'USD' }, emit });
        createRouterSessionSpy.mockClear();

        const { session } = createServer().createContext(
            routerContext,
            new Request('http://localhost/api/graphql'),
            'executor'
        );

        expect(session.basketId()).toBe('abc123');
        await session.apply('basketCleared');
        expect(session.basketId()).toBeNull();
        expect(emit).toHaveBeenCalledWith('basketCleared');
        expect(createRouterSessionSpy).not.toHaveBeenCalled();
    });

    test('exposes the count and the limit of the request clients as context.upstream', async () => {
        createApiClients.mockClear();
        const context = createServer().createContext(
            freshRouterContext(),
            new Request('http://localhost/api/graphql'),
            'http'
        );
        const { send } = clientsOf(0);

        expect(context.upstream.calls()).toBe(0);
        await send('https://scapi.example/a');
        expect(context.upstream.calls()).toBe(1);
        context.upstream.limit(1);
        await expect(send('https://scapi.example/b')).rejects.toMatchObject({
            extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' },
        });
        expect(context.upstream.calls()).toBe(1);
    });

    test('hands a custom createClients the router context and the signal, without creating the default clients', async () => {
        const createClients = vi.fn(() => ({ stats: createApiClientStats().stats }) as never);

        await ping({ createClients });

        expect(createApiClients).not.toHaveBeenCalled();
        expect(createClients).toHaveBeenCalledWith(expect.anything(), expect.any(AbortSignal));
    });
});

describe('defaults of createGraphqlEngine over HTTP', () => {
    const serve = (options: GraphqlEngineOptions) =>
        createGraphqlServer(createGraphqlEngine(options), { endpoint: '/api/graphql' });
    const manyCalls: SchemaExtension = {
        name: 'many-calls',
        typeDefs: 'extend type Query { manyCalls(n: Int!): Int }',
        resolvers: {
            Query: {
                manyCalls: async (_source: unknown, { n }: { n: number }, { scapi }: { scapi: unknown }) => {
                    const send = (scapi as { send: (url: string) => Promise<Response> }).send;
                    for (let i = 0; i < n; i += 1) await send(`https://scapi.example/${i}`);
                    return n;
                },
            },
        },
    };
    const withManyCalls = (options: GraphqlEngineOptions) =>
        runWithInjectedExtensions([manyCalls], () => serve(options));
    const createClients = () => sendingClients();
    const aliases = (count: number) => `{ ${Array.from({ length: count }, (_, i) => `a${i}: __typename`).join(' ')} }`;
    const withLogger = () => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);
        return { logger, routerContext };
    };
    const send = async (gql: TestGraphql, source: string, routerContext = createRouterContext()) => {
        const response = await gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: { ...JSON_HEADERS }, body: JSON.stringify({ query: source }) },
            { routerContext }
        );
        return (await response.json()) as { data?: unknown; errors?: { extensions?: { code?: string } }[] };
    };

    beforeEach(() => {
        vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test('limits the query size with the default rules', async () => {
        const gql = serve({ createClients });

        expect((await send(gql, aliases(100))).errors).toBeUndefined();
        expect((await send(gql, aliases(101))).errors?.length).toBeGreaterThan(0);
    });

    test('limits the upstream calls of a request to 25 and logs one line per operation', async () => {
        const gql = withManyCalls({ createClients });
        const { logger, routerContext } = withLogger();

        expect((await send(gql, '{ manyCalls(n: 25) }', routerContext)).data).toEqual({ manyCalls: 25 });
        expect((await send(gql, '{ manyCalls(n: 26) }', routerContext)).errors?.[0]?.extensions?.code).toBe(
            'TOO_MANY_UPSTREAM_CALLS'
        );
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(
            expect.stringMatching(/^\[GraphQL\] query \(anonymous\)$/),
            expect.objectContaining({ errors: 0, upstreamCalls: 25 })
        );
        // The operation the limit refused is a fault, so its line is a warning.
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringMatching(/^\[GraphQL\] query \(anonymous\)$/),
            expect.objectContaining({ errors: 1, errorCodes: ['TOO_MANY_UPSTREAM_CALLS'], upstreamCalls: 25 })
        );
    });

    describe('default deadline', () => {
        /** Resolvers that wait until the operation's signal aborts. */
        const waitForAbort = (_source: unknown, _args: unknown, { signal }: { signal: AbortSignal }) =>
            new Promise<never>((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        const hanging: SchemaExtension = {
            name: 'hanging',
            typeDefs: 'extend type Query { hang: String } extend type Mutation { hangMutation: Boolean }',
            resolvers: { Query: { hang: waitForAbort }, Mutation: { hangMutation: waitForAbort } },
        };
        const engine = () => runWithInjectedExtensions([hanging], () => createGraphqlEngine({ createClients }));

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        /** Advances the clock to `ms`: whether `pending` settled before it, and its first error code once it did. */
        async function settleAfter(pending: Promise<{ errors?: { extensions?: { code?: string } }[] }>, ms: number) {
            let settled = false;
            const done = pending.finally(() => {
                settled = true;
            });
            await vi.advanceTimersByTimeAsync(ms - 1);
            const early = settled;
            await vi.advanceTimersByTimeAsync(1);
            return { early, code: (await done).errors?.[0]?.extensions?.code };
        }

        test.each([
            ['query', '{ hang }'],
            ['mutation', 'mutation { hangMutation }'],
        ])('ends a %s over HTTP with DEADLINE_EXCEEDED after the deadline', async (_type, source) => {
            const gql = createGraphqlServer(engine(), { endpoint: '/api/graphql' });
            // Same-origin, so the mutation passes the origin guard.
            const pending = Promise.resolve(
                gql.fetch(
                    ENDPOINT,
                    {
                        method: 'POST',
                        headers: { ...JSON_HEADERS, origin: new URL(ENDPOINT).origin },
                        body: JSON.stringify({ query: source }),
                    },
                    { routerContext: createRouterContext() }
                )
            ).then((response) => response.json() as Promise<{ errors?: { extensions?: { code?: string } }[] }>);

            expect(await settleAfter(pending, DEFAULT_OPERATION_DEADLINE_MS)).toEqual({
                early: false,
                code: 'DEADLINE_EXCEEDED',
            });
        });

        test('ends an in-process query with DEADLINE_EXCEEDED after the deadline', async () => {
            const pending = createExecutor(engine())(
                { request: new Request('http://localhost/page'), context: createRouterContext() },
                { query: parse('{ hang }') as never }
            ).then(
                () => ({}),
                (error: { extensions?: { code?: string } }) => ({ errors: [error] })
            );

            expect(await settleAfter(pending, DEFAULT_OPERATION_DEADLINE_MS)).toEqual({
                early: false,
                code: 'DEADLINE_EXCEEDED',
            });
        });

        test.each([
            [undefined, 16_000],
            ['9000', 9000],
            ['0', 16_000],
            ['not-a-number', 16_000],
        ])('with MRT_REQUEST_TIMEOUT=%s, the deadline is %i ms', async (value, expected) => {
            if (value !== undefined) vi.stubEnv('MRT_REQUEST_TIMEOUT', value);
            vi.resetModules();
            try {
                const config = await import('./config.server');
                expect(config.DEFAULT_OPERATION_DEADLINE_MS).toBe(expected);
            } finally {
                vi.unstubAllEnvs();
            }
        });
    });

    test('rules: [] removes the default rules, and spreading the default keeps them', async () => {
        const without = serve({ createClients, rules: [] });
        const extended = serve({ createClients, rules: [...DEFAULT_GRAPHQL_RULES] });

        expect((await send(without, aliases(101))).errors).toBeUndefined();
        expect((await send(extended, aliases(101))).errors?.length).toBeGreaterThan(0);
    });

    test('keeps the default operation middleware when only field middleware is given', async () => {
        const field = vi.fn((_event: unknown, next: () => unknown) => next());
        const gql = withManyCalls({ createClients, middleware: { field: [field] } });
        const { logger, routerContext } = withLogger();

        expect((await send(gql, '{ manyCalls(n: 26) }', routerContext)).errors?.[0]?.extensions?.code).toBe(
            'TOO_MANY_UPSTREAM_CALLS'
        );
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(field).toHaveBeenCalled();
    });

    test('keeps the default operation middleware for an empty middleware option', async () => {
        const gql = withManyCalls({ createClients, middleware: {} });

        expect((await send(gql, '{ manyCalls(n: 26) }')).errors?.[0]?.extensions?.code).toBe('TOO_MANY_UPSTREAM_CALLS');
    });

    test('middleware.operation: [] removes the default operation middleware, and spreading the default keeps it', async () => {
        const without = withManyCalls({ createClients, middleware: { operation: [] } });
        const extended = withManyCalls({
            createClients,
            middleware: { operation: [...DEFAULT_OPERATION_MIDDLEWARE] },
        });
        const plain = withLogger();
        const kept = withLogger();

        expect((await send(without, '{ manyCalls(n: 26) }', plain.routerContext)).data).toEqual({ manyCalls: 26 });
        expect(plain.logger.info).not.toHaveBeenCalled();
        expect((await send(extended, '{ manyCalls(n: 26) }', kept.routerContext)).errors?.[0]?.extensions?.code).toBe(
            'TOO_MANY_UPSTREAM_CALLS'
        );
        expect(plain.logger.warn).not.toHaveBeenCalled();
        expect(kept.logger.warn).toHaveBeenCalledTimes(1);
    });
});

describe('storefront instance', () => {
    let getGraphqlServer: () => ReturnType<typeof createGraphqlServer>;
    let freshRouterContext: typeof createRouterContext;

    beforeAll(async () => {
        vi.resetModules();
        vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
        vi.doMock('@/lib/api-clients.server', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/api-clients.server')>()),
            // Each product lookup is one upstream call through the clients' statistics, as with the real clients.
            createApiClients: vi.fn(() => {
                const { stats, count } = createApiClientStats();
                const upstreamCall = count(() => Promise.resolve(new Response()));
                return {
                    stats,
                    shopperProducts: {
                        getProduct: vi.fn(async (options: { params: { path: { id: string } } }) => {
                            await upstreamCall('https://scapi.example/product');
                            return { data: { id: options.params.path.id } };
                        }),
                    },
                };
            }),
        }));
        const { getGraphqlEngine: freshEngine } = await import('./engine.server');
        const { createGraphqlServer: freshServer } = await import('./graphql.server');
        let storefront: ReturnType<typeof createGraphqlServer> | undefined;
        getGraphqlServer = () => (storefront ??= freshServer(freshEngine(), { endpoint: '/api/graphql' }));
        ({ createRouterContext: freshRouterContext } = await import('./__fixtures__/harness'));
    });

    afterAll(() => {
        vi.unstubAllGlobals();
        vi.doUnmock('@/lib/api-clients.server');
        vi.resetModules();
    });

    const send = (body: string) =>
        getGraphqlServer().fetch(
            'http://localhost/api/graphql',
            { method: 'POST', headers: { ...JSON_HEADERS }, body },
            { routerContext: freshRouterContext() }
        );

    describe('storefront engine defaults', () => {
        const errorsOf = async (source: string) =>
            JSON.stringify(await (await send(JSON.stringify({ query: source }))).json());

        test('rejects a query deeper than 20', async () => {
            expect(await errorsOf(`{ ${'a { '.repeat(21)}x${' }'.repeat(21)} }`)).toMatch(/depth/i);
        });

        test('accepts a query of depth 20', async () => {
            expect(await errorsOf(`{ ${'a { '.repeat(19)}x${' }'.repeat(19)} }`)).not.toMatch(/exceeds the limit/i);
        });

        test('rejects more than 100 aliases', async () => {
            const aliases = Array.from({ length: 101 }, (_, i) => `a${i}: __typename`).join(' ');

            expect(await errorsOf(`{ ${aliases} }`)).toMatch(/aliases/i);
        });

        test('rejects more than 1000 selected fields', async () => {
            expect(await errorsOf(`{ ${'a '.repeat(1001)} }`)).toMatch(/1001 fields/i);
        });

        test('allows 25 SCAPI calls per request and rejects the 26th', async () => {
            const lookups = Array.from(
                { length: 26 },
                (_, i) => `p${i}: product(id: "x", inventoryIds: ["i${i}"]) { id }`
            );

            const { data, errors } = (await (
                await send(JSON.stringify({ query: `{ ${lookups.join(' ')} }` }))
            ).json()) as {
                data: Record<string, unknown>;
                errors: { path: string[]; extensions: { code: string } }[];
            };

            expect(errors).toHaveLength(1);
            expect(errors[0]).toMatchObject({ path: ['p25'], extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
            expect(data.p24).toEqual({ id: 'x' });
        });

        test('answers a body over the default size limit with 413', async () => {
            expect((await send(JSON.stringify({ query: '{ __typename }' }))).status).toBe(200);

            const response = await send(
                JSON.stringify({ query: `{ __typename } # ${'x'.repeat(DEFAULT_MAX_REQUEST_BODY_BYTES)}` })
            );

            expect(response.status).toBe(413);
        });
    });

    describe('storefront engine mutation rules', () => {
        const run = async (source: string) => {
            const response = await send(JSON.stringify({ query: source }));
            return (await response.json()) as { errors?: { message: string; extensions?: { code?: string } }[] };
        };
        const REGISTER =
            'registerCustomer(input: { email: "a@b.co", password: "x", firstName: "A", lastName: "B" }) { customer { customerId } }';
        const PASSWORD = 'updateCustomerPassword(input: { currentPassword: "x", password: "y" }) { updated }';

        test.each([
            ['registerCustomer', `mutation { ${REGISTER} removeCustomerAddress(addressId: "x") }`],
            ['updateCustomerPassword', `mutation { ${PASSWORD} removeCustomerAddress(addressId: "x") }`],
            [
                'registerCustomer',
                `mutation { ...F removeCustomerAddress(addressId: "x") } fragment F on Mutation { ${REGISTER} }`,
            ],
        ])('rejects %s next to another root field', async (name, source) => {
            const { errors } = await run(source);

            expect(errors?.[0]?.message).toBe(`${name} must be the only root field in its operation`);
            expect(errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        });

        test('rejects @defer in a mutation', async () => {
            const { errors } = await run(
                'mutation { createCustomerAddress(addressId: "a", input: { firstName: "A", lastName: "B", countryCode: "US" }) { ... @defer { addressId } } }'
            );

            expect(errors?.[0]?.message).toBe('@defer is not allowed in a mutation');
        });

        test('leaves @defer in a query alone', async () => {
            const response = await send(JSON.stringify({ query: '{ __typename ... @defer { __typename } }' }));

            expect(await response.text()).not.toContain('not allowed in a mutation');
        });
    });

    describe('storefront engine operation logging', () => {
        const logOf = async (nodeEnv: string) => {
            vi.resetModules();
            vi.stubEnv('NODE_ENV', nodeEnv);
            const { getGraphqlEngine: freshEngine } = await import('./engine.server');
            const { createGraphqlServer: freshServer } = await import('./graphql.server');
            const { loggerContext: freshLoggerContext } = await import('@/lib/logger.server');
            const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
            const { createRouterContext: loggingRouterContext } = await import('./__fixtures__/harness');
            const routerContext = loggingRouterContext();
            routerContext.set(freshLoggerContext, logger);
            const response = await freshServer(freshEngine(), { endpoint: '/api/graphql' }).fetch(
                'http://localhost/api/graphql',
                {
                    method: 'POST',
                    headers: { ...JSON_HEADERS },
                    body: JSON.stringify({ query: 'query Ping { __typename }' }),
                },
                { routerContext }
            );
            await response.text();
            vi.unstubAllEnvs();
            return logger;
        };

        test.each(['development', 'production'])('logs each operation when NODE_ENV is %s', async (nodeEnv) => {
            const logger = await logOf(nodeEnv);

            expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[GraphQL\] query Ping$/), {
                type: 'query',
                name: 'Ping',
                errors: 0,
                upstreamCalls: 0,
                transport: 'http',
                duration: {
                    parse: expect.any(Number),
                    validate: expect.any(Number),
                    context: expect.any(Number),
                    execute: expect.any(Number),
                    total: expect.any(Number),
                },
            });
        });
    });
});
