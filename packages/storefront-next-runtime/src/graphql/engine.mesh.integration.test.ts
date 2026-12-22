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
// @vitest-environment node
/**
 * GraphQL Mesh with an engine as a `graphql` source. The source's fetch answers GraphQL-over-HTTP requests with the
 * engine, so the source introspects the schema built with `composeSchema` and forwards operations to the engine without
 * touching the network. The SDK offers no Mesh support of its own; this pins that nothing in the schema composer or the
 * engine stands in its way.
 */
import GraphQLHandler from '@graphql-mesh/graphql';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import MergerBare from '@graphql-mesh/merger-bare';
import { getMesh, type MeshInstance } from '@graphql-mesh/runtime';
import { InMemoryStoreStorageAdapter, MeshStore } from '@graphql-mesh/store';
import { DefaultLogger, PubSub } from '@graphql-mesh/utils';
import { buildSchema, parse, printSchema } from 'graphql';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';

const ENDPOINT = 'http://localhost/api/graphql';

interface Services {
    getProduct: (id: string) => Promise<{ id: string; name: string }>;
}

const getProduct = vi.fn((id: string) => Promise.resolve({ id, name: `Product ${id}` }));

const base: SchemaExtension<Services> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            alphaItem: AlphaItem
        }
        type Product {
            id: ID!
            name: String
        }
        type AlphaItem {
            id: ID!
            tag: String
        }
    `,
    resolvers: {
        Query: {
            product: (_root, { id }: { id: string }, services) => services.getProduct(id),
            alphaItem: () => ({ id: 'a1', tag: 'alpha:a1' }),
        },
    },
};

/** The engine as an HTTP endpoint: a GraphQL-over-HTTP request in, the JSON result out. The transport is left out. */
const engine = createEngine<Services>({ schema: composeSchema(base) });
const engineFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { query, variables, operationName } = (await new Request(input, init).json()) as {
        query: string;
        variables?: Record<string, unknown>;
        operationName?: string;
    };
    const controller = new AbortController();
    const result = await engine.executeIncrementally({
        schema: engine.schema,
        document: parse(query),
        variableValues: variables,
        operationName,
        contextValue: {
            getProduct,
            request: new Request(ENDPOINT),
            signal: controller.signal,
            abort: (reason) => controller.abort(reason),
        },
    });
    return Response.json(result);
}) as typeof fetch;

describe('GraphQL Mesh over the engine', () => {
    let mesh: MeshInstance;

    beforeAll(async () => {
        const cache = new InMemoryLRUCache();
        const pubsub = new PubSub();
        const logger = new DefaultLogger('engine-mesh');
        const store = new MeshStore('engine-mesh', new InMemoryStoreStorageAdapter(), {
            readonly: false,
            validate: false,
        });
        const handler = new GraphQLHandler({
            name: 'engine',
            config: { endpoint: ENDPOINT },
            baseDir: process.cwd(),
            cache,
            pubsub,
            store,
            logger,
            importFn: (moduleId: string) => import(/* @vite-ignore */ moduleId),
        });
        const source = await handler.getMeshSource({ fetchFn: engineFetch });
        mesh = await getMesh({
            sources: [{ name: 'engine', handler: { getMeshSource: () => Promise.resolve(source) } }],
            transforms: [],
            additionalTypeDefs: [],
            additionalResolvers: [],
            cache,
            pubsub,
            merger: new MergerBare({ cache, pubsub, logger, store: store.child('merger') }),
            logger,
            fetchFn: engineFetch,
        });
    });

    afterAll(() => {
        mesh.destroy();
    });

    test('executes a query against the engine source', async () => {
        const result = await mesh.execute('{ alphaItem { id tag } }', {});

        expect(result).toEqual({ data: { alphaItem: { id: 'a1', tag: 'alpha:a1' } } });
    });

    test('passes variables through', async () => {
        const result = await mesh.execute('query ($id: ID!) { product(id: $id) { id name } }', { id: 'p1' });

        expect(result).toEqual({ data: { product: { id: 'p1', name: 'Product p1' } } });
        expect(getProduct).toHaveBeenCalledWith('p1');
    });

    test('exposes the engine schema', () => {
        const fields = Object.keys(mesh.schema.getQueryType()?.getFields() ?? {});

        expect(fields).toEqual(expect.arrayContaining(['alphaItem', 'product']));
        expect(() => buildSchema(printSchema(mesh.schema))).not.toThrow();
    });
});
