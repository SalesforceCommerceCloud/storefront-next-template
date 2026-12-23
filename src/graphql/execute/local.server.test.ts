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
 * In-process executor tests: `@defer` and `@stream` as loader data, aborts, errors, limits, credential stripping and
 * mutations by page request method.
 */
import { GraphQLError, parse } from 'graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createExecutor } from './local.server';
import type { Deferred, InProcessDocument, Streamed } from '../types';
import { createLimitsRule } from '../rules/limits.server';
import { asApiClients, createRouterContext, createTestGraphql } from '../__fixtures__/harness';

vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const operation = <TData, TVariables = Record<string, never>, TDeferred = Record<string, never>>(source: string) =>
    parse(source) as unknown as InProcessDocument<TData, TVariables, TDeferred>;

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

const touchDocument = operation<{ betaTouch: boolean }>('mutation { betaTouch }');

const args = (init: RequestInit = {}) => ({
    request: new Request('http://localhost/page', init),
    context: createRouterContext(),
});

describe('createExecutor', () => {
    type ItemData = { alphaItem: { id: string } };
    type ItemsData = { alphaItems: Streamed<{ id: string }> };
    const itemQuery = operation<ItemData, Record<string, never>, { alphaItem: { details: Deferred<{ tag: string }> } }>(
        '{ alphaItem { id ... @defer(label:"details") { tag } } }'
    );

    test('operation.done settles once the deferred parts have arrived', async () => {
        const handles: { done: Promise<void> }[] = [];
        const { gql } = createTestGraphql({
            middleware: {
                operation: [
                    (event, next) => {
                        handles.push(event.operation);
                        return next();
                    },
                ],
            },
        });
        const execute = createExecutor(gql);

        const { completed } = await execute(args(), { query: itemQuery });
        await completed;

        await expect(handles[0]?.done).resolves.toBeUndefined();
    });

    test('maps @defer to a Deferred promise', async () => {
        const execute = createExecutor(createTestGraphql().gql);

        const { data, deferred, completed } = await execute(args(), { query: itemQuery });

        expect(data.alphaItem.id).toBe('a1');
        expect(data.alphaItem).toEqual({ id: 'a1' });
        expect(await deferred.alphaItem.details).toEqual({ tag: 'alpha:a1' });
        expect(await completed).toEqual([]);
    });

    test('maps @stream to a Streamed chain that ends with null', async () => {
        const execute = createExecutor(createTestGraphql().gql);

        const { deferred } = await execute(args(), {
            query: operation<Record<string, never>, Record<string, never>, ItemsData>(
                '{ alphaItems @stream(initialCount: 1) { id } }'
            ),
        });
        const ids = deferred.alphaItems.items.map((item) => item.id);
        for (let chunk = await deferred.alphaItems.next; chunk; chunk = await chunk.next) {
            ids.push(...chunk.items.map((item) => item.id));
        }

        expect(ids).toEqual(['a1', 'a2', 'a3']);
    });

    test('rejects when the page request aborts and cancels the SCAPI signal', async () => {
        const signals: AbortSignal[] = [];
        const { gql } = createTestGraphql({}, ((_context: unknown, signal: AbortSignal) => {
            signals.push(signal);
            return asApiClients({});
        }) as never);
        const controller = new AbortController();

        const pending = createExecutor(gql)(args({ signal: controller.signal }), {
            query: operation<{ alphaSlow: string }>('{ alphaSlow }'),
        });
        const outcome = expect(pending).rejects.toThrow('navigation cancelled');
        await vi.waitFor(() => expect(signals).toHaveLength(1));
        controller.abort(new Error('navigation cancelled'));

        await outcome;
        expect(signals[0]?.aborted).toBe(true);
    });

    test('throws GraphQL errors by default and applies the configured rules', async () => {
        const execute = createExecutor(
            createTestGraphql({ rules: [createLimitsRule({ operation: { maxDepth: 1 } })] }).gql
        );

        await expect(execute(args(), { query: itemQuery })).rejects.toThrow(/depth/i);
    });

    test('applies a limit that is a function of the operation', async () => {
        const execute = createExecutor(
            createTestGraphql({
                rules: [
                    createLimitsRule({
                        operation: { maxDepth: (definition) => (definition.name?.value === 'Big' ? 2 : 1) },
                    }),
                ],
            }).gql
        );
        const named = (name: string) => operation<ItemData>(`query ${name} { alphaItem { id } }`);

        await expect(execute(args(), { query: named('Big') })).resolves.toBeDefined();
        await expect(execute(args(), { query: named('Small') })).rejects.toThrow(/depth 2 exceeds the limit of 1/i);
    });

    test('rejects with a RangeError when a limit function returns an invalid number', async () => {
        const execute = createExecutor(
            createTestGraphql({ rules: [createLimitsRule({ operation: { maxDepth: () => 1.5 } })] }).gql
        );

        await expect(execute(args(), { query: itemQuery })).rejects.toThrow(RangeError);
    });

    test('applies field middleware in-process', async () => {
        const seen = vi.fn();
        const execute = createExecutor(
            createTestGraphql({
                middleware: {
                    field: [
                        (event, next) => {
                            seen(event);
                            return next();
                        },
                    ],
                },
            }).gql
        );

        await execute(args(), { query: itemQuery });

        expect(seen).toHaveBeenCalledWith(expect.objectContaining({ depth: 1, sequence: 1 }));
    });

    test('applies operation middleware in-process and throws its GraphQLError with the code', async () => {
        const execute = createExecutor(
            createTestGraphql({
                middleware: {
                    operation: [
                        () => Promise.reject(new GraphQLError('Slow down.', { extensions: { code: 'RATE_LIMITED' } })),
                    ],
                },
            }).gql
        );

        await expect(execute(args(), { query: itemQuery })).rejects.toMatchObject({
            message: 'Slow down.',
            extensions: { code: 'RATE_LIMITED' },
        });
    });

    test('operation.abort ends an in-process operation with the reason as the error', async () => {
        const execute = createExecutor(
            createTestGraphql({
                middleware: {
                    field: [
                        ({ operation: handle }, next) => {
                            handle.abort(new GraphQLError('Stop.', { extensions: { code: 'BUDGET_EXCEEDED' } }));
                            return next();
                        },
                    ],
                },
            }).gql
        );

        await expect(execute(args(), { query: itemQuery })).rejects.toMatchObject({
            extensions: { code: 'BUDGET_EXCEEDED' },
        });
    });

    test('tells middleware that an in-process operation runs in-process', async () => {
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

        await createExecutor(gql)(args(), { query: operation<{ alphaMarker: string }>('{ alphaMarker }') });

        expect(transports).toEqual(['in-process']);
    });

    test('hands the router context to client creation', async () => {
        const { gql, createClients } = createTestGraphql();
        const context = createRouterContext();

        await createExecutor(gql)(
            { request: new Request('http://localhost/page'), context },
            { query: operation<{ alphaMarker: string }>('{ alphaMarker }') }
        );

        expect(createClients).toHaveBeenCalledWith(context, expect.any(AbortSignal));
    });

    test('never reaches resolvers in-process, and the router context still reaches client creation', async () => {
        const { gql, createClients } = createTestGraphql();
        const context = createRouterContext();
        const query = operation<{ betaRequestHeaders: string }>('{ betaRequestHeaders }');

        const { data } = await createExecutor(gql)(
            {
                request: new Request('http://localhost/page', {
                    headers: { Cookie: 'a=b', Authorization: 'Bearer x' },
                }),
                context,
            },
            { query }
        );

        expect(JSON.parse(data.betaRequestHeaders)).toMatchObject({ cookie: null, authorization: null });
        expect(createClients).toHaveBeenCalledWith(context, expect.any(AbortSignal));
    });

    test("gives in-process resolvers the page request's site context", async () => {
        const seen: unknown[] = [];
        const { gql } = createTestGraphql({
            middleware: {
                operation: [
                    (event, next) => {
                        seen.push(event.context.siteContext);
                        return next();
                    },
                ],
            },
        });
        const context = createRouterContext();
        const site = { id: 'EU' };
        const locale = { id: 'de-DE' };
        context.set(siteContext, { site, locale, currency: 'eur' } as never);

        await createExecutor(gql)(
            { request: new Request('http://localhost/page'), context },
            { query: operation<{ alphaMarker: string }>('{ alphaMarker }') }
        );

        expect(seen).toEqual([{ site, locale, currency: 'EUR' }]);
    });

    test('does not recognise a bearer header on an in-process page request', () => {
        const { gql } = createTestGraphql();
        const request = new Request('http://localhost/page', { headers: { Authorization: 'Bearer secret' } });

        expect(gql.createContext(createRouterContext(), request, 'in-process').authentication).toEqual({
            type: 'session',
        });
    });

    test('leaves in-process POST actions working and in-process GET mutations rejected', async () => {
        const execute = createExecutor(createTestGraphql().gql);

        expect((await execute(args({ method: 'POST' }), { query: touchDocument })).data).toEqual({ betaTouch: true });
        await expect(execute(args({ method: 'GET' }), { query: touchDocument })).rejects.toThrow(/not allowed in GET/);
    });

    test('fails loudly when a custom createClients returns clients without stats, as no upstream call could be counted or limited', async () => {
        const { gql } = createTestGraphql(
            {},
            vi.fn(() => ({}) as never)
        );

        await expect(createExecutor(gql)(args(), { query: touchDocument })).rejects.toThrow(
            'createClients must return clients from createApiClients'
        );
    });

    test.each(INVALID_DOCUMENTS)('rejects %s before any resolver or SCAPI call', async (_name, source, message) => {
        const field = vi.fn((_event: unknown, next: () => unknown) => next());
        const touched = vi.fn();
        const { stats } = asApiClients({});
        const clients = new Proxy(
            { stats },
            { get: (target, property) => (property === 'stats' ? target.stats : touched(property)) }
        );
        const { gql } = createTestGraphql(
            { middleware: { field: [field] } },
            vi.fn(() => asApiClients(clients))
        );

        await expect(
            createExecutor(gql)(args(), { query: operation<Record<string, unknown>>(source) })
        ).rejects.toThrow(message);
        expect(field).not.toHaveBeenCalled();
        expect(touched).not.toHaveBeenCalled();
    });
});

describe('execute', () => {
    let execute: typeof import('./local.server').execute;
    let freshRouterContext: typeof createRouterContext;

    beforeAll(async () => {
        vi.resetModules();
        vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
        vi.doMock('@/lib/api-clients.server', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/api-clients.server')>()),
            createApiClients: vi.fn(() => asApiClients({})),
        }));
        ({ execute } = await import('./local.server'));
        ({ createRouterContext: freshRouterContext } = await import('../__fixtures__/harness'));
    });

    afterAll(() => {
        vi.unstubAllGlobals();
        vi.doUnmock('@/lib/api-clients.server');
        vi.resetModules();
    });

    const ping = operation<{ __typename: 'Query' }>('{ __typename }');
    const pageArgs = () => ({ request: new Request('http://localhost/page'), context: freshRouterContext() });

    test('runs an operation in-process against the shared schema, repeatedly', async () => {
        const first = await execute(pageArgs(), { query: ping });
        const second = await execute(pageArgs(), { query: ping });

        expect(first.data).toEqual({ __typename: 'Query' });
        expect(second.data).toEqual({ __typename: 'Query' });
    });
});
