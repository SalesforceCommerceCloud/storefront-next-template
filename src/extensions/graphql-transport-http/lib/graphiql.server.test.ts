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
import { GraphQLError, type ValidationRule } from 'graphql';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    JSON_HEADERS,
    type TestGraphql,
} from '@/graphql/__fixtures__/harness';
import { DEFAULT_CORS_ALLOWED_ORIGINS } from '@/graphql/config.server';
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
    headers: Record<string, string> = {}
) =>
    server.fetch(
        url,
        { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ query: source }) },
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
            `${GRAPHIQL_ENDPOINT}?query=${encodeURIComponent('{ _ping }')}`,
            { headers: { accept: BROWSER_ACCEPT } },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toMatch(/json/);
        expect((await response.json()).data).toBeDefined();
    });

    test('serves operations under a base path and a site and locale prefix', async () => {
        const { explorer } = setup();

        const response = await send(explorer, 'http://localhost/us/en/api/graphiql', '{ _ping }');

        expect(response.status).toBe(200);
    });

    test('serves only its own endpoint', async () => {
        const { explorer } = setup();

        const response = await send(explorer, ENDPOINT, '{ _ping }');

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

    test('runs operations through the engine of the storefront server, with its context', async () => {
        const { gql, explorer, createClients } = setup();
        const execute = vi.spyOn(gql.engine, 'execute');

        const body = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ alphaMarker }')).json();

        expect(body.data.alphaMarker).toBe('stub');
        expect(createClients).toHaveBeenCalledOnce();
        expect(execute).toHaveBeenCalledOnce();
    });

    test('ignores persisted operations: it runs arbitrary documents, the storefront endpoint does not', async () => {
        const { gql, explorer } = setup({ persistedOperations: { known: '{ _ping }' } });

        const onStorefront = await send(gql, ENDPOINT, '{ _ping }');
        const onExplorer = await send(explorer, GRAPHIQL_ENDPOINT, '{ _ping }');

        expect((await onStorefront.json()).errors).toBeDefined();
        expect((await onExplorer.json()).errors).toBeUndefined();
    });

    test('applies the validation rules of the engine', async () => {
        const rejecting: ValidationRule = (context) => ({
            OperationDefinition: (node) => context.reportError(new GraphQLError('rule applied', { nodes: node })),
        });
        const { explorer } = setup({ rules: [rejecting] });

        const body = await (await send(explorer, GRAPHIQL_ENDPOINT, '{ _ping }')).json();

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

            const response = await send(explorer, GRAPHIQL_ENDPOINT, '{ _ping }', {
                origin: 'https://explorer.example.com',
            });

            expect(response.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(response.headers.get('access-control-allow-credentials')).toBeNull();
            expect(response.headers.get('vary')).toContain('Origin');
        });

        test('sends no CORS headers to an unlisted origin', async () => {
            const { explorer } = setup();

            const response = await send(explorer, GRAPHIQL_ENDPOINT, '{ _ping }', { origin: 'https://evil.example' });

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
        const response = await send(first, GRAPHIQL_ENDPOINT, '{ _ping }');

        expect(second).toBe(first);
        expect(response.status).toBe(200);
        expect(execute).toHaveBeenCalledOnce();
    });
});
