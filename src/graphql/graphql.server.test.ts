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
 * Tests for `createGraphqlServer`: the HTTP transport, incremental delivery, error masking,
 * operation abort, optional persisted operations and rules, operation and field middleware, the origin lists and
 * header allowlists, the upstream call limit, the generated `in-process`
 * and `http` trees against what each transport delivers for a `@defer` / `@stream` operation, and every committed
 * operation against the validation of the running engine (the build validates with the specified rules only; the
 * engine adds the limits and mutation rules). The plugins, the context and `execute` have test files of their own.
 * SCAPI is stubbed; nothing touches the network.
 */
import { createHash } from 'node:crypto';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { resolve as resolvePath } from 'node:path';
import { convertFactory } from '@graphql-codegen/visitor-plugin-common';
import { usePersistedOperations } from '@graphql-yoga/plugin-persisted-operations';
import { RouterContextProvider } from 'react-router';
import { GraphQLError, Kind, parse, print, type DocumentNode } from 'graphql';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { generateGraphqlOperations } from '@salesforce/storefront-next-dev/graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { createExecutor } from './execute/local.server';
import { createOperationDeadline, createUpstreamCallLimit } from './middleware/limits.server';
import { createLimitsRule } from './rules/limits.server';
import type { GraphqlOperationMiddleware } from './middleware/types';
import { getGraphqlEngine } from './engine.server';
import { createSharedYogaOptions } from './graphql.server';
import {
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_ALLOWED_CONTENT_TYPES,
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    DEFAULT_MUTATION_ALLOWED_ORIGINS,
} from './config.server';
import {
    DeferStreamFetch,
    type DeferStreamQuery as HttpDeferStreamQuery,
    type MergedDeferQuery as HttpMergedDeferQuery,
} from './__fixtures__/operations/generated/http/index';
import { DeferStreamDocument, type DeferStreamQuery } from './__fixtures__/operations/generated/in-process/DeferStream';
import fixtureManifest from './__fixtures__/operations/persisted-operations.json';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import storefrontManifest from './generated/persisted-operations.json';
import { fakeSession } from './__fixtures__/session';
import {
    bearerRouterContext,
    codeOf,
    createRouterContext,
    asApiClients,
    createTestGraphql,
    ENDPOINT,
    JSON_HEADERS,
    post,
    query,
    sendingClients,
    sseParts,
    type TestGraphql,
} from './__fixtures__/harness';

vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('./__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);
vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('./__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

/** Documents the schema rejects; validation runs before any resolver, planner or SCAPI client is reached. */
const INVALID_DOCUMENTS = [
    ['an unknown fragment spread', '{ alphaItem { ...Nope } }', /Unknown fragment "Nope"/],
    [
        'a fragment cycle',
        '{ alphaItem { ...A } } fragment A on AlphaItem { ...B } fragment B on AlphaItem { ...A }',
        /Cannot spread fragment "A" within itself/,
    ],
    ['an unknown type condition', '{ alphaItem { ... on Missing { id } } }', /Unknown type "Missing"/],
    [
        'a non-composite type condition',
        '{ alphaItem { ... on String { id } } }',
        /cannot condition on non composite type "String"/,
    ],
    [
        'a selection set on a scalar leaf',
        '{ alphaMarker { id } }',
        /must not have a selection since type "String" has no subfields/,
    ],
    ['a composite field without a selection set', '{ alphaItem }', /must have a selection of subfields/],
] as const;

describe('HTTP transport', () => {
    test('serves the base schema', async () => {
        const { gql } = createTestGraphql();

        expect(await query(gql, '{ __typename }')).toEqual({ data: { __typename: 'Query' } });
    });

    test('serves a query over GET', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            `${ENDPOINT}?query=${encodeURIComponent('{ __typename }')}`,
            { method: 'GET' },
            { routerContext: createRouterContext() }
        );

        expect(await response.json()).toEqual({ data: { __typename: 'Query' } });
    });

    test('creates the SCAPI clients from the router context and a request signal', async () => {
        const { gql, createClients } = createTestGraphql();
        const routerContext = createRouterContext();

        const response = await gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ query: '{ alphaMarker }' }) },
            { routerContext }
        );

        expect(await response.json()).toEqual({ data: { alphaMarker: 'stub' } });
        expect(createClients).toHaveBeenCalledWith(routerContext, expect.any(AbortSignal));
    });

    test('gives resolvers the session and loaders next to the SCAPI clients', async () => {
        const session = fakeSession({ basketId: 'b1' });
        const createSession = vi.fn(() => session);
        const { gql } = createTestGraphql({ createSession });

        const response = await post(gql, '{ __typename }');

        expect(await response.json()).toEqual({ data: { __typename: 'Query' } });
        expect(createSession).toHaveBeenCalledWith(expect.any(RouterContextProvider), expect.any(AbortSignal));
        const context = gql.createContext(createRouterContext(), new Request(ENDPOINT), 'http');
        expect(context.loaders.product).toEqual(expect.objectContaining({ load: expect.any(Function) }));
        expect(context.session.basketId()).toBe('b1');
    });

    test('tells middleware and resolvers that an HTTP request runs over http', async () => {
        const transports: string[] = [];
        const { gql } = createTestGraphql({
            middleware: {
                operation: [
                    (event, next) => {
                        transports.push(event.context.transport);
                        return next();
                    },
                ],
            },
        });

        await post(gql, '{ __typename }');

        expect(transports).toEqual(['http']);
    });

    test('answers a request whose site context has no currency with a masked 500', async () => {
        const { gql } = createTestGraphql();
        const routerContext = createRouterContext();
        routerContext.set(siteContext, { site: { id: 'EU' }, locale: { id: 'de-DE' }, currency: '' } as never);

        const response = await gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ query: '{ __typename }' }) },
            { routerContext }
        );
        const text = await response.text();

        expect(response.status).toBe(500);
        expect(text).not.toContain('defaultCurrency');
    });

    test('delivers a @defer fragment as a later incremental payload', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ alphaItem { id ... @defer { tag } } }', { accept: 'text/event-stream' });
        const [initial, ...rest] = sseParts(await response.text());

        expect(initial?.data.alphaItem).toEqual({ id: 'a1' });
        expect(JSON.stringify(rest)).toContain('"tag":"alpha:a1"');
    });

    test('delivers @stream list items after the initial count', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ alphaItems @stream(initialCount: 1) { id } }', {
            accept: 'text/event-stream',
        });
        const [initial, ...rest] = sseParts(await response.text());

        expect(initial?.data.alphaItems).toEqual([{ id: 'a1' }]);
        expect(JSON.stringify(rest)).toContain('a2');
        expect(JSON.stringify(rest)).toContain('a3');
    });

    test('masks an internal resolver error', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ alphaItem { boom } }');
        const text = await response.text();

        expect(text).not.toContain('secret-boom');
        expect(JSON.parse(text).errors[0].message).toBe('Unexpected error.');
    });

    test('reports a root field no extension resolves as NOT_IMPLEMENTED, not as an unexpected error', async () => {
        const { gql } = createTestGraphql({
            extensions: [{ name: 'sdl-only', typeDefs: 'extend type Query { pendingFeature: String }' }],
        });

        const response = await post(gql, '{ pendingFeature }');
        const result = (await response.json()) as {
            data?: unknown;
            errors?: { message: string; extensions?: unknown }[];
        };

        expect(response.status).toBe(200);
        expect(result.data).toEqual({ pendingFeature: null });
        expect(result.errors?.map(({ message, extensions }) => ({ message, extensions }))).toEqual([
            { message: 'Query.pendingFeature is not implemented yet', extensions: { code: 'NOT_IMPLEMENTED' } },
        ]);
    });

    test('reports NOT_IMPLEMENTED unmasked in a deferred payload', async () => {
        const { gql } = createTestGraphql({
            extensions: [{ name: 'sdl-only', typeDefs: 'extend type Query { pendingFeature: String }' }],
        });

        const response = await post(gql, '{ __typename ... @defer { pendingFeature } }', {
            accept: 'text/event-stream',
        });
        const [initial, ...rest] = sseParts(await response.text());

        expect(initial?.data).toEqual({ __typename: 'Query' });
        expect(initial?.errors).toBeUndefined();
        expect(JSON.stringify(rest)).toContain('Query.pendingFeature is not implemented yet');
        expect(JSON.stringify(rest)).toContain('NOT_IMPLEMENTED');
        expect(JSON.stringify(rest)).not.toContain('Unexpected error.');
    });

    test('masks an internal error raised in a deferred payload', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ alphaItem { id ... @defer { boom } } }', {
            accept: 'text/event-stream',
        });
        const text = await response.text();

        expect(text).toContain('Unexpected error.');
        expect(text).not.toContain('secret-boom');
    });

    test('masks an internal error raised in a streamed payload', async () => {
        const { gql } = createTestGraphql({
            extensions: [
                {
                    name: 'streamer',
                    typeDefs: 'extend type Query { failing: [String!]! }',
                    resolvers: {
                        Query: {
                            async *failing() {
                                await Promise.resolve();
                                yield 'ok';
                                throw new Error('secret-stream');
                            },
                        },
                    },
                },
            ],
        });

        const response = await post(gql, '{ failing @stream(initialCount: 0) }', { accept: 'text/event-stream' });
        const text = await response.text();

        expect(text).not.toContain('secret-stream');
        expect(text).toContain('Unexpected error.');
    });

    test('serves only its endpoint', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            'http://localhost/resource/other',
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ query: '{ __typename }' }) },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBe(404);
    });

    test.each([
        'test',
        'development',
        'production',
    ])('does not serve GraphiQL to a browser GET when NODE_ENV is %s', async (nodeEnv) => {
        vi.stubEnv('NODE_ENV', nodeEnv);
        try {
            const { gql } = createTestGraphql();

            const page = await gql.fetch(
                ENDPOINT,
                { headers: { accept: 'text/html' } },
                { routerContext: createRouterContext() }
            );

            expect(page.headers.get('content-type') ?? '').not.toContain('text/html');
            expect(await page.text()).not.toContain('GraphiQL');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    test.each(['test', 'development'])('rejects schema introspection when NODE_ENV is %s', async (nodeEnv) => {
        vi.stubEnv('NODE_ENV', nodeEnv);
        try {
            const { gql } = createTestGraphql();

            const schema = await query(gql, '{ __schema { queryType { name } } }');
            const type = await query(gql, '{ __type(name: "Query") { name } }');

            expect(schema.errors?.[0]?.message).toContain('introspection');
            expect(type.errors?.[0]?.message).toContain('introspection');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    test('does not batch', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify([{ query: '{ __typename }' }]) },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
    });
});

describe('invalid documents', () => {
    test.each(INVALID_DOCUMENTS)('reject %s before any SCAPI client is created', async (_name, source, message) => {
        const { gql, createClients } = createTestGraphql();

        const result = await query(gql, source);

        expect(result.data).toBeUndefined();
        expect(result.errors?.[0]?.message).toMatch(message);
        expect(createClients).not.toHaveBeenCalled();
    });
});

describe('optional persisted operations', () => {
    const persistedOperations = { 'hash-1': '{ __typename }' };
    const byId = (id: string) => ({ extensions: { persistedQuery: { version: 1, sha256Hash: id } } });
    const sendById = (gql: ReturnType<typeof createTestGraphql>['gql'], id: string, headers: HeadersInit = {}) =>
        gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(byId(id)) },
            { routerContext: createRouterContext() }
        );

    test('is off by default: arbitrary documents run', async () => {
        expect((await query(createTestGraphql().gql, '{ __typename }')).data).toEqual({ __typename: 'Query' });
    });

    test('runs a known id when configured', async () => {
        const { gql } = createTestGraphql({ persistedOperations });

        expect((await (await sendById(gql, 'hash-1')).json()).data).toEqual({ __typename: 'Query' });
    });

    test('rejects an unknown id when configured', async () => {
        const { gql } = createTestGraphql({ persistedOperations });

        const body = await (await sendById(gql, 'unknown')).json();

        expect(body.data).toBeUndefined();
        expect(body.errors).toHaveLength(1);
    });

    test('answers a rejected id to an allowed origin with its CORS headers, so the browser can read the error', async () => {
        const origins = DEFAULT_CORS_ALLOWED_ORIGINS as string[];
        const configured = [...origins];
        origins.push('https://shop.example.com');
        try {
            const { gql } = createTestGraphql({ persistedOperations });

            const response = await sendById(gql, 'unknown', { origin: 'https://shop.example.com' });

            expect((await response.json()).errors).toHaveLength(1);
            expect(response.headers.get('access-control-allow-origin')).toBe('https://shop.example.com');
            expect(response.headers.get('vary')).toContain('Origin');
        } finally {
            origins.splice(0, origins.length, ...configured);
        }
    });

    test('does not treat inherited object keys as ids', async () => {
        const { gql } = createTestGraphql({ persistedOperations });

        const body = await (await sendById(gql, 'constructor')).json();

        expect(body.data).toBeUndefined();
    });

    test('rejects an id that is registered without a document', async () => {
        const { gql } = createTestGraphql({ persistedOperations: { empty: undefined as unknown as string } });

        const body = await (await sendById(gql, 'empty')).json();

        expect(body.data).toBeUndefined();
        expect(body.errors).toHaveLength(1);
    });

    test('rejects an arbitrary document when configured', async () => {
        const { gql } = createTestGraphql({ persistedOperations });

        const body = await query(gql, '{ __typename }');

        expect(body.data).toBeUndefined();
        expect(body.errors).toHaveLength(1);
    });

    test('still guards a persisted mutation sent by id', async () => {
        const { gql } = createTestGraphql({ persistedOperations: { 'touch-1': 'mutation { betaTouch }' } });

        const foreign = await sendById(gql, 'touch-1', { origin: 'https://evil.example' });
        const same = await sendById(gql, 'touch-1', { origin: 'http://localhost' });

        expect(foreign.status).toBe(403);
        expect(await codeOf(foreign)).toBe('MUTATION_ORIGIN_FORBIDDEN');
        expect((await same.json()).data).toEqual({ betaTouch: true });
    });

    test('cannot be combined with a customer persisted-operations plugin: the built-in plugin rejects the other format', async () => {
        const { gql } = createTestGraphql({
            persistedOperations,
            plugins: [
                usePersistedOperations({
                    getPersistedOperation: (id) => (id === 'hash-1' ? '{ __typename }' : null),
                    extractPersistedOperationId: (params) => {
                        const { documentId } = params as { documentId?: unknown };
                        return typeof documentId === 'string' ? documentId : null;
                    },
                    allowArbitraryOperations: false,
                }),
            ],
        });

        const response = await gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ documentId: 'hash-1' }) },
            { routerContext: createRouterContext() }
        );

        expect(((await response.json()) as { data?: unknown }).data).toBeUndefined();
    });
});

describe('optional rules', () => {
    const deep = '{ alphaItem { id } }';
    const aliased = '{ a: __typename b: __typename c: __typename }';

    test('are off by default', async () => {
        const { gql } = createTestGraphql();

        expect((await query(gql, deep)).errors).toBeUndefined();
        expect((await query(gql, aliased)).errors).toBeUndefined();
    });

    test('reject a document deeper than maxDepth, including through fragments', async () => {
        const { gql } = createTestGraphql({
            rules: [createLimitsRule({ operation: { maxDepth: 1, maxAliasCount: 10 } })],
        });

        expect((await query(gql, deep)).errors?.[0]?.message).toMatch(/depth 2/i);
        expect(
            (await query(gql, 'query { ...F } fragment F on Query { alphaItem { id } }')).errors?.[0]?.message
        ).toMatch(/depth 2/i);
        expect((await query(gql, '{ __typename }')).errors).toBeUndefined();
    });

    test('reject a document with more aliases than maxAliasCount', async () => {
        const { gql } = createTestGraphql({
            rules: [createLimitsRule({ operation: { maxDepth: 10, maxAliasCount: 2 } })],
        });

        expect((await query(gql, aliased)).errors?.[0]?.message).toMatch(/3 aliases/i);
    });

    test('choose a limit per operation, and a cached validation result keeps its limit', async () => {
        const { gql } = createTestGraphql({
            rules: [
                createLimitsRule({
                    operation: { maxDepth: (operation) => (operation.name?.value === 'Navigation' ? 2 : 1) },
                }),
            ],
        });
        const named = (name: string) => `query ${name} { alphaItem { id } }`;

        expect((await query(gql, named('Navigation'))).errors).toBeUndefined();
        expect((await query(gql, named('Menu'))).errors?.[0]?.message).toMatch(/depth 2 exceeds the limit of 1/i);
        expect((await query(gql, named('Menu'))).errors?.[0]?.message).toMatch(/depth 2 exceeds the limit of 1/i);
        expect((await query(gql, named('Navigation'))).errors).toBeUndefined();
    });

    test('mask the error of a limit function that returns an invalid number', async () => {
        const { gql } = createTestGraphql({ rules: [createLimitsRule({ operation: { maxDepth: () => -1 } })] });

        const response = await post(gql, deep);
        const body = (await response.json()) as Awaited<ReturnType<typeof query>>;

        expect(response.status).toBe(500);
        expect(body.data).toBeUndefined();
        expect(body.errors?.[0]).toMatchObject({
            message: 'Unexpected error.',
            extensions: { code: 'INTERNAL_SERVER_ERROR' },
        });
    });
});

describe('field middleware', () => {
    test('sees every resolver call of an HTTP operation and can fail a field', async () => {
        const seen: [string, number, number][] = [];
        const { gql } = createTestGraphql({
            middleware: {
                field: [
                    ({ coordinate, depth, sequence }, next) => {
                        seen.push([coordinate, depth, sequence]);
                        if (sequence > 1) throw new Error('sub-request limit');
                        return next();
                    },
                ],
            },
        });

        const body = await query(gql, '{ a: alphaMarker b: alphaMarker }');

        expect(seen.map(([coordinate]) => coordinate)).toEqual(['Query.alphaMarker', 'Query.alphaMarker']);
        expect(seen.map(([, depth, sequence]) => [depth, sequence])).toEqual([
            [1, 1],
            [1, 2],
        ]);
        expect(body.errors).toHaveLength(1);
    });

    test('authorizes by coordinate using the session of the resolver context', async () => {
        const { gql } = createTestGraphql({
            middleware: {
                field: [
                    ({ coordinate, context }, next) => {
                        if (coordinate === 'Query.alphaMarker' && context.authentication.type === 'session') {
                            throw new GraphQLError('Sign in first.', { extensions: { code: 'UNAUTHENTICATED' } });
                        }
                        return next();
                    },
                ],
            },
        });

        const body = await query(gql, '{ alphaMarker }');

        expect(body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    });

    test('operation.abort ends the operation, aborts the SCAPI signal and keeps the error code', async () => {
        const signals: AbortSignal[] = [];
        const { gql } = createTestGraphql(
            {
                middleware: {
                    field: [
                        ({ operation }, next) => {
                            if (operation.fieldCount > 1) {
                                operation.abort(
                                    new GraphQLError('Too many resolvers.', { extensions: { code: 'BUDGET_EXCEEDED' } })
                                );
                            }
                            return next();
                        },
                    ],
                },
            },
            ((_context: unknown, signal: AbortSignal) => {
                signals.push(signal);
                return asApiClients({});
            }) as never
        );

        const body = await query(gql, '{ a: alphaMarker b: alphaMarker }');

        expect(body.data).toBeUndefined();
        expect(body.errors?.[0]).toMatchObject({
            message: 'Too many resolvers.',
            extensions: { code: 'BUDGET_EXCEEDED' },
        });
        expect(signals[0]?.aborted).toBe(true);
    });

    describe('operation.abort reasons over HTTP', () => {
        const abortAt = (coordinate: string, reason: unknown) =>
            createTestGraphql({
                middleware: {
                    field: [
                        (event, next) => {
                            if (event.coordinate === coordinate) event.operation.abort(reason);
                            return next();
                        },
                    ],
                },
            }).gql;
        const budget = () => new GraphQLError('Stop.', { extensions: { code: 'BUDGET' } });

        test('a GraphQLError reason answers 200 with its code and no data', async () => {
            const response = await post(abortAt('Query.alphaItem', budget()), '{ alphaItem { id } }');

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ errors: [{ message: 'Stop.', extensions: { code: 'BUDGET' } }] });
        });

        test('any other reason is masked', async () => {
            const response = await post(
                abortAt('Query.alphaItem', new Error('internal secret')),
                '{ alphaItem { id } }'
            );
            const text = await response.text();

            expect(response.status).toBe(500);
            expect(text).not.toContain('internal secret');
            expect(JSON.parse(text).errors[0]).toMatchObject({
                message: 'Unexpected error.',
                extensions: { code: 'INTERNAL_SERVER_ERROR' },
            });
        });

        test('in a @defer fragment: the initial part arrives, then the stream ends with the error', async () => {
            const response = await post(abortAt('AlphaItem.tag', budget()), '{ alphaItem { id ... @defer { tag } } }', {
                accept: 'text/event-stream',
            });
            const [initial, last, ...rest] = sseParts(await response.text());

            expect(initial).toMatchObject({ data: { alphaItem: { id: 'a1' } }, hasNext: true });
            expect(last).toEqual({ errors: [{ message: 'Stop.', extensions: { code: 'BUDGET' } }] });
            expect(rest).toEqual([]);
        });

        test('in a @defer fragment, a non-GraphQLError reason is masked', async () => {
            const response = await post(
                abortAt('AlphaItem.tag', new Error('internal secret')),
                '{ alphaItem { id ... @defer { tag } } }',
                { accept: 'text/event-stream' }
            );
            const text = await response.text();

            expect(text).not.toContain('internal secret');
            expect(text).toContain('Unexpected error.');
        });
    });
});

describe('operation middleware', () => {
    test('logs name, duration and the result errors with try/finally', async () => {
        const log = vi.fn();
        const { gql } = createTestGraphql({
            middleware: {
                operation: [
                    async (event, next) => {
                        try {
                            return await next();
                        } finally {
                            log({
                                name: event.operation.name,
                                durationMs: performance.now() - event.operation.startedAt,
                            });
                        }
                    },
                ],
            },
        });

        await query(gql, 'query Probe { __typename }');

        expect(log).toHaveBeenCalledWith({ name: 'Probe', durationMs: expect.any(Number) });
    });

    test('runs the first middleware outermost', async () => {
        const order: string[] = [];
        const tag =
            (name: string): GraphqlOperationMiddleware =>
            async (_event, next) => {
                order.push(`${name} in`);
                try {
                    return await next();
                } finally {
                    order.push(`${name} out`);
                }
            };
        const { gql } = createTestGraphql({ middleware: { operation: [tag('a'), tag('b')] } });

        await query(gql, '{ __typename }');

        expect(order).toEqual(['a in', 'b in', 'b out', 'a out']);
    });

    test('a middleware can answer without calling next', async () => {
        const { gql } = createTestGraphql({
            middleware: { operation: [() => Promise.resolve({ data: { __typename: 'Other' } })] },
        });

        expect((await query(gql, '{ __typename }')).data).toEqual({ __typename: 'Other' });
    });

    test('a thrown GraphQLError is the response and keeps its code; no resolver runs', async () => {
        const field = vi.fn((_event: unknown, next: () => unknown) => next());
        const { gql } = createTestGraphql({
            middleware: {
                operation: [
                    () => Promise.reject(new GraphQLError('Slow down.', { extensions: { code: 'RATE_LIMITED' } })),
                ],
                field: [field],
            },
        });

        const body = await query(gql, '{ __typename }');

        expect(body.data).toBeUndefined();
        expect(body.errors).toEqual([
            expect.objectContaining({ message: 'Slow down.', extensions: { code: 'RATE_LIMITED' } }),
        ]);
        expect(field).not.toHaveBeenCalled();
    });
});

describe('operation middleware as a customer extension point', () => {
    const origin = { origin: 'http://localhost' };

    test('a lock keyed by the caller serializes concurrent mutation operations', async () => {
        const order: string[] = [];
        const tails = new Map<string, Promise<unknown>>();
        const lock: GraphqlOperationMiddleware = async (event, next) => {
            if (event.operation.type !== 'mutation') return next();
            const key = 'basket-1';
            const previous = tails.get(key) ?? Promise.resolve();
            const run = previous.then(() => next());
            tails.set(
                key,
                run.catch(() => undefined)
            );
            return run;
        };
        const trace: GraphqlOperationMiddleware = async (_event, next) => {
            order.push('start');
            await new Promise((resolve) => setTimeout(resolve, 10));
            try {
                return await next();
            } finally {
                order.push('end');
            }
        };
        const { gql } = createTestGraphql({ middleware: { operation: [lock, trace] } });

        const responses = await Promise.all([post(gql, mutation, origin), post(gql, mutation, origin)]);

        for (const response of responses) expect(await response.json()).toEqual({ data: { betaTouch: true } });
        expect(order).toEqual(['start', 'end', 'start', 'end']);
    });

    test('a failing operation does not hold the lock', async () => {
        const tails = new Map<string, Promise<unknown>>();
        let calls = 0;
        const lock: GraphqlOperationMiddleware = (_event, next) => {
            const run = (tails.get('k') ?? Promise.resolve()).then(() => next());
            tails.set(
                'k',
                run.catch(() => undefined)
            );
            return run;
        };
        const failFirst: GraphqlOperationMiddleware = (_event, next) => {
            calls += 1;
            if (calls === 1) return Promise.reject(new GraphQLError('Nope.', { extensions: { code: 'NOPE' } }));
            return next();
        };
        const { gql } = createTestGraphql({ middleware: { operation: [lock, failFirst] } });

        const first = await post(gql, mutation, origin);
        const second = await post(gql, mutation, origin);

        expect(await codeOf(first)).toBe('NOPE');
        expect(await second.json()).toEqual({ data: { betaTouch: true } });
    });

    test('a lock released on operation.done also covers the deferred parts', async () => {
        const order: string[] = [];
        let tail: Promise<unknown> = Promise.resolve();
        const lock: GraphqlOperationMiddleware = async (event, next) => {
            const run = tail.then(async () => {
                order.push('start');
                return next();
            });
            tail = run.then(
                () => event.operation.done.then(() => order.push('done')),
                () => undefined
            );
            return run;
        };
        const { gql } = createTestGraphql({ middleware: { operation: [lock] } });
        const sse = { accept: 'text/event-stream' };
        const deferred = '{ alphaItem { id ... @defer { tag } } }';

        const texts = await Promise.all(
            [post(gql, deferred, sse), post(gql, deferred, sse)].map(async (response) => (await response).text())
        );

        for (const text of texts) expect(JSON.stringify(sseParts(text))).toContain('"tag":"alpha:a1"');
        expect(order).toEqual(['start', 'done', 'start', 'done']);
    });

    test('operation.done settles when the client drops an event stream', async () => {
        let handle: { done: Promise<void> } | undefined;
        const capture: GraphqlOperationMiddleware = (event, next) => {
            handle = event.operation;
            return next();
        };
        const { gql } = createTestGraphql({ middleware: { operation: [capture] } });

        const response = await post(gql, '{ alphaItem { id ... @defer { tag } } }', { accept: 'text/event-stream' });
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        await reader.read();
        await reader.cancel();

        const outcome = await Promise.race([
            handle?.done.then(() => 'done'),
            new Promise((resolve) => setTimeout(() => resolve('pending'), 200)),
        ]);
        expect(outcome).toBe('done');
    });

    test('operation middleware can refuse a mutation from the request context before anything runs', async () => {
        const field = vi.fn((_event: unknown, next: () => unknown) => next());
        const policy: GraphqlOperationMiddleware = async (event, next) => {
            if (event.operation.type === 'mutation' && !(await event.context.session.isRegistered())) {
                throw new GraphQLError('Sign in first.', { extensions: { code: 'UNAUTHENTICATED' } });
            }
            return next();
        };
        const { gql } = createTestGraphql({
            middleware: { operation: [policy], field: [field] },
            createSession: () => fakeSession({ customer: null }),
        });

        const response = await post(gql, mutation, origin);

        expect(await codeOf(response)).toBe('UNAUTHENTICATED');
        expect(field).not.toHaveBeenCalled();
    });
});

describe('plugins', () => {
    test('runs additional Yoga plugins', async () => {
        const onRequest = vi.fn();
        const { gql } = createTestGraphql({ plugins: [{ onRequest }] });

        await query(gql, '{ __typename }');

        expect(onRequest).toHaveBeenCalled();
    });
});

describe('endpoint URL', () => {
    test.each([
        ['bare', 'http://localhost/api/graphql'],
        ['under a site/locale prefix', 'http://localhost/us/en/api/graphql'],
        ['under a base path and prefix', 'http://localhost/shop/us/en/api/graphql'],
    ])('serves a query %s', async (_name, url) => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            url,
            { method: 'POST', headers: { ...JSON_HEADERS }, body: JSON.stringify({ query: '{ __typename }' }) },
            { routerContext: createRouterContext() }
        );

        expect(await response.json()).toEqual({ data: { __typename: 'Query' } });
    });
});

describe('safe defaults', () => {
    test('rejects a request body over DEFAULT_MAX_REQUEST_BODY_BYTES with 413, declared or chunked', async () => {
        const { gql } = createTestGraphql();
        const limit = DEFAULT_MAX_REQUEST_BODY_BYTES;

        const declared = await gql.fetch(
            ENDPOINT,
            {
                method: 'POST',
                headers: { ...JSON_HEADERS, 'content-length': String(limit + 1) },
                body: JSON.stringify({ query: '{ __typename }' }),
            },
            { routerContext: createRouterContext() }
        );
        const chunk = new Uint8Array(1_000).fill(32);
        let sent = 0;
        const chunked = await gql.fetch(
            ENDPOINT,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: new ReadableStream({
                    pull(controller) {
                        const size = Math.min(chunk.length, limit + 1 - sent);
                        controller.enqueue(chunk.subarray(0, size));
                        sent += size;
                        if (sent > limit) controller.close();
                    },
                }),
                duplex: 'half',
            } as RequestInit,
            { routerContext: createRouterContext() }
        );

        expect(declared.status).toBe(413);
        expect(chunked.status).toBe(413);
    });
});

const CREDENTIALS = { cookie: 'sid=secret', authorization: 'Bearer secret' };
const mutation = 'mutation { betaTouch }';

describe('origin lists of config.server.ts', () => {
    const preflight = (gql: TestGraphql, origin: string) =>
        gql.fetch(
            ENDPOINT,
            {
                method: 'OPTIONS',
                headers: {
                    origin,
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type',
                },
            },
            { routerContext: createRouterContext() }
        );

    test('lets a project allow an origin by adding it to DEFAULT_MUTATION_ALLOWED_ORIGINS', async () => {
        const origins = DEFAULT_MUTATION_ALLOWED_ORIGINS as string[];
        const configured = [...origins];
        origins.push('https://shop.example.com');
        try {
            const { gql } = createTestGraphql();

            expect((await post(gql, mutation, { origin: 'https://shop.example.com' })).status).toBe(200);
            expect((await post(gql, mutation, { origin: 'https://evil.example' })).status).toBe(403);
        } finally {
            origins.splice(0, origins.length, ...configured);
        }
    });

    test('lets a project allow an origin by adding it to DEFAULT_CORS_ALLOWED_ORIGINS', async () => {
        const origins = DEFAULT_CORS_ALLOWED_ORIGINS as string[];
        const configured = [...origins];
        origins.push('https://shop.example.com');
        try {
            const { gql } = createTestGraphql();

            expect((await preflight(gql, 'https://shop.example.com')).headers.get('access-control-allow-origin')).toBe(
                'https://shop.example.com'
            );
            expect(
                (await preflight(gql, 'https://evil.example')).headers.get('access-control-allow-origin')
            ).toBeNull();

            const actual = await post(gql, '{ __typename }', { origin: 'https://shop.example.com' });
            expect(actual.headers.get('access-control-allow-origin')).toBe('https://shop.example.com');
            expect(actual.headers.get('vary')).toContain('Origin');
        } finally {
            origins.splice(0, origins.length, ...configured);
        }
    });
});

describe('request and response header allowlists', () => {
    const header = async (gql: TestGraphql, name: string, headers: Record<string, string>) =>
        ((await (await post(gql, `{ betaHeader(name: "${name}") }`, headers)).json()) as any).data.betaHeader;

    test('hide request headers outside the defaults from resolvers', async () => {
        const { gql } = createTestGraphql();
        const headers = { accept: 'application/json', 'x-probe': 'yes', 'x-forwarded-for': '1.2.3.4' };

        expect(await header(gql, 'accept', headers)).toBe('application/json');
        expect(await header(gql, 'x-probe', headers)).toBeNull();
        expect(await header(gql, 'x-forwarded-for', headers)).toBeNull();
    });

    /** Posts a `Request` object, the way the route hands one to `fetch`. */
    const postRequest = (gql: TestGraphql, source: string, headers: Record<string, string>) =>
        gql.fetch(
            new Request(ENDPOINT, {
                method: 'POST',
                headers: { ...JSON_HEADERS, ...headers },
                body: JSON.stringify({ query: source }),
            }),
            { routerContext: createRouterContext() }
        );

    // The two `.fails` tests below pass on any thrown error, so these guards pin that their probes work: the failure
    // they wait for is then a leaked header and nothing else.
    test('probe: a native Request reaches the header query, which answers each name without errors', async () => {
        const { gql } = createTestGraphql();
        const names = ['accept-encoding', 'x-foo', 'x-trace', 'x-a', 'x-b'];
        const headers = { accept: 'application/json', ...Object.fromEntries(names.map((name) => [name, '1'])) };

        for (const name of [...names, 'accept']) {
            const response = await postRequest(gql, `{ betaHeader(name: "${name}") }`, headers);
            const body = (await response.json()) as { data?: { betaHeader: unknown }; errors?: unknown };

            expect(response.status).toBe(200);
            expect(body.errors).toBeUndefined();
            expect(body.data).toHaveProperty('betaHeader');
        }
        const accept = await postRequest(gql, '{ betaHeader(name: "accept") }', headers);
        expect(((await accept.json()) as any).data.betaHeader).toBe('application/json');
    });

    test('hide every request header outside the defaults, however many are adjacent', async () => {
        const { gql } = createTestGraphql();
        const names = ['accept-encoding', 'x-foo', 'x-trace', 'x-a', 'x-b', 'x-c', 'x-d', 'x-e'];
        const headers = { accept: 'application/json', ...Object.fromEntries(names.map((name) => [name, '1'])) };

        const seen = await Promise.all(
            names.map(
                async (name) =>
                    ((await (await postRequest(gql, `{ betaHeader(name: "${name}") }`, headers)).json()) as any).data
                        .betaHeader
            )
        );

        expect(seen).toEqual(names.map(() => null));
    });

    test('keep the headers the mutation check needs', async () => {
        const { gql } = createTestGraphql();
        const response = await post(gql, 'mutation { betaTouch }', { origin: 'http://localhost' });

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test('create the clients from the router context and give the resolvers its authentication', async () => {
        const { gql, createClients } = createTestGraphql();
        const routerContext = bearerRouterContext('secret');

        await post(gql, '{ betaRequestHeaders }', CREDENTIALS, {}, routerContext);

        expect(createClients).toHaveBeenCalledWith(routerContext, expect.any(AbortSignal));
        expect(gql.createContext(routerContext, new Request(ENDPOINT, { headers: CREDENTIALS }), 'http')).toMatchObject(
            {
                authentication: { type: 'bearer', token: 'secret', contextHeaders: {} },
                request: expect.objectContaining({ headers: expect.any(Headers) }),
            }
        );
    });

    test('honour a request id from the client', async () => {
        const { gql } = createTestGraphql();

        expect((await post(gql, '{ __typename }', { 'x-request-id': 'abc-123' })).headers.get('x-request-id')).toBe(
            'abc-123'
        );
    });

    test('probe: a response with plugin-set headers still carries the body and its content type', async () => {
        const { gql } = createTestGraphql({
            plugins: [{ onResponse: ({ response }) => response.headers.set('x-a', '1') }],
        });
        const response = await postRequest(gql, '{ __typename }', {});

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('json');
        expect(await response.json()).toEqual({ data: { __typename: 'Query' } });
    });

    test('remove every response header outside the protected set, however many are adjacent', async () => {
        const names = ['x-a', 'x-b', 'x-c', 'x-d', 'x-e', 'x-f', 'x-g'];
        const { gql } = createTestGraphql({
            plugins: [
                {
                    onResponse: ({ response }) => names.forEach((name) => response.headers.set(name, '1')),
                },
            ],
        });
        const response = await postRequest(gql, '{ __typename }', {});

        expect(names.filter((name) => response.headers.has(name))).toEqual([]);
        expect(response.headers.get('content-type')).toContain('json');
    });

    test('remove other response headers but keep content-type, content-length, vary and CORS', async () => {
        const { gql } = createTestGraphql({
            cors: { allowedOrigins: ['https://shop.example.com'] },
            plugins: [{ onResponse: ({ response }) => response.headers.set('x-internal', '1') }],
        });
        const response = await post(gql, '{ __typename }', { origin: 'https://shop.example.com' });

        expect(response.headers.get('x-internal')).toBeNull();
        expect(response.headers.get('content-type')).toContain('json');
        expect(response.headers.get('content-length')).toBe(String((await response.text()).length));
        expect(response.headers.get('vary')).toContain('Origin');
        expect(response.headers.get('access-control-allow-origin')).toBe('https://shop.example.com');
    });
});

describe('path prefixes', () => {
    test('a three-segment prefix is served, and its Authorization header is not a credential source', async () => {
        const createSession = vi.fn(() => fakeSession({}));
        const { gql, createClients } = createTestGraphql({ createSession });
        const bearer = { authorization: 'Bearer not-used' };

        const response = await gql.fetch(
            'http://localhost/a/b/c/api/graphql',
            {
                method: 'POST',
                headers: { ...JSON_HEADERS, ...bearer },
                body: JSON.stringify({ query: '{ __typename }' }),
            },
            { routerContext: createRouterContext() }
        );

        expect(await response.json()).toEqual({ data: { __typename: 'Query' } });
        expect(createClients).toHaveBeenCalledWith(expect.anything(), expect.any(AbortSignal));
        expect(
            gql.createContext(createRouterContext(), new Request('http://localhost/a/b/c/api/graphql'), 'http')
                .authentication
        ).toEqual({ type: 'session' });
    });
});

describe('upstream call limit', () => {
    const calls = {
        name: 'calls',
        typeDefs: 'extend type Query { threeCalls: Int! }',
        resolvers: {
            Query: {
                threeCalls: async (_source: unknown, _args: unknown, { scapi }: { scapi: unknown }) => {
                    const send = (scapi as { send: (url: string) => Promise<Response> }).send;
                    await send('https://scapi.example/a');
                    await send('https://scapi.example/b');
                    await send('https://scapi.example/c');
                    return 3;
                },
            },
        },
    };
    const clientsSending = () => sendingClients();

    beforeEach(() => {
        vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const deferredCalls = (count: number) =>
        `{ __typename ${Array.from({ length: count }, (_, i) => `... @defer { a${i}: threeCalls }`).join(' ')} }`;

    test.each([4, 5])('validates %i deferred groups before sending upstream requests', async (count) => {
        const send = vi.fn(() => Promise.resolve(new Response('{}')));
        vi.stubGlobal('fetch', send);
        const { gql } = createTestGraphql(
            { extensions: [calls], rules: DEFAULT_GRAPHQL_RULES },
            clientsSending as never
        );
        const body = await (await post(gql, deferredCalls(count), { accept: 'text/event-stream' })).text();
        expect(send).toHaveBeenCalledTimes(count === 4 ? 12 : 0);
        if (count === 5) {
            expect(body).toContain('@defer count is 5, the limit is 4.');
        } else {
            const parts = sseParts(body);
            expect(parts[0]?.data).toEqual({ __typename: 'Query' });
            expect(merge(parts as Part[])).toEqual({ __typename: 'Query', a0: 3, a1: 3, a2: 3, a3: 3 });
        }
    });

    test('ends deferred work at the operation deadline', async () => {
        vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
        const { gql } = createTestGraphql(
            { extensions: [calls], middleware: { operation: [createOperationDeadline(50)] } },
            clientsSending as never
        );
        const body = await (await post(gql, deferredCalls(4), { accept: 'text/event-stream' })).text();
        const [initial, ...rest] = sseParts(body);
        expect(initial).toMatchObject({ data: { __typename: 'Query' }, hasNext: true });
        expect(initial?.errors).toBeUndefined();
        expect(JSON.stringify(rest)).toContain('DEADLINE_EXCEEDED');
    });

    test.each([
        '{ threeCalls ... @defer { later: threeCalls } }',
        '{ rows @stream(initialCount: 1) { value } }',
    ])('shares the upstream budget across incremental parts of %s', async (document) => {
        const rows = {
            name: 'rows',
            typeDefs: 'type CallRow { value: Int } extend type Query { rows: [CallRow] }',
            resolvers: {
                Query: { rows: () => Array.from({ length: 100 }, () => ({})) },
                CallRow: { value: calls.resolvers.Query.threeCalls },
            },
        };
        const send = vi.fn(() => Promise.resolve(new Response('{}')));
        vi.stubGlobal('fetch', send);
        const { gql } = createTestGraphql(
            { extensions: [calls, rows], middleware: { operation: [createUpstreamCallLimit(3)] } },
            clientsSending as never
        );
        const body = await (await post(gql, document, { accept: 'text/event-stream' })).text();
        const [initial, ...rest] = sseParts(body);
        expect(initial?.data).toEqual(document.includes('@stream') ? { rows: [{ value: 3 }] } : { threeCalls: 3 });
        expect(initial?.errors).toBeUndefined();
        expect(initial).toMatchObject({ hasNext: true });
        expect(JSON.stringify(rest)).toContain('TOO_MANY_UPSTREAM_CALLS');
        expect(send).toHaveBeenCalledTimes(3);
    });

    test('fails the call over the limit over HTTP, with the error of the limit', async () => {
        const { gql } = createTestGraphql(
            { extensions: [calls], middleware: { operation: [createUpstreamCallLimit(2)] } },
            clientsSending as never
        );

        const result = await query(gql, '{ threeCalls }');

        expect(result.errors?.[0]).toMatchObject({ extensions: { code: 'TOO_MANY_UPSTREAM_CALLS' } });
    });

    test('fails the call over the limit in-process', async () => {
        const { gql } = createTestGraphql(
            { extensions: [calls], middleware: { operation: [createUpstreamCallLimit(2)] } },
            clientsSending as never
        );
        const context = gql.createContext(createRouterContext(), new Request('http://localhost/api/graphql'), 'http');

        const result = await gql.engine.execute({
            schema: gql.engine.schema,
            document: parse('{ threeCalls }'),
            contextValue: context,
        });

        expect('errors' in result && result.errors?.[0]?.extensions.code).toBe('TOO_MANY_UPSTREAM_CALLS');
    });

    test('limits nothing without the middleware', async () => {
        const { gql } = createTestGraphql({ extensions: [calls] }, clientsSending as never);

        const result = await query(gql, '{ threeCalls }');

        expect(result).toEqual({ data: { threeCalls: 3 } });
    });
});

describe('Yoga settings', () => {
    const rawPost = (gql: TestGraphql, body: string | FormData, headers: Record<string, string> = {}) =>
        gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body },
            { routerContext: createRouterContext() }
        );

    test.each([
        [undefined, 'http'],
        ['executor' as const, 'executor'],
    ])('builds the context for the transport %s as %s', (transport, expected) => {
        const createContext = vi.fn(() => ({ signal: new AbortController().signal }) as never);
        const options = createSharedYogaOptions(
            { engine: createTestGraphql().gql.engine, createContext },
            { introspection: false, endpoint: '/api/x', transport }
        );
        const request = new Request('http://localhost/api/x');
        const routerContext = createRouterContext();

        options.context({ request, routerContext } as never);

        expect(createContext).toHaveBeenCalledWith(routerContext, request, expected);
    });

    test('rejects an extra request param that Yoga does not know', async () => {
        const body = JSON.stringify({ query: '{ __typename }', doc_id: 'abc' });

        expect((await rawPost(createTestGraphql().gql, body)).status).toBe(400);
    });

    test('rejects a batch and serves no landing page', async () => {
        const { gql } = createTestGraphql();
        const batch = await rawPost(gql, JSON.stringify([{ query: '{ __typename }' }]));
        const landing = await gql.fetch(
            'http://localhost/',
            { headers: { accept: 'text/html' } },
            { routerContext: createRouterContext() }
        );

        expect(batch.status).toBeGreaterThanOrEqual(400);
        expect(landing.status).toBe(404);
    });

    test.each([
        ['form-encoded', 'application/x-www-form-urlencoded', 'query=%7B%20__typename%20%7D'],
        ['a raw GraphQL document in', 'application/graphql', '{ __typename }'],
    ])('refuses a query posted as %s body with 415', async (_name, contentType, body) => {
        const response = await rawPost(createTestGraphql().gql, body, { 'content-type': contentType });

        expect(response.status).toBe(415);
        expect(await codeOf(response)).toBe('CONTENT_TYPE_UNSUPPORTED');
    });

    test('lets a project change the accepted body types by editing DEFAULT_ALLOWED_CONTENT_TYPES', async () => {
        const types = DEFAULT_ALLOWED_CONTENT_TYPES as string[];
        const configured = [...types];
        types.push('application/graphql');
        try {
            const { gql } = createTestGraphql();

            const raw = await rawPost(gql, '{ __typename }', { 'content-type': 'application/graphql' });
            const form = await rawPost(gql, 'query=%7B%20__typename%20%7D', {
                'content-type': 'application/x-www-form-urlencoded',
            });

            expect((await raw.json()).data).toEqual({ __typename: 'Query' });
            expect(form.status).toBe(415);
        } finally {
            types.splice(0, types.length, ...configured);
        }
    });

    test('serves a query posted as application/graphql+json, which Yoga reads as JSON', async () => {
        const response = await rawPost(createTestGraphql().gql, JSON.stringify({ query: '{ __typename }' }), {
            'content-type': 'application/graphql+json',
        });

        expect(response.status).toBe(200);
        expect((await response.json()).data).toEqual({ __typename: 'Query' });
    });

    test.each([
        ['plain text', 'text/plain'],
        ['a response media type', 'application/graphql-response+json'],
    ])('answers a query posted as %s with an empty 415 from Yoga, before any guard', async (_name, contentType) => {
        const response = await rawPost(createTestGraphql().gql, '{ __typename }', { 'content-type': contentType });

        expect(response.status).toBe(415);
        expect(await response.text()).toBe('');
    });

    test('serves a query by GET and refuses a mutation by GET', async () => {
        const { gql } = createTestGraphql();
        const get = (source: string) =>
            gql.fetch(
                `${ENDPOINT}?query=${encodeURIComponent(source)}`,
                { headers: { origin: 'http://localhost' } },
                { routerContext: createRouterContext() }
            );

        expect((await get('{ __typename }')).status).toBe(200);
        expect((await get('mutation { betaTouch }')).status).toBe(405);
    });

    test('answers a misspelled field without a "did you mean" suggestion', async () => {
        const result = await query(createTestGraphql().gql, '{ alphaItm { id } }');

        expect(result.errors?.[0]?.message).toContain('Cannot query field "alphaItm"');
        expect(JSON.stringify(result)).not.toMatch(/did you mean|alphaItem/i);
    });

    test('answers a misspelled enum variable without a "did you mean" suggestion', async () => {
        const { gql } = createTestGraphql({
            extensions: [
                { name: 'shade', typeDefs: 'enum Shade { CRIMSON } extend type Query { paint(shade: Shade): String }' },
            ],
        });

        const response = await post(
            gql,
            'query Paint($shade: Shade) { paint(shade: $shade) }',
            {},
            { variables: { shade: 'CRIMSEN' } }
        );
        const { errors } = (await response.json()) as { errors: { message: string }[] };

        expect(errors[0].message).toContain('does not exist in "Shade" enum');
        expect(errors[0].message).not.toMatch(/did you mean|CRIMSON/i);
    });

    describe('request body limit', () => {
        /** A request body of exactly `bytes` bytes: a valid query padded with spaces. */
        const bodyOf = (bytes: number) =>
            `{ "query": "{ __typename }"${' '.repeat(bytes - '{ "query": "{ __typename }" }'.length)} }`;

        test('answers a body of exactly the limit', async () => {
            const response = await rawPost(createTestGraphql().gql, bodyOf(DEFAULT_MAX_REQUEST_BODY_BYTES));

            expect(response.status).toBe(200);
        });

        test('answers 413 for a larger body, before any SCAPI client is created, and keeps serving', async () => {
            const { gql, createClients } = createTestGraphql();

            const rejected = await rawPost(gql, bodyOf(DEFAULT_MAX_REQUEST_BODY_BYTES + 1));
            const clientsAfterRejection = createClients.mock.calls.length;
            const after = await rawPost(gql, bodyOf(DEFAULT_MAX_REQUEST_BODY_BYTES));

            expect(rejected.status).toBe(413);
            expect(clientsAfterRejection).toBe(0);
            expect(after.status).toBe(200);
        });

        test('answers 413 for a larger body that has no Content-Length', async () => {
            const chunk = new TextEncoder().encode(bodyOf(DEFAULT_MAX_REQUEST_BODY_BYTES + 1));
            const stream = new ReadableStream({
                start(controller) {
                    controller.enqueue(chunk);
                    controller.close();
                },
            });

            const response = await createTestGraphql().gql.fetch(
                ENDPOINT,
                { method: 'POST', headers: JSON_HEADERS, body: stream, duplex: 'half' } as RequestInit,
                { routerContext: createRouterContext() }
            );

            expect(response.status).toBe(413);
        });
    });

    test('rejects a multipart request', async () => {
        const form = new FormData();
        form.set('operations', JSON.stringify({ query: '{ __typename }' }));
        form.set('map', '{}');

        const response = await createTestGraphql().gql.fetch(
            ENDPOINT,
            { method: 'POST', headers: { accept: 'application/json' }, body: form },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBe(415);
    });
});

type Json = Record<string, unknown>;
type Pending = { id: string; path: (string | number)[] };
type Part = {
    data?: Json;
    pending?: Pending[];
    incremental?: { id: string; subPath?: (string | number)[]; data?: Json; items?: unknown[] }[];
};

const at = (root: unknown, path: readonly (string | number)[]) =>
    path.reduce<unknown>((value, key) => (value as Record<string | number, unknown>)[key], root);

/** Merges an incremental delivery into the result a regular GraphQL client holds once it completed. */
function merge(parts: Part[]): Json {
    const [initial, ...rest] = parts;
    const result = structuredClone(initial?.data ?? {});
    const paths = new Map<string, (string | number)[]>();
    for (const part of [initial, ...rest]) {
        for (const { id, path } of part?.pending ?? []) paths.set(id, path);
        for (const entry of part?.incremental ?? []) {
            const target = at(result, [...(paths.get(entry.id) ?? []), ...(entry.subPath ?? [])]);
            if (entry.items) (target as unknown[]).push(...entry.items);
            else Object.assign(target as Json, entry.data);
        }
    }
    return result;
}

describe('the generated trees against what each transport delivers', () => {
    test('in-process, the executor returns the in-process type: @defer as a Promise, @stream as a chain', async () => {
        const execute = createExecutor(createTestGraphql().gql);

        const { data, deferred } = await execute(
            { request: new Request('http://localhost/page'), context: createRouterContext() },
            { query: DeferStreamDocument }
        );

        expectTypeOf(data).toEqualTypeOf<DeferStreamQuery>();
        expect(data.alphaItem?.id).toBe('a1');
        expect(data.alphaItem).toEqual({ id: 'a1' });
        expect(await deferred.alphaItem?.__defer_0).toEqual({ tag: 'alpha:a1' });
        const ids = deferred.alphaItems.items.map((item) => item.id);
        for (let chunk = await deferred.alphaItems.next; chunk; chunk = await chunk.next)
            ids.push(...chunk.items.map((item) => item.id));
        expect(ids).toEqual(['a1', 'a2', 'a3']);
    });

    test('over HTTP, the first payload omits the deferred field and the merged result is the http type', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, DeferStreamFetch.query, { accept: 'text/event-stream' });
        const parts = sseParts(await response.text()) as Part[];

        const initial: HttpDeferStreamQuery = { alphaItem: { id: 'a1' }, alphaItems: [{ id: 'a1' }] };
        expect(parts[0]?.data).toEqual(initial);
        const merged: HttpDeferStreamQuery = {
            alphaItem: { id: 'a1', tag: 'alpha:a1' },
            alphaItems: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
        };
        expect(merge(parts)).toEqual(merged);
    });

    // Codegen's typescript-operations types the absent branch of a `@defer` as `{ field?: never }`. For an object field
    // selected outside and inside the `@defer`, that branch conflicts with the eager object, so the type describes
    // the merged result only. The in-process generator rejects such an operation; the http type is Codegen's, unchanged.
    test('for an object field selected outside and inside a @defer, the http type is the merged result only', () => {
        expectTypeOf<{ alphaItem: { id: string; tag: string | null } }>().toExtend<HttpMergedDeferQuery>();
        expectTypeOf<{ alphaItem: { id: string } }>().not.toExtend<HttpMergedDeferQuery>();
    });
});

interface ManifestEntry {
    id: string;
    name: string;
    document: string;
}

// Namespace imports are prohibited by lint, so the generated barrels load dynamically.
const fixtureHttp: object = await import('./__fixtures__/operations/generated/http/index');
const fixtureInProcess: object = await import('./__fixtures__/operations/generated/in-process/index');
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
const storefrontHttp: object = await import('./generated/http');
const storefrontInProcess: object = await import('./generated/in-process');

// The storefront's operations the in-process generator skips (the executor cannot run them), as that generation reports
// them; the sync test in schema.server.test.ts keeps the committed trees equal to this output.
const storefrontNotInProcess = (
    await generateGraphqlOperations(resolvePath(import.meta.dirname, '../..'), {
        schema: 'src/graphql/generated/schema.graphql',
        exclude: ['src/graphql/__fixtures__'],
        inProcess: {
            outputDirectory: 'src/graphql/generated/in-process',
            graphqlModule: '@/graphql/generated/in-process/gql',
        },
        http: {
            outputDirectory: 'src/graphql/generated/http',
            graphqlModule: '@/graphql/generated/http/gql',
            manifest: 'src/graphql/generated/persisted-operations.json',
        },
    })
).skipped.map(({ name }) => name);
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

const storefrontEngine = () => getGraphqlEngine().engine;
let fixtureEngineInstance: ReturnType<typeof createTestGraphql>['gql']['engine'] | undefined;
const fixtureEngine = () =>
    (fixtureEngineInstance ??= createTestGraphql({ rules: storefrontEngine().rules }).gql.engine);

const sources = [
    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    {
        label: 'storefront',
        manifest: storefrontManifest as ManifestEntry[],
        http: Object.entries(storefrontHttp) as [string, unknown][],
        inProcess: Object.entries(storefrontInProcess) as [string, unknown][],
        notInProcess: storefrontNotInProcess,
        validate: (document: DocumentNode) => storefrontEngine().validate(document),
    },
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    {
        label: 'fixture',
        manifest: fixtureManifest as ManifestEntry[],
        http: Object.entries(fixtureHttp) as [string, unknown][],
        inProcess: Object.entries(fixtureInProcess) as [string, unknown][],
        notInProcess: ['MergedDefer'],
        validate: (document: DocumentNode) => fixtureEngine().validate(document),
    },
];

const messages = (errors: readonly GraphQLError[]) => errors.map((error) => error.message);

describe('the storefront rules on the fixture schema', () => {
    test('applies the same rules to the fixture schema', () => {
        expect(messages(fixtureEngine().validate(parse('mutation { betaTouch ... @defer { __typename } }')))).toContain(
            '@defer is not allowed in a mutation'
        );
    });
});

// The generated modules export under GraphQL Code Generator's names, which pascal-case the operation name (`productPage`
// exports `ProductPageDocument`); the manifest keeps the name as written. The same function names the exports here.
const convertName = convertFactory({});
const exportName = (name: string, suffix: string) => convertName(name, { suffix });

describe.each(sources)('$label generated operations', ({ manifest, http, inProcess, notInProcess, validate }) => {
    // The checks over manifest entries have nothing to check while the manifest is empty (the storefront ships without
    // operations). They are skipped visibly then, and run as soon as an entry exists, so a rule violation fails.
    const whenPopulated = test.skipIf(manifest.length === 0);

    whenPopulated('every manifest document is accepted by the engine validation', () => {
        const outcome = Object.fromEntries(
            manifest.map(({ name, document }) => [name, messages(validate(parse(document)))])
        );

        expect(outcome).toEqual(Object.fromEntries(manifest.map(({ name }) => [name, []])));
    });

    whenPopulated('every manifest document is a printed operation named like its entry', () => {
        for (const { name, document } of manifest) {
            const parsed = parse(document);

            expect(print(parsed)).toBe(document);
            expect(
                parsed.definitions.some(
                    (definition) => definition.kind === Kind.OPERATION_DEFINITION && definition.name?.value === name
                )
            ).toBe(true);
        }
    });

    whenPopulated('every id is the sha256 of its document and names and ids are unique', () => {
        for (const { id, document } of manifest) expect(id).toBe(createHash('sha256').update(document).digest('hex'));
        expect(new Set(manifest.map(({ name }) => name)).size).toBe(manifest.length);
        expect(new Set(manifest.map(({ id }) => id)).size).toBe(manifest.length);
    });

    test('the HTTP tree exports each manifest entry with its document, id and persisted form', () => {
        const exported = Object.fromEntries(http);

        for (const { id, name, document } of manifest) {
            expect(print(exported[exportName(name, 'Document')] as DocumentNode)).toBe(document);
            expect(exported[exportName(name, 'Fetch')]).toEqual({ query: document });
            expect(exported[exportName(name, 'Id')]).toBe(id);
            expect(exported[exportName(name, 'Persisted')]).toEqual({
                extensions: { persistedQuery: { version: 1, sha256Hash: id } },
            });
        }
        const exportedNames = http.map(([name]) => name).filter((name) => name.endsWith('Document'));
        expect(exportedNames.sort()).toEqual(manifest.map(({ name }) => exportName(name, 'Document')).sort());
    });

    test('the in-process tree exports a document for every operation the executor can run, and only those', () => {
        const exported = Object.fromEntries(inProcess);
        const runnable = manifest.filter(({ name }) => !notInProcess.includes(name));

        for (const { name, document } of runnable)
            expect(print(exported[exportName(name, 'Document')] as DocumentNode)).toBe(document);
        const exportedNames = inProcess.map(([name]) => name).filter((name) => name.endsWith('Document'));
        expect(exportedNames.sort()).toEqual(runnable.map(({ name }) => exportName(name, 'Document')).sort());
        expect(manifest.map(({ name }) => name)).toEqual(expect.arrayContaining(notInProcess));
        for (const name of notInProcess) expect(exported).not.toHaveProperty(exportName(name, 'Document'));
        expect(Object.keys(exported).some((key) => key.endsWith('Fetch') || key.endsWith('Persisted'))).toBe(false);
    });
});
