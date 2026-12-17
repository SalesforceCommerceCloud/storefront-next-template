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
 * The GraphiQL explorer server: a second Yoga over the engine of the storefront GraphQL server, with schema introspection
 * on, without persisted operations, and with the same limits, mutation guard and CORS. The IDE page is the route's.
 */
import { getIntrospectionQuery, GraphQLError, type ValidationRule } from 'graphql';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    JSON_HEADERS,
    type TestGraphql,
} from '@/graphql/__fixtures__/harness';
import {
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_MAX_COERCION_ERRORS,
    DEFAULT_MAX_PARSE_TOKENS,
    DEFAULT_MAX_REQUEST_BODY_BYTES,
    DEFAULT_MAX_VALIDATION_ERRORS,
} from '@/graphql/config.server';
import { createGraphiqlServer, getGraphiqlServer } from './graphiql.server';

const shared = vi.hoisted(() => ({ gql: undefined as unknown }));

vi.mock('@/graphql/engine.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/graphql/engine.server')>()),
    getGraphqlEngine: () => shared.gql,
}));
vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);
vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const GRAPHIQL_ENDPOINT = 'http://localhost/api/graphiql';
const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const introspection = '{ __schema { queryType { name } } }';
const mutation = 'mutation { betaTouch }';

const send = (
    server: { fetch: TestGraphql['fetch'] },
    url: string,
    source: string,
    headers: Record<string, string> = {},
    variables?: Record<string, unknown>
) =>
    server.fetch(
        url,
        {
            method: 'POST',
            headers: { ...JSON_HEADERS, ...headers },
            body: JSON.stringify({ query: source, variables }),
        },
        { routerContext: createRouterContext() }
    );

const setup = (options?: Parameters<typeof createTestGraphql>[0]) => {
    const { gql, createClients } = createTestGraphql(options);
    return { gql, createClients, explorer: createGraphiqlServer(gql) };
};

describe('createGraphiqlServer', () => {
    test('runs a GET operation from a browser instead of serving the IDE page', async () => {
        const { explorer } = setup();

        const response = await explorer.fetch(
            `${GRAPHIQL_ENDPOINT}?query=${encodeURIComponent('{ __typename }')}`,
            { headers: { accept: BROWSER_ACCEPT } },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toMatch(/json/);
        expect((await response.json()).data).toBeDefined();
    });

    test('serves operations under a base path and a site and locale prefix', async () => {
        const { explorer } = setup();

        const response = await send(explorer, 'http://localhost/us/en/api/graphiql', '{ __typename }');

        expect(response.status).toBe(200);
    });

    test('serves only its own endpoint', async () => {
        const { explorer } = setup();

        const response = await send(explorer, ENDPOINT, '{ __typename }');

        expect(response.status).toBe(404);
    });

    test('answers introspection, which the storefront endpoint rejects', async () => {
        const { gql, explorer } = setup();

        const explored = await (await send(explorer, GRAPHIQL_ENDPOINT, introspection)).json();
        const refused = await (await send(gql, ENDPOINT, introspection)).json();

        expect(explored.errors).toBeUndefined();
        expect(explored.data.__schema.queryType.name).toBe('Query');
        expect(refused.errors[0].message).toContain('introspection');
    });

    test('keeps "did you mean" suggestions for the developer using the explorer, which the storefront endpoint hides', async () => {
        const { gql, explorer } = setup();

        const explored = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ alphaItm { id } }')).json();
        const hidden = await (await send(gql, ENDPOINT, '{ alphaItm { id } }')).json();

        expect(explored.errors[0].message).toContain('Did you mean "alphaItem"');
        expect(hidden.errors[0].message).not.toContain('Did you mean');
    });

    test('keeps the suggestion for a misspelled enum variable, which the storefront endpoint hides', async () => {
        const { gql, explorer } = setup({
            extensions: [
                { name: 'shade', typeDefs: 'enum Shade { CRIMSON } extend type Query { paint(shade: Shade): String }' },
            ],
        });
        const source = 'query Paint($shade: Shade) { paint(shade: $shade) }';
        const variables = { shade: 'CRIMSEN' };

        const explored = await (await send(explorer, GRAPHIQL_ENDPOINT, source, {}, variables)).json();
        const hidden = await (await send(gql, ENDPOINT, source, {}, variables)).json();

        expect(explored.errors[0].message).toContain('Did you mean the enum value "CRIMSON"');
        expect(hidden.errors[0].message).not.toMatch(/did you mean|CRIMSON/i);
    });

    test('reports every validation error of a document, where the storefront endpoint stops at its cap', async () => {
        const { gql, explorer } = setup();
        const source = '{ one two three four }';

        const explored = await (await send(explorer, GRAPHIQL_ENDPOINT, source)).json();
        const capped = await (await send(gql, ENDPOINT, source)).json();

        expect(explored.errors).toHaveLength(4);
        expect(capped.errors).toHaveLength(DEFAULT_MAX_VALIDATION_ERRORS + 1);
        expect(capped.errors.at(-1).message).toContain('Too many validation errors');
    });

    test('reports every variable error, where the storefront endpoint stops at its cap', async () => {
        const { gql, explorer } = setup({
            extensions: [
                { name: 'shade', typeDefs: 'enum Shade { CRIMSON } extend type Query { paint(shade: Shade): String }' },
            ],
        });
        const source =
            'query Paint($a: Shade, $b: Shade, $c: Shade) { x: paint(shade: $a) y: paint(shade: $b) z: paint(shade: $c) }';
        const variables = { a: 'ONE', b: 'TWO', c: 'THREE' };

        const explored = await (await send(explorer, GRAPHIQL_ENDPOINT, source, {}, variables)).json();
        const capped = await (await send(gql, ENDPOINT, source, {}, variables)).json();

        expect(explored.errors).toHaveLength(3);
        expect(capped.errors).toHaveLength(DEFAULT_MAX_COERCION_ERRORS + 1);
        expect(capped.errors.at(-1).message).toContain('error limit reached');
    });

    describe('introspection budget', () => {
        const twoRoots = '{ a: __schema { queryType { name } } b: __schema { queryType { name } } }';
        const deepType = `{ __type(name: "Query") { fields { type { ${'ofType { '.repeat(14)}name${' }'.repeat(14)} } } } }`;
        const messagesOf = async (response: Response) =>
            ((await response.json()).errors as { message: string }[]).map((error) => error.message);

        test('answers the standard introspection query', async () => {
            const { explorer } = setup({ rules: DEFAULT_GRAPHQL_RULES });

            const body = await (await send(explorer, GRAPHIQL_ENDPOINT, getIntrospectionQuery())).json();

            expect(body.errors).toBeUndefined();
            expect(body.data.__schema.types.length).toBeGreaterThan(0);
        });

        test('rejects more than one introspection root', async () => {
            const { explorer } = setup({ rules: DEFAULT_GRAPHQL_RULES });

            expect(await messagesOf(await send(explorer, GRAPHIQL_ENDPOINT, twoRoots))).toContain(
                'Operation has 2 introspection roots, the limit is 1.'
            );
        });

        test('rejects an introspection selection that nests types beyond the budget', async () => {
            const { explorer } = setup({ rules: DEFAULT_GRAPHQL_RULES });
            expect(await messagesOf(await send(explorer, GRAPHIQL_ENDPOINT, deepType))).toContain(
                'Introspection depth 18 exceeds the limit of 16.'
            );
        });

        test('reports one of the two errors on the storefront endpoint, whose error cap ends validation after it', async () => {
            const { gql } = setup({ rules: DEFAULT_GRAPHQL_RULES });

            const messages = await messagesOf(await send(gql, ENDPOINT, twoRoots));

            expect(messages).toHaveLength(DEFAULT_MAX_VALIDATION_ERRORS + 1);
            expect([
                'GraphQL introspection has been disabled, but the requested query contained the field "__schema".',
                'Operation has 2 introspection roots, the limit is 1.',
            ]).toContain(messages[0]);
            expect(messages.at(-1)).toContain('Too many validation errors');
        });
    });

    describe('request size limits', () => {
        const tooManyTokens = `{ ${'a '.repeat(DEFAULT_MAX_PARSE_TOKENS)}}`;
        const oversized = JSON.stringify({
            query: '{ __typename }',
            padding: ' '.repeat(DEFAULT_MAX_REQUEST_BODY_BYTES),
        });

        test('the explorer answers a body over the limit with 413 and keeps serving', async () => {
            const { explorer } = setup();
            const sendRaw = (body: string) =>
                explorer.fetch(
                    GRAPHIQL_ENDPOINT,
                    { method: 'POST', headers: JSON_HEADERS, body },
                    { routerContext: createRouterContext() }
                );

            const before = await sendRaw('{ "query": "{ __typename }" }');
            const rejected = await sendRaw(oversized);
            const after = await sendRaw('{ "query": "{ __typename }" }');

            expect([before.status, rejected.status, after.status]).toEqual([200, 413, 200]);
        });

        test('the explorer rejects a document over the token limit at parsing', async () => {
            const { explorer } = setup({ rules: DEFAULT_GRAPHQL_RULES });

            const body = await (await send(explorer, GRAPHIQL_ENDPOINT, tooManyTokens)).json();

            expect(body.data).toBeUndefined();
            expect(body.errors[0].message).toContain(`more than ${DEFAULT_MAX_PARSE_TOKENS} tokens`);
        });
    });

    test('runs operations through the engine of the storefront server, with its context', async () => {
        const { gql, explorer, createClients } = setup();
        const execute = vi.spyOn(gql.engine, 'execute');

        const body = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ alphaMarker }')).json();

        expect(body.data.alphaMarker).toBe('stub');
        expect(createClients).toHaveBeenCalledOnce();
        expect(execute).toHaveBeenCalledOnce();
    });

    test('ignores persisted operations: it runs arbitrary documents, the storefront endpoint does not', async () => {
        const { gql, explorer } = setup({ persistedOperations: { known: '{ __typename }' } });

        const onStorefront = await send(gql, ENDPOINT, '{ __typename }');
        const onExplorer = await send(explorer, GRAPHIQL_ENDPOINT, '{ __typename }');

        expect((await onStorefront.json()).errors).toBeDefined();
        expect((await onExplorer.json()).errors).toBeUndefined();
    });

    test('applies the validation rules of the engine', async () => {
        const rejecting: ValidationRule = (context) => ({
            OperationDefinition: (node) => context.reportError(new GraphQLError('rule applied', { nodes: node })),
        });
        const { explorer } = setup({ rules: [rejecting] });

        const body = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ __typename }')).json();

        expect(body.errors[0].message).toBe('rule applied');
    });

    test('applies the mutation guard: a mutation from an origin that is not allowed is refused', async () => {
        const { explorer } = setup();

        const refused = await send(explorer, GRAPHIQL_ENDPOINT, mutation, { origin: 'https://evil.example' });
        const allowed = await send(explorer, GRAPHIQL_ENDPOINT, mutation, { origin: 'http://localhost' });

        expect(refused.status).toBe(403);
        expect(allowed.status).toBe(200);
    });

    test('masks an internal resolver error', async () => {
        const { explorer } = setup();

        const text = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ alphaItem { boom } }')).text();

        expect(text).not.toContain('secret-boom');
        expect(JSON.parse(text).errors[0].message).toBe('Unexpected error.');
    });

    describe('CORS', () => {
        const origins = DEFAULT_CORS_ALLOWED_ORIGINS as string[];
        let configured: string[];
        beforeEach(() => {
            configured = [...origins];
            origins.push('https://explorer.example.com');
        });
        afterEach(() => {
            origins.splice(0, origins.length, ...configured);
        });

        test('echoes a listed origin without credentials and varies on Origin', async () => {
            const { explorer } = setup();

            const response = await send(explorer, GRAPHIQL_ENDPOINT, '{ __typename }', {
                origin: 'https://explorer.example.com',
            });

            expect(response.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(response.headers.get('access-control-allow-credentials')).toBeNull();
            expect(response.headers.get('vary')).toContain('Origin');
        });

        test('sends no CORS headers to an unlisted origin', async () => {
            const { explorer } = setup();

            const response = await send(explorer, GRAPHIQL_ENDPOINT, '{ __typename }', {
                origin: 'https://evil.example',
            });

            expect(response.headers.get('access-control-allow-origin')).toBeNull();
        });

        test('answers the preflight of a listed origin', async () => {
            const { explorer } = setup();

            const response = await explorer.fetch(
                GRAPHIQL_ENDPOINT,
                {
                    method: 'OPTIONS',
                    headers: {
                        origin: 'https://explorer.example.com',
                        'access-control-request-method': 'POST',
                        'access-control-request-headers': 'authorization,content-type',
                    },
                },
                { routerContext: createRouterContext() }
            );

            expect(response.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
        });
    });
});

describe('getGraphiqlServer', () => {
    test('is built once, over the engine of the storefront server', async () => {
        const { gql } = createTestGraphql();
        shared.gql = gql;
        const execute = vi.spyOn(gql.engine, 'execute');

        const first = getGraphiqlServer();
        const second = getGraphiqlServer();
        const response = await send(first, GRAPHIQL_ENDPOINT, '{ __typename }');

        expect(second).toBe(first);
        expect(response.status).toBe(200);
        expect(execute).toHaveBeenCalledOnce();
    });
});
