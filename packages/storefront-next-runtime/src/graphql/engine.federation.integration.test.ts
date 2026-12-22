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
 * Apollo Federation 2 with an engine as a subgraph. The SDK has no federation support of its own, so a test-only
 * `SchemaExtension` hand-rolls the subgraph contract the way a project would add it: `_service { sdl }`,
 * `_entities(representations)`, `_Any` and `_Entity`. The supergraph is composed with @theguild/federation-composition
 * and run by @graphql-tools/federation; the second subgraph extends `Product`. This pins that nothing in the schema
 * composer or the engine stands in the way. The transport is left out.
 */
import { getStitchedSchemaFromSupergraphSdl, type FederationSubschemaConfig } from '@graphql-tools/federation';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { composeServices } from '@theguild/federation-composition';
import {
    execute,
    experimentalExecuteIncrementally,
    GraphQLScalarType,
    parse,
    valueFromASTUntyped,
    type DocumentNode,
    type ExecutionResult,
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

const FEDERATION_LINK = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])';

/** What the subgraph contributes to the supergraph: the entity and the root field that reaches it. */
const SUBGRAPH_SDL = /* GraphQL */ `
    ${FEDERATION_LINK}
    type Query {
        product(id: ID!): Product
        pending: String
    }
    type Product @key(fields: "id") {
        id: ID!
        name: String
    }
`;

const REVIEWS_SDL = /* GraphQL */ `
    ${FEDERATION_LINK}
    type Review {
        rating: Int!
    }
    type Product @key(fields: "id") {
        id: ID!
        reviews: [Review!]!
    }
`;

const base: SchemaExtension<Services> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            pending: String
        }
        type Product {
            id: ID!
            name: String
        }
    `,
    resolvers: {
        Query: { product: (_root, { id }: { id: string }, services) => services.getProduct(id) },
    },
};

/** The subgraph contract, written the way a project adds it: `_service`, `_entities`, `_Any` and `_Entity`. */
const federationExtension: SchemaExtension<Services> = {
    name: 'federation-subgraph',
    typeDefs: /* GraphQL */ `
        scalar _Any
        type _Service {
            sdl: String!
        }
        union _Entity = Product
        extend type Query {
            _service: _Service!
            _entities(representations: [_Any!]!): [_Entity]!
        }
    `,
    resolvers: {
        _Any: new GraphQLScalarType({
            name: '_Any',
            coerceOutputValue: (value) => value,
            coerceInputValue: (value) => value,
            coerceInputLiteral: (ast) => valueFromASTUntyped(ast),
        }),
        _Entity: { __resolveType: (entity: { __typename: string }) => entity.__typename },
        Query: {
            _service: () => ({ sdl: SUBGRAPH_SDL }),
            _entities: (
                _root: unknown,
                { representations }: { representations: { __typename: string; id: string }[] },
                services
            ) =>
                Promise.all(
                    representations.map(async ({ __typename, id }) => ({
                        ...(await services.getProduct(id)),
                        __typename,
                    }))
                ),
        },
    },
};

const reviewsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
        scalar _Any
        union _Entity = Product
        type Review {
            rating: Int!
        }
        type Product {
            id: ID!
            reviews: [Review!]!
        }
        type Query {
            _entities(representations: [_Any!]!): [_Entity]!
        }
    `,
    resolvers: {
        _Entity: { __resolveType: () => 'Product' },
        Query: {
            _entities: (_root: unknown, { representations }: { representations: unknown[] }) => representations,
        },
        Product: { reviews: () => [{ rating: 5 }, { rating: 3 }] },
    },
});

/** The engine as a federation executor: one operation per delegated request. */
const engine = createEngine<Services>({ schema: composeSchema(base, [federationExtension]) });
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

/** Asks the subgraph for its SDL, as a federation gateway does at composition time. */
async function subgraphSdl() {
    const { data } = (await engineExecutor({ document: parse('{ _service { sdl } }') })) as {
        data: { _service: { sdl: string } };
    };
    return data._service.sdl;
}

async function composed() {
    return composeServices([
        { name: 'bff', url: 'http://bff/graphql', typeDefs: parse(await subgraphSdl()) },
        { name: 'reviews', url: 'http://reviews/graphql', typeDefs: parse(REVIEWS_SDL) },
    ]);
}

async function supergraph() {
    const { supergraphSdl, errors } = await composed();
    if (!supergraphSdl) throw new Error(`Composition failed: ${JSON.stringify(errors)}`);
    return getStitchedSchemaFromSupergraphSdl({
        supergraphSdl,
        onSubschemaConfig: (config) => {
            // The composer upper-cases subgraph names.
            config.executor = (
                config.name.toLowerCase() === 'bff'
                    ? engineExecutor
                    : ({ document, variables }: RemoteRequest) =>
                          execute({ schema: reviewsSchema, document, variableValues: variables })
            ) as Executor;
        },
    });
}

describe('the engine schema as a federation subgraph', () => {
    test('serves its subgraph SDL through _service', async () => {
        expect(await subgraphSdl()).toContain('type Product @key(fields: "id")');
    });

    test('resolves an entity reference through _entities', async () => {
        const result = await engineExecutor({
            document: parse(
                '{ _entities(representations: [{ __typename: "Product", id: "p9" }]) { ... on Product { id name } } }'
            ),
        });

        expect(result).toEqual({ data: { _entities: [{ id: 'p9', name: 'Product p9' }] } });
    });

    test('composes with a second subgraph that extends Product', async () => {
        const { errors, supergraphSdl } = await composed();

        expect(errors).toBeUndefined();
        expect(supergraphSdl).toContain('reviews: [Review!]!');
    });

    test('answers a gateway query that spans both subgraphs', async () => {
        const result = await experimentalExecuteIncrementally({
            schema: await supergraph(),
            document: parse('{ product(id: "p1") { id name reviews { rating } } }'),
        });

        expect(result).toEqual({
            data: { product: { id: 'p1', name: 'Product p1', reviews: [{ rating: 5 }, { rating: 3 }] } },
        });
    });

    test('carries a NOT_IMPLEMENTED error for a root field without a resolver next to the fields that resolve', async () => {
        const result = (await experimentalExecuteIncrementally({
            schema: await supergraph(),
            document: parse('{ product(id: "p1") { id } pending }'),
        })) as ExecutionResult;

        expect(result.data).toEqual({ product: { id: 'p1' }, pending: null });
        expect(result.errors?.map((error) => [error.message, error.path, error.extensions?.code])).toEqual([
            ['Query.pending is not implemented yet', ['pending'], 'NOT_IMPLEMENTED'],
        ]);
    });
});
