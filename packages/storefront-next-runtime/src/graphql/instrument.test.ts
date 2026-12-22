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
 * Field instrumentation tests: event contents, depth with lists, call order per request context, default resolvers,
 * introspection exemption, value pass-through (sync stays sync) and the field counter.
 */
import { experimentalExecuteIncrementally as execute, getIntrospectionQuery, parse, type GraphQLSchema } from 'graphql';
import { describe, expect, test } from 'vitest';
import { instrumentSchema } from './instrument';
import { composeSchema } from './schema';
import type { FieldEvent, FieldMiddleware } from './types';

const schema = composeSchema({
    typeDefs: /* GraphQL */ `
        type Query {
            list: [Item!]!
            plain: Item
        }
        type Mutation {
            save: Boolean
        }
        type Item {
            name: String
            child: Item
        }
    `,
    resolvers: {
        Query: { list: () => [{ name: 'a' }, { name: 'b' }], plain: () => ({ name: 'p' }) },
        Mutation: { save: () => true },
        Item: { child: () => ({ name: 'c' }) },
    },
});

/** Runs `source` with a middleware that reports each event to `observe` and calls through. */
async function run(
    source: string,
    observe: (event: FieldEvent) => void,
    target: GraphQLSchema = schema,
    variableValues?: Record<string, unknown>
) {
    const context = {};
    const result = await execute({
        schema: instrumentSchema(target, [
            (event, next) => {
                observe(event);
                return next();
            },
        ]),
        document: parse(source),
        variableValues,
        contextValue: context,
    });
    return { result, context };
}

describe('instrumentSchema', () => {
    test('reports coordinate, operation and a path that includes list indexes', async () => {
        const events: FieldEvent[] = [];

        await run('{ list { name } }', (event) => events.push(event));

        const name = events.filter((event) => event.coordinate === 'Item.name');
        expect(name).toHaveLength(2);
        expect(name.map((event) => event.operation.type)).toEqual(['query', 'query']);
        expect(name.map((event) => event.path.key)).toEqual(['name', 'name']);
        expect(name.map((event) => event.path.prev?.key)).toEqual([0, 1]);
    });

    test('reports the coerced arguments, the parent value and the resolve info of the call', async () => {
        const withArguments = composeSchema({
            typeDefs: /* GraphQL */ `
                type Query {
                    item(id: ID!, size: Int = 10): Item
                }
                type Item {
                    name: String
                }
            `,
            resolvers: { Query: { item: () => ({ name: 'x' }) } },
        });
        const events: FieldEvent[] = [];

        await run('query Q($id: ID!) { item(id: $id) { name } }', (event) => events.push(event), withArguments, {
            id: '7',
        });

        const root = events.find((event) => event.coordinate === 'Query.item');
        expect(root?.args).toEqual({ id: '7', size: 10 });
        expect(root?.source).toBeUndefined();
        expect(root?.info.fieldName).toBe('item');
        expect(root?.info.returnType.toString()).toBe('Item');
        const child = events.find((event) => event.coordinate === 'Item.name');
        expect(child?.args).toEqual({});
        expect(child?.source).toEqual({ name: 'x' });
    });

    test('does not count list indexes in the depth', async () => {
        const depths: [string, number][] = [];

        await run('{ list { name } plain { child { name } } }', ({ coordinate, depth }) =>
            depths.push([coordinate, depth])
        );

        expect(depths.filter(([coordinate]) => coordinate === 'Item.name').map(([, depth]) => depth)).toEqual(
            expect.arrayContaining([2, 3])
        );
        expect(Math.max(...depths.map(([, depth]) => depth))).toBe(3);
        expect(depths).toContainEqual(['Item.child', 2]);
    });

    test('numbers resolver calls per request context starting at 1', async () => {
        const first: number[] = [];
        const second: number[] = [];
        const instrumented = (sink: number[]) =>
            instrumentSchema(schema, [
                (event, next) => {
                    sink.push(event.sequence);
                    return next();
                },
            ]);

        for (const [sink, context] of [
            [first, {}],
            [second, {}],
        ] as const) {
            await execute({ schema: instrumented(sink), document: parse('{ plain { name } }'), contextValue: context });
        }

        expect(first).toEqual([1, 2]);
        expect(second).toEqual([1, 2]);
    });

    test('shares one handle per request context with its name and type', async () => {
        const handles = new Set<unknown>();
        const types: string[] = [];

        await run('mutation Save { save }', ({ operation }) => {
            handles.add(operation);
            types.push(`${operation.name}:${operation.type}`);
        });

        expect(handles.size).toBe(1);
        expect(types).toEqual(['Save:mutation']);
    });

    test('keeps the original resolver and the default resolver working', async () => {
        const { result } = await run('{ plain { name } list { name } }', () => undefined);

        expect(result).toEqual({ data: { plain: { name: 'p' }, list: [{ name: 'a' }, { name: 'b' }] } });
    });

    test('hands the request context to the middleware', async () => {
        let seen: unknown;

        const { context } = await run('{ plain { name } }', (event) => {
            seen = event.context;
        });

        expect(seen).toBe(context);
    });

    test('a throwing middleware fails only that field and the resolver does not run', async () => {
        let resolved = false;
        const counting = composeSchema({
            typeDefs: 'type Query { a: Int b: Int }',
            resolvers: {
                Query: {
                    a: () => {
                        resolved = true;
                        return 1;
                    },
                    b: () => 2,
                },
            },
        });

        const { result } = await run(
            '{ a b }',
            ({ coordinate }) => {
                if (coordinate === 'Query.a') throw new Error('blocked');
            },
            counting
        );

        expect(resolved).toBe(false);
        expect(result).toMatchObject({ data: { a: null, b: 2 }, errors: [{ message: 'blocked' }] });
    });

    test('does not instrument introspection fields', async () => {
        const coordinates: string[] = [];

        const { result } = await run(getIntrospectionQuery(), ({ coordinate }) => coordinates.push(coordinate));

        expect(result).toHaveProperty('data.__schema');
        expect(coordinates.filter((coordinate) => coordinate.startsWith('__'))).toEqual([]);
    });

    test('passes the resolver value through: a synchronous resolver stays synchronous', () => {
        const instrumented = instrumentSchema(schema, [(_event, next) => next()]);
        const field = instrumented.getMutationType()?.getFields().save;
        const info = { operation: { operation: 'mutation' }, path: { prev: undefined, key: 'save' } } as never;

        expect(field?.resolve?.({}, {}, {}, info)).toBe(true);
    });

    test('hands the rejection of a Promise to the executor', async () => {
        const failing = composeSchema({
            typeDefs: 'type Query { slow: Int fine: Int }',
            resolvers: { Query: { slow: () => Promise.reject(new Error('late')), fine: () => Promise.resolve(1) } },
        });
        let handle: FieldEvent['operation'] | undefined;
        const middleware: FieldMiddleware = ({ operation }, next) => {
            handle = operation;
            return next();
        };

        const result = await execute({
            schema: instrumentSchema(failing, [middleware]),
            document: parse('{ slow fine }'),
            contextValue: {},
        });

        expect(result).toMatchObject({ data: { slow: null, fine: 1 }, errors: [{ message: 'late' }] });
        expect(handle?.fieldCount).toBe(2);
    });

    test('hands a synchronous throw to the executor unless the middleware recovers it', async () => {
        const failing = composeSchema({
            typeDefs: 'type Query { boom: Int safe: Int }',
            resolvers: {
                Query: {
                    boom: () => {
                        throw new Error('sync');
                    },
                    safe: () => {
                        throw new Error('swallowed');
                    },
                },
            },
        });
        let handle: FieldEvent['operation'] | undefined;

        const result = await execute({
            schema: instrumentSchema(failing, [
                ({ operation, coordinate }, next) => {
                    handle = operation;
                    if (coordinate !== 'Query.safe') return next();
                    try {
                        return next();
                    } catch {
                        return 0;
                    }
                },
            ]),
            document: parse('{ boom safe }'),
            contextValue: {},
        });

        expect(result).toMatchObject({ data: { boom: null, safe: 0 }, errors: [{ message: 'sync' }] });
        expect(handle?.fieldCount).toBe(2);
    });
});
