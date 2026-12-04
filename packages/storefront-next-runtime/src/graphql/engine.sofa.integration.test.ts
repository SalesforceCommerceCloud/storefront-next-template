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
 * SOFA (sofa-api) with an engine. SOFA turns a GraphQL schema into a REST API (queries as GET, mutations as POST) and
 * an OpenAPI document. It runs the operations it generates through a custom `execute`; here that is the engine, so the
 * engine's middleware, validation rules and per-operation context apply to every REST call. The router is called
 * through its `fetch`, so nothing touches the network. The SDK offers no SOFA support of its own;
 * this pins that nothing in the schema composer or the engine stands in its way, and where SOFA's own limits begin
 * (incremental delivery).
 */
import { getOperationAST, GraphQLError, Kind, print, visit, type DocumentNode, type ValidationRule } from 'graphql';
import { createSofa, createSofaRouter } from 'sofa-api';
import { describe, expect, test, vi } from 'vitest';
import { createEngine } from './engine';
import { composeSchema, type SchemaExtension } from './schema';
import type { Engine, OperationContext } from './types';

const BASE = 'http://localhost';
const JSON_HEADERS = { 'content-type': 'application/json' };

interface Services {
    getProduct: (id: string) => Promise<{ id: string; name: string; category: { id: string; parent: { id: string } } }>;
}

const getProduct = vi.fn((id: string) =>
    Promise.resolve({ id, name: `Product ${id}`, category: { id: 'c1', parent: { id: 'c0' } } })
);

const base: SchemaExtension<OperationContext<Services>> = {
    name: 'base',
    typeDefs: /* GraphQL */ `
        type Query {
            product(id: ID!): Product
            items: [Item!]!
            authorization: String
            failing: String
        }
        type Mutation {
            rename(id: ID!, name: String!): Product!
        }
        type Product {
            id: ID!
            name: String
            category: Category
        }
        type Category {
            id: ID!
            parent: Category
        }
        type Item {
            id: ID!
        }
    `,
    resolvers: {
        Query: {
            product: (_root, { id }: { id: string }, context) => context.getProduct(id),
            items: () => [{ id: '1' }, { id: '2' }, { id: '3' }],
            authorization: (_root, _args, context) => context.request.headers.get('authorization'),
            failing: () => {
                throw new Error('resolver failed');
            },
        },
        Mutation: {
            rename: async (_root, { id, name }: { id: string; name: string }, context) => ({
                ...(await context.getProduct(id)),
                name,
            }),
        },
    },
};

const schema = composeSchema(base);

type SofaOptions = Parameters<typeof createSofa>[0];

/** The engine as SOFA's `execute`: SOFA hands over the operation it generated, the engine runs it. */
const executeWith = (engine: Engine<Services>, transform: (document: DocumentNode) => DocumentNode = (d) => d) =>
    ((args: Parameters<NonNullable<SofaOptions['execute']>>[0]) =>
        engine.execute({
            ...args,
            document: transform(args.document),
            contextValue: args.contextValue as OperationContext<Services>,
        })) as NonNullable<SofaOptions['execute']>;

interface Part {
    data?: Record<string, unknown>;
    errors?: readonly GraphQLError[];
    pending?: Array<{ id: string; path: Array<string | number> }>;
    incremental?: Array<{
        id: string;
        subPath?: Array<string | number>;
        data?: object;
        items?: unknown[];
        errors?: readonly GraphQLError[];
    }>;
    completed?: Array<{ id: string; errors?: readonly GraphQLError[] }>;
}

/**
 * An `execute` for SOFA that waits for every part of an incremental result and answers the merged result. SOFA answers
 * one JSON body per request, so this is the only way an operation with @defer or @stream reaches a REST client; it
 * gains nothing in latency. `parts` counts the parts the engine delivered.
 */
const draining =
    (execute: NonNullable<SofaOptions['execute']>, delivered: { parts: number }): NonNullable<SofaOptions['execute']> =>
    async (args) => {
        const result = await execute(args);
        if (!(Symbol.asyncIterator in result)) return result;
        const merged: { data?: Record<string, unknown>; errors?: GraphQLError[] } = {};
        const paths = new Map<string, Array<string | number>>();
        for await (const part of result as AsyncIterable<Part>) {
            delivered.parts += 1;
            if (part.data) {
                merged.data = part.data;
            }
            const errors = [
                ...(part.errors ?? []),
                ...(part.incremental ?? []).flatMap((entry) => entry.errors ?? []),
                ...(part.completed ?? []).flatMap((entry) => entry.errors ?? []),
            ];
            if (errors.length) merged.errors = [...(merged.errors ?? []), ...errors];
            for (const { id, path } of part.pending ?? []) paths.set(id, path);
            for (const { id, subPath = [], data, items } of part.incremental ?? []) {
                const target = [...(paths.get(id) ?? []), ...subPath].reduce<unknown>(
                    (value, key) => (value as Record<string | number, unknown>)[key],
                    merged.data
                );
                if (items) (target as unknown[]).push(...items);
                else Object.assign(target as object, data);
            }
        }
        return merged;
    };

/** SOFA's per-request context: the services and the operation's own signal, as the HTTP adapter builds it. */
const contextOf = ({ request }: { request: Request }): OperationContext<Services> => {
    const controller = new AbortController();
    return { getProduct, request, signal: controller.signal, abort: (reason) => controller.abort(reason) };
};

const sofa = (
    engine: Engine<Services>,
    options: Partial<SofaOptions> & { transform?: (document: DocumentNode) => DocumentNode } = {}
) => {
    const { transform, ...rest } = options;
    return createSofaRouter(
        createSofa({
            schema: engine.schema,
            basePath: '/api',
            context: contextOf,
            execute: executeWith(engine, transform),
            ...rest,
        })
    );
};

const get = (router: ReturnType<typeof sofa>, path: string, headers?: Record<string, string>) =>
    router.fetch(`${BASE}/api${path}`, { headers });

const post = (router: ReturnType<typeof sofa>, path: string, body: unknown) =>
    router.fetch(`${BASE}/api${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });

/** Adds `directive` (with the integer `initialCount` argument, if given) to every field named `fieldName`. */
const withStream = (fieldName: string) => (document: DocumentNode) =>
    visit(document, {
        Field(node) {
            if (node.name.value !== fieldName) return undefined;
            return {
                ...node,
                directives: [
                    {
                        kind: Kind.DIRECTIVE,
                        name: { kind: Kind.NAME, value: 'stream' },
                        arguments: [
                            {
                                kind: Kind.ARGUMENT,
                                name: { kind: Kind.NAME, value: 'initialCount' },
                                value: { kind: Kind.INT, value: '1' },
                            },
                        ],
                    },
                ],
            };
        },
    });

/** Wraps the selection of every field named `fieldName` in an inline fragment marked `@defer`. */
const withDefer = (fieldName: string) => (document: DocumentNode) =>
    visit(document, {
        Field(node) {
            if (node.name.value !== fieldName || !node.selectionSet) return undefined;
            return {
                ...node,
                selectionSet: {
                    ...node.selectionSet,
                    selections: [
                        {
                            kind: Kind.INLINE_FRAGMENT,
                            directives: [{ kind: Kind.DIRECTIVE, name: { kind: Kind.NAME, value: 'defer' } }],
                            selectionSet: node.selectionSet,
                        },
                    ],
                },
            };
        },
    });

describe('queries as GET', () => {
    test('maps a query argument to a path parameter and answers the field value as JSON', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/product/p1');

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(await response.json()).toMatchObject({ id: 'p1', name: 'Product p1' });
        expect(getProduct).toHaveBeenCalledWith('p1');
    });

    test('answers a list field as a JSON array', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/items');

        expect(await response.json()).toEqual([{ id: '1' }, { id: '2' }, { id: '3' }]);
    });

    test('hands the request headers to the resolvers through the context', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/authorization', {
            authorization: 'Bearer client-token',
        });

        expect(await response.json()).toBe('Bearer client-token');
    });

    test('hands the server context given to `fetch` to the context option, as a route does with its router context', async () => {
        const engine = createEngine<Services>({ schema });
        const router = sofa(engine, {
            context: (serverContext) => {
                const { site } = serverContext as unknown as { site: string };
                return {
                    ...contextOf(serverContext as unknown as { request: Request }),
                    getProduct: (id: string) => getProduct(`${site}-${id}`),
                };
            },
        });

        const response = await router.fetch(new Request(`${BASE}/api/product/p1`), { site: 'RefArch' });

        expect(await response.json()).toMatchObject({ id: 'RefArch-p1' });
    });

    test('answers a resolver error with status 500 and the GraphQL errors', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/failing');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ errors: [{ message: 'resolver failed', path: ['failing'] }] });
    });
});

describe('mutations as POST', () => {
    test('maps the JSON body to the mutation arguments', async () => {
        const response = await post(sofa(createEngine<Services>({ schema })), '/rename', { id: 'p1', name: 'Renamed' });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ id: 'p1', name: 'Renamed' });
    });

    test('does not answer a GET on a mutation', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/rename');

        expect(response).toBeUndefined();
    });
});

describe('the engine behind SOFA', () => {
    test('runs the operation middleware for every REST call, with the operation SOFA generated', async () => {
        const seen: Array<{ name: string | undefined; type: string | undefined }> = [];
        const engine = createEngine<Services>({
            schema,
            middleware: {
                operation: [
                    async ({ document }, next) => {
                        const definition = getOperationAST(document);
                        seen.push({ name: definition?.name?.value, type: definition?.operation });
                        return next();
                    },
                ],
            },
        });
        const router = sofa(engine);

        await get(router, '/product/p1');
        await post(router, '/rename', { id: 'p1', name: 'Renamed' });

        expect(seen).toEqual([
            { name: 'product_query', type: 'query' },
            { name: 'rename_mutation', type: 'mutation' },
        ]);
    });

    test('answers an operation the engine rejects in its middleware with that error', async () => {
        const engine = createEngine<Services>({
            schema,
            middleware: {
                operation: [
                    () => {
                        throw new GraphQLError('maintenance');
                    },
                ],
            },
        });

        const response = await get(sofa(engine), '/items');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ errors: [{ message: 'maintenance' }] });
    });

    test('runs the field middleware on the resolvers', async () => {
        const fields: string[] = [];
        const engine = createEngine<Services>({
            schema,
            middleware: {
                field: [
                    (event, next) => {
                        fields.push(`${event.info.parentType.name}.${event.info.fieldName}`);
                        return next();
                    },
                ],
            },
        });

        await get(sofa(engine), '/product/p1');

        expect(fields).toContain('Query.product');
    });
});

describe('the depth limit', () => {
    /** SOFA limits how often a type repeats in the selection it generates (`Category.parent` is a `Category`). */
    const categoryOf = async (depthLimit?: number) => {
        const response = await get(
            sofa(createEngine<Services>({ schema }), depthLimit === undefined ? {} : { depthLimit }),
            '/product/p1'
        );
        return ((await response.json()) as { category?: unknown }).category;
    };

    test('selects a recursive type once, by default', async () => {
        expect(await categoryOf()).toEqual({ id: 'c1', parent: { id: 'c0' } });
    });

    test('selects it as often as depthLimit allows', async () => {
        expect(await categoryOf(3)).toEqual({ id: 'c1', parent: { id: 'c0', parent: null } });
    });
});

describe('the OpenAPI document', () => {
    test('lists the generated routes with their HTTP methods under the base path', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/openapi.json');
        const document = (await response.json()) as {
            servers: Array<{ url: string }>;
            paths: Record<string, Record<string, { operationId?: string }>>;
        };

        expect(response.status).toBe(200);
        expect(document.servers).toEqual([{ url: '/api' }]);
        expect(Object.keys(document.paths)).toEqual(
            expect.arrayContaining(['/product/{id}', '/items', '/authorization', '/failing', '/rename'])
        );
        expect(document.paths['/product/{id}']).toHaveProperty('get');
        expect(document.paths['/rename']).toHaveProperty('post');
    });
});

describe('the validation rules of the engine', () => {
    const forbidItems: ValidationRule = (context) => ({
        Field(node) {
            if (node.name.value === 'items') context.reportError(new GraphQLError('items is forbidden'));
        },
    });

    test('do not run: neither SOFA nor `engine.execute` validates the operation it executes', async () => {
        const router = sofa(createEngine<Services>({ schema, rules: [forbidItems] }));

        const response = await get(router, '/items');

        expect(response.status).toBe(200);
        expect(await response.json()).toHaveLength(3);
    });

    test('run when the execute option validates with `engine.validate` first', async () => {
        const engine = createEngine<Services>({ schema, rules: [forbidItems] });
        const execute = executeWith(engine);
        const router = sofa(engine, {
            execute: (args) => {
                const errors = engine.validate(args.document);
                return errors.length ? { errors } : execute(args);
            },
        });

        const response = await get(router, '/items');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ errors: [{ message: 'items is forbidden' }] });
    });
});

describe('incremental delivery (@defer, @stream)', () => {
    test('is never requested by SOFA: the operations it generates carry no @defer or @stream', async () => {
        const documents: string[] = [];
        const engine = createEngine<Services>({
            schema,
            middleware: {
                operation: [
                    ({ document }, next) => {
                        documents.push(print(document));
                        return next();
                    },
                ],
            },
        });
        const router = sofa(engine);

        await get(router, '/items');
        await get(router, '/product/p1');

        expect(documents).toHaveLength(2);
        for (const document of documents) expect(document).not.toMatch(/@defer|@stream/);
    });

    test('answers a whole list, as one JSON array, because nothing is streamed', async () => {
        const response = await get(sofa(createEngine<Services>({ schema })), '/items');

        expect(response.headers.get('content-type')).toContain('application/json');
        expect(await response.json()).toHaveLength(3);
    });

    test('fails with status 500 when the engine answers a @stream operation: SOFA reads only `data` and `errors`', async () => {
        const router = sofa(createEngine<Services>({ schema }), { transform: withStream('items') });

        const response = await get(router, '/items');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ errors: [{ code: 'ERR_INVALID_ARG_TYPE' }] });
    });

    test('fails with status 500 when the engine answers a @defer operation: SOFA reads only `data` and `errors`', async () => {
        const router = sofa(createEngine<Services>({ schema }), { transform: withDefer('product') });

        const response = await get(router, '/product/p1');

        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ errors: [{ code: 'ERR_INVALID_ARG_TYPE' }] });
    });

    describe('with an execute that waits for every part', () => {
        const drained = async (path: string, transform: (document: DocumentNode) => DocumentNode) => {
            const engine = createEngine<Services>({ schema });
            const delivered = { parts: 0 };
            const router = sofa(engine, { execute: draining(executeWith(engine, transform), delivered) });
            const response = await get(router, path);
            return { response, delivered, plain: await get(sofa(engine), path) };
        };

        test('answers a @stream list as the same JSON array as without @stream', async () => {
            const { response, delivered, plain } = await drained('/items', withStream('items'));

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(await plain.json());
            expect(delivered.parts).toBeGreaterThan(1);
        });

        test('answers a @defer fragment as the same JSON object as without @defer', async () => {
            const { response, delivered, plain } = await drained('/product/p1', withDefer('product'));

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(await plain.json());
            expect(delivered.parts).toBeGreaterThan(1);
        });
    });
});
