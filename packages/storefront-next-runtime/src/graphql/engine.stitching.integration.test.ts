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
 * Schema stitching (@graphql-tools/stitch) with an engine as a remote subschema: a schema built with `composeSchema` and
 * run by `createEngine` is introspected and executed through an in-process executor, and a second, local subschema is
 * merged next to it, including a `Product` that both contribute fields to. The SDK offers no stitching of its own; this
 * pins that nothing in the schema composer or the engine stands in its way. The transport is left out.
 */
import type { FederationSubschemaConfig } from '@graphql-tools/federation';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '@graphql-tools/stitch';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';
import {
    buildClientSchema,
    buildSchema,
    execute,
    experimentalExecuteIncrementally,
    getIntrospectionQuery,
    parse,
    printSchema,
    type DocumentNode,
    type ExecutionResult,
    type GraphQLSchema,
    type IntrospectionQuery,
} from 'graphql';
import { describe, expect, test, vi } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';

type Executor = NonNullable<FederationSubschemaConfig['executor']>;

interface RemoteRequest {
    document: DocumentNode;
    variables?: Record<string, unknown>;
}

interface Services {
    getProduct: (id: string) => Promise<{ id: string; name: string }>;
}

const getProduct = vi.fn((id: string) => Promise.resolve({ id, name: `Product ${id}` }));

/** The schema under test: a root field of its own and an entity that the second subschema extends. */
const base: SchemaExtension<Services> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            alphaItem: AlphaItem
            pendingItem: AlphaItem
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

/** The engine as a stitching executor: one operation per delegated request. */
const engine = createEngine<Services>({ schema: composeSchema(base) });
const engineExecutor = async ({ document, variables }: RemoteRequest) => {
    const controller = new AbortController();
    return (await engine.executeIncrementally({
        schema: engine.schema,
        document,
        variableValues: variables,
        contextValue: {
            getProduct,
            request: new Request('http://localhost/api/graphql'),
            signal: controller.signal,
            abort: (reason) => controller.abort(reason),
        },
    })) as ExecutionResult;
};

const { allStitchingDirectivesTypeDefs, stitchingDirectivesTransformer } = stitchingDirectives();
const reviewsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
        ${allStitchingDirectivesTypeDefs}
        type Review {
            rating: Int!
        }
        type Product @key(selectionSet: "{ id }") {
            id: ID!
            reviews: [Review!]!
        }
        type Query {
            greeting: String!
            reviewedProduct(id: ID!): Product @merge(keyField: "id")
        }
    `,
    resolvers: {
        Query: {
            greeting: () => 'hello from the second subschema',
            reviewedProduct: (_root: unknown, { id }: { id: string }) => ({ id }),
        },
        Product: { reviews: () => [{ rating: 5 }, { rating: 4 }] },
    },
});

async function stitched() {
    const { data } = await engineExecutor({ document: parse(getIntrospectionQuery()) });
    return stitchSchemas({
        subschemaConfigTransforms: [stitchingDirectivesTransformer],
        subschemas: [
            {
                schema: buildClientSchema(data as unknown as IntrospectionQuery),
                executor: engineExecutor as Executor,
                merge: { Product: { selectionSet: '{ id }', fieldName: 'product', args: ({ id }) => ({ id }) } },
            },
            {
                schema: reviewsSchema,
                executor: (({ document, variables }: RemoteRequest) =>
                    execute({ schema: reviewsSchema, document, variableValues: variables })) as Executor,
            },
        ],
    });
}

/** The composed schema declares `@defer` and `@stream`, which graphql 17 only runs through the incremental entry point. */
const run = (schema: GraphQLSchema, source: string) =>
    experimentalExecuteIncrementally({ schema, document: parse(source) });

describe('stitching the engine schema with a second subschema', () => {
    test('serves root fields of both subschemas in one operation', async () => {
        const result = await run(await stitched(), '{ alphaItem { id tag } greeting }');

        expect(result).toEqual({
            data: { alphaItem: { id: 'a1', tag: 'alpha:a1' }, greeting: 'hello from the second subschema' },
        });
    });

    test('merges a type across subschemas', async () => {
        const result = await run(await stitched(), '{ product(id: "p1") { id name reviews { rating } } }');

        expect(result).toEqual({
            data: { product: { id: 'p1', name: 'Product p1', reviews: [{ rating: 5 }, { rating: 4 }] } },
        });
        expect(getProduct).toHaveBeenCalledWith('p1');
    });

    test('carries a NOT_IMPLEMENTED error for a root field without a resolver next to the fields that resolve', async () => {
        const result = (await run(
            await stitched(),
            '{ alphaItem { id } greeting pendingItem { id } }'
        )) as ExecutionResult;

        expect(result.data).toEqual({
            alphaItem: { id: 'a1' },
            greeting: 'hello from the second subschema',
            pendingItem: null,
        });
        expect(result.errors?.map((error) => [error.message, error.path, error.extensions?.code])).toEqual([
            ['Query.pendingItem is not implemented yet', ['pendingItem'], 'NOT_IMPLEMENTED'],
        ]);
    });

    test('exports SDL that builds again', async () => {
        const sdl = printSchema(await stitched());

        expect(() => buildSchema(sdl)).not.toThrow();
        expect(sdl).toContain('reviews: [Review!]!');
        expect(sdl).toContain('alphaItem: AlphaItem');
    });
});
