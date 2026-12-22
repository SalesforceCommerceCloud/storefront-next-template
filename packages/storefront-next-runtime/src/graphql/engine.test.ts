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
 * Engine tests: validation rules, the shapes `execute` returns, and operation and field middleware (order, short-circuit,
 * error mapping, abort, live handle values and the no-engine fallback).
 */
import { describe, expect, test, vi } from 'vitest';
import { buildSchema, experimentalExecuteIncrementally, GraphQLError, parse, type ExecutionResult } from 'graphql';
import { createEngine } from './engine';
import { composeSchema } from './schema';
import type { EngineOptions, FieldMiddleware, OperationContext, OperationHandle, OperationMiddleware } from './types';

const schema = composeSchema({
    typeDefs: /* GraphQL */ `
        type Query {
            hello: String
            items: [Int!]!
            fail: String
        }
    `,
    resolvers: {
        Query: {
            hello: () => 'world',
            items: () => [1, 2, 3],
            fail: () => {
                throw new Error('nope');
            },
        },
    },
});

const services = { tag: 'svc' };
const engine = (options: Partial<EngineOptions<typeof services>> = {}) =>
    createEngine<typeof services>({ schema, ...options });
const contextFor = (request: Request) => {
    const controller = new AbortController();
    return {
        ...services,
        request,
        signal: AbortSignal.any([request.signal, controller.signal]),
        abort: (reason?: unknown) => controller.abort(reason),
    };
};

describe('subscriptions', () => {
    test('are not supported: a schema with a subscription root type fails at creation', () => {
        const withSubscription = buildSchema('type Query { a: Int } type Subscription { tick: Int }');

        expect(() => createEngine({ schema: withSubscription })).toThrow(/Subscription\.tick/);
    });

    test('are accepted for a schema composed with subscriptions: true', () => {
        const allowed = composeSchema(
            { typeDefs: 'type Query { a: Int } type Subscription { tick: Int }', resolvers: { Query: { a: () => 1 } } },
            [],
            { subscriptions: true }
        );

        expect(() => createEngine({ schema: allowed })).not.toThrow();
    });
});

describe('validate', () => {
    const document = parse('{ hello }');

    test('applies the specified rules', () => {
        expect(engine().validate(parse('{ nope }'))).toHaveLength(1);
        expect(engine().validate(document)).toEqual([]);
    });

    test('applies additional rules', () => {
        const rule = (context: { reportError: (error: GraphQLError) => void }) => ({
            Field: () => context.reportError(new GraphQLError('custom')),
        });
        const withRule = engine({ rules: [rule as never] });

        expect(withRule.rules).toHaveLength(1);
        expect(withRule.validate(document).map((error) => error.message)).toEqual(['custom']);
    });
});

describe('execute', () => {
    const run = (source: string, e = engine(), operationName?: string) =>
        e.execute({
            schema: e.schema,
            document: parse(source),
            operationName,
            contextValue: contextFor(new Request('http://localhost/')),
        });

    test('returns a plain result for a plain operation', async () => {
        expect(await run('{ hello }')).toEqual({ data: { hello: 'world' } });
    });

    test('returns one async iterable for an incremental operation', async () => {
        const result = await run('{ items @stream(initialCount: 1) }');
        const parts: unknown[] = [];

        for await (const part of result as AsyncIterable<unknown>) parts.push(part);

        expect(parts.length).toBeGreaterThan(1);
        expect(parts[0]).toMatchObject({ data: { items: [1] } });
    });

    test('executeIncrementally exposes the initial and subsequent results', async () => {
        const e = engine();
        const result = await e.executeIncrementally({
            schema: e.schema,
            document: parse('{ items @stream(initialCount: 1) }'),
            contextValue: contextFor(new Request('http://localhost/')),
        });

        expect(result).toHaveProperty('initialResult');
    });
});

describe('abort during incremental delivery', () => {
    const slow = composeSchema({
        typeDefs: /* GraphQL */ `
            type Query {
                fast: String
                slow: String
            }
        `,
        resolvers: {
            Query: {
                fast: () => 'now',
                slow: (
                    _root: unknown,
                    _args: unknown,
                    context: { signal: AbortSignal; seen: (reason: unknown) => void }
                ) =>
                    new Promise((_resolve, reject) =>
                        context.signal.addEventListener('abort', () => {
                            context.seen(context.signal.reason);
                            reject(context.signal.reason);
                        })
                    ),
            },
        },
    });

    test('stops a @defer fragment that is still running and ends the stream', async () => {
        const seen = vi.fn();
        const page = new AbortController();
        const e = createEngine<{ seen: typeof seen }>({ schema: slow });
        const context = { ...contextFor(new Request('http://localhost/', { signal: page.signal })), seen };

        const result = await e.execute({
            schema: e.schema,
            document: parse('{ fast ... @defer { slow } }'),
            contextValue: context,
        });
        expect('next' in result || Symbol.asyncIterator in result).toBe(true);
        const parts = (result as AsyncGenerator<any>)[Symbol.asyncIterator]();
        const initial = await parts.next();
        expect(initial.value.data).toEqual({ fast: 'now' });

        const pending = parts.next();
        await new Promise((resolve) => setTimeout(resolve, 10));
        page.abort(new Error('client left'));
        const rest: unknown[] = [];
        try {
            const first = await pending;
            if (!first.done) rest.push(first.value);
            for await (const part of { [Symbol.asyncIterator]: () => parts }) rest.push(part);
        } catch {
            // The stream may end by rejecting with the abort reason.
        }

        expect(seen).toHaveBeenCalledWith(expect.objectContaining({ message: 'client left' }));
        expect(JSON.stringify(rest)).not.toContain('"slow":"');
    });
});

const run = (
    source: string,
    e = engine(),
    options: { operationName?: string; variables?: Record<string, unknown> } = {}
) =>
    e.executeIncrementally({
        schema: e.schema,
        document: parse(source),
        operationName: options.operationName,
        variableValues: options.variables,
        contextValue: contextFor(new Request('http://localhost/')),
    });

describe('operation middleware', () => {
    test('hands over the handle, document, variables and context', async () => {
        let seen: any;
        const context = contextFor(new Request('http://localhost/'));
        const e = engine({
            middleware: {
                operation: [
                    (event, next) => {
                        seen = event;
                        return next();
                    },
                ],
            },
        });
        const document = parse('query Named($x: Int) { hello }');

        await e.executeIncrementally({
            schema: e.schema,
            document,
            operationName: 'Named',
            variableValues: { x: 1 },
            contextValue: context,
        });

        expect(seen.operation).toMatchObject({ name: 'Named', type: 'query', fieldCount: 0, errors: [] });
        expect(seen.operation.signal).toBe(context.signal);
        expect(seen.document).toBe(document);
        expect(seen.variables).toEqual({ x: 1 });
        expect(seen.context).toBe(context);
    });

    test('reports no variables when none are given and an anonymous operation has no name', async () => {
        const seen: [string | undefined, unknown][] = [];
        const e = engine({
            middleware: {
                operation: [
                    (event, next) => {
                        seen.push([event.operation.name, event.variables]);
                        return next();
                    },
                ],
            },
        });

        await run('{ hello }', e);

        expect(seen).toEqual([[undefined, undefined]]);
    });

    test('reports the type of a document without an operation as a query', async () => {
        let type: string | undefined;
        const e = engine({
            middleware: {
                operation: [
                    (event, next) => {
                        type = event.operation.type;
                        return next();
                    },
                ],
            },
        });

        const result = await run('fragment F on Query { hello }', e);

        expect(type).toBe('query');
        expect(result).toMatchObject({ errors: expect.any(Array) });
    });

    test('runs the first middleware outermost', async () => {
        const order: string[] = [];
        const tag =
            (name: string): OperationMiddleware<OperationContext<typeof services>> =>
            async (_event, next) => {
                order.push(`${name} in`);
                const result = await next();
                order.push(`${name} out`);
                return result;
            };

        const result = await run('{ hello }', engine({ middleware: { operation: [tag('a'), tag('b')] } }));

        expect(order).toEqual(['a in', 'b in', 'b out', 'a out']);
        expect(result).toEqual({ data: { hello: 'world' } });
    });

    test('a middleware can answer without calling next', async () => {
        const hello = vi.fn(() => 'world');
        const guarded = composeSchema({
            typeDefs: 'type Query { hello: String }',
            resolvers: { Query: { hello } },
        });

        const result = await run(
            '{ hello }',
            engine({
                schema: guarded,
                middleware: { operation: [() => Promise.resolve({ data: { hello: 'cached' } })] },
            })
        );

        expect(result).toEqual({ data: { hello: 'cached' } });
        expect(hello).not.toHaveBeenCalled();
    });

    test('logs duration and errors of the result with try/finally', async () => {
        const logs: unknown[] = [];
        const e = engine({
            middleware: {
                operation: [
                    async (event, next) => {
                        try {
                            return await next();
                        } finally {
                            logs.push([event.operation.name, performance.now() - event.operation.startedAt]);
                        }
                    },
                ],
            },
        });

        await run('query Named { fail }', e, { operationName: 'Named' });

        expect(logs).toEqual([['Named', expect.any(Number)]]);
    });

    test('next resolves with the initial result of an incremental operation', async () => {
        let result: unknown;
        const e = engine({
            middleware: {
                operation: [
                    async (_event, next) => {
                        result = await next();
                        return result as never;
                    },
                ],
            },
        });

        await run('{ items @stream(initialCount: 1) }', e);

        expect(result).toHaveProperty('initialResult');
    });

    test('a thrown GraphQLError becomes the result and nothing executes', async () => {
        const hello = vi.fn(() => 'world');
        const guarded = composeSchema({
            typeDefs: 'type Query { hello: String }',
            resolvers: { Query: { hello } },
        });
        const error = new GraphQLError('no', { extensions: { code: 'FORBIDDEN' } });
        const e = engine({
            schema: guarded,
            middleware: {
                operation: [() => Promise.reject(error)],
            },
        });

        const result = await run('{ hello }', e);
        const delivery = await e.execute({
            schema: e.schema,
            document: parse('{ hello }'),
            contextValue: contextFor(new Request('http://localhost/')),
        });

        expect(result).toEqual({ errors: [error] });
        expect(delivery).toEqual({ errors: [error] });
        expect(hello).not.toHaveBeenCalled();
    });

    test('rethrows any other error unchanged', async () => {
        const failure = new Error('bug');
        const e = engine({
            middleware: {
                operation: [() => Promise.reject(failure)],
            },
        });

        await expect(run('{ hello }', e)).rejects.toBe(failure);
    });
});

describe('field middleware', () => {
    const nested = composeSchema({
        typeDefs: 'type Query { a: A } type A { b: B n: Int } type B { c: Int }',
        resolvers: { Query: { a: () => ({ b: {}, n: 1 }) }, B: { c: () => 2 } },
    });

    test('reports coordinate, depth, call order and the shared handle of every resolver call', async () => {
        const events: [string, number, number][] = [];
        const handles = new Set<OperationHandle>();
        const e = engine({
            schema: nested,
            middleware: {
                field: [
                    ({ coordinate, depth, sequence, operation }, next) => {
                        events.push([coordinate, depth, sequence]);
                        handles.add(operation);
                        return next();
                    },
                ],
            },
        });

        await run('{ a { b { c } n } }', e);

        expect(events).toEqual([
            ['Query.a', 1, 1],
            ['A.b', 2, 2],
            ['B.c', 3, 3],
            ['A.n', 2, 4],
        ]);
        expect(handles.size).toBe(1);
    });

    test('runs the first middleware outermost', async () => {
        const order: string[] = [];
        const tag =
            (name: string): FieldMiddleware<OperationContext<typeof services>> =>
            (_event, next) => {
                order.push(`${name} in`);
                const value = next();
                order.push(`${name} out`);
                return value;
            };

        const result = await run('{ hello }', engine({ middleware: { field: [tag('a'), tag('b')] } }));

        expect(order).toEqual(['a in', 'b in', 'b out', 'a out']);
        expect(result).toEqual({ data: { hello: 'world' } });
    });

    test('passes a root field no source resolves through the field middleware, failing with NOT_IMPLEMENTED', async () => {
        const seen: string[] = [];
        const unresolved = composeSchema({ typeDefs: 'type Query { pending: String }' });
        const e = createEngine<typeof services>({
            schema: unresolved,
            middleware: {
                field: [
                    (event, next) => {
                        seen.push(`${event.info.parentType.name}.${event.info.fieldName}`);
                        return next();
                    },
                ],
            },
        });

        const result = (await run('{ pending }', e)) as ExecutionResult;

        expect(seen).toEqual(['Query.pending']);
        expect(result.errors?.map((error) => [error.message, error.extensions?.code])).toEqual([
            ['Query.pending is not implemented yet', 'NOT_IMPLEMENTED'],
        ]);
    });

    test('reads the operation duration live at each resolver', async () => {
        const slow = composeSchema({
            typeDefs: 'type Query { first: First } type First { n: Int }',
            resolvers: {
                Query: { first: () => new Promise((resolve) => setTimeout(() => resolve({ n: 1 }), 30)) },
                First: { n: () => 1 },
            },
        });
        const seen: number[] = [];
        const e = engine({
            schema: slow,
            middleware: {
                field: [
                    ({ operation }, next) => {
                        seen.push(performance.now() - operation.startedAt);
                        return next();
                    },
                ],
            },
        });

        await run('{ first { n } }', e);

        expect(seen).toHaveLength(2);
        expect(seen[0]).toBeLessThan(25);
        expect(seen[1]).toBeGreaterThanOrEqual(25);
    });

    test('a throw fails only that field while its siblings run', async () => {
        const e = engine({
            middleware: {
                field: [
                    ({ coordinate }, next) => {
                        if (coordinate === 'Query.hello') throw new Error('blocked');
                        return next();
                    },
                ],
            },
        });

        const result = await run('{ hello items }', e);

        expect(result).toMatchObject({ data: { hello: null, items: [1, 2, 3] }, errors: [{ message: 'blocked' }] });
    });

    test('the handle reads live values before and after next', async () => {
        const seen: Record<string, number>[] = [];
        const e = engine({
            middleware: {
                operation: [
                    async (event, next) => {
                        const { fieldCount, errors } = event.operation;
                        seen.push({ fieldCount, errors: errors.length, startedAt: event.operation.startedAt });
                        const result = await next();
                        seen.push({
                            fieldCount: event.operation.fieldCount,
                            errors: event.operation.errors.length,
                            startedAt: event.operation.startedAt,
                        });
                        return result;
                    },
                ],
                field: [(_event, next) => next()],
            },
        });

        await run('{ hello fail }', e);

        expect(seen[0]).toMatchObject({ fieldCount: 0, errors: 0 });
        expect(seen[1]).toMatchObject({ fieldCount: 2, errors: 1 });
        expect(seen[1]?.startedAt).toBe(seen[0]?.startedAt);
    });

    test('leaves the schema untouched without field middleware', () => {
        expect(engine().schema).toBe(schema);
        expect(engine({ middleware: { operation: [], field: [] } }).schema).toBe(schema);
        expect(engine({ middleware: { field: [(_event, next) => next()] } }).schema).not.toBe(schema);
    });
});

describe('operation.abort', () => {
    const budget = composeSchema({
        typeDefs: 'type Query { watch: String stop: String after: String }',
        resolvers: {
            Query: {
                watch: (
                    _root: unknown,
                    _args: unknown,
                    context: { signal: AbortSignal; seen: (aborted: boolean) => void }
                ) =>
                    new Promise((_resolve, reject) =>
                        context.signal.addEventListener('abort', () => {
                            context.seen(context.signal.aborted);
                            reject(context.signal.reason);
                        })
                    ),
                stop: () => 'stop',
                after: () => 'after',
            },
        },
    });

    const abortAtStop = (reason: unknown) =>
        createEngine<{ seen: (aborted: boolean) => void }>({
            schema: budget,
            middleware: {
                field: [
                    ({ coordinate, operation }, next) => {
                        if (coordinate === 'Query.stop') operation.abort(reason);
                        return next();
                    },
                ],
            },
        });

    const runAbort = async (reason: unknown) => {
        const seen = vi.fn();
        const e = abortAtStop(reason);
        const result = await e.executeIncrementally({
            schema: e.schema,
            document: parse('{ watch stop after }'),
            contextValue: { ...contextFor(new Request('http://localhost/')), seen },
        });
        return { result, seen };
    };

    test('ends the whole operation with a GraphQLError reason as the result error', async () => {
        const reason = new GraphQLError('over budget', { extensions: { code: 'BUDGET' } });

        const { result, seen } = await runAbort(reason);

        expect(result).toEqual({ errors: [reason] });
        expect(seen).toHaveBeenCalledWith(true);
    });

    test('wraps an Error reason in a GraphQLError that keeps it as the cause', async () => {
        const reason = new Error('stop it');

        const { result } = await runAbort(reason);

        expect(result).toMatchObject({ errors: [{ message: 'stop it', cause: reason }] });
        expect(result).not.toHaveProperty('data');
    });

    test('wraps a non-Error reason', async () => {
        const { result } = await runAbort('plain reason');

        expect(result).toMatchObject({ errors: [{ message: 'plain reason' }] });
    });

    test('keeps the non-Error reason as the cause of the wrapped error', async () => {
        const { result } = await runAbort('plain reason');

        const [error] = (result as { errors: GraphQLError[] }).errors;
        expect(error?.cause).toBeInstanceOf(Error);
        expect(error?.cause).toHaveProperty('cause', 'plain reason');
    });

    test('sibling resolvers still run and the result has no data', async () => {
        const after = vi.fn(() => 'after');
        const siblings = composeSchema({
            typeDefs: 'type Query { stop: String after: String }',
            resolvers: { Query: { stop: () => 'stop', after } },
        });
        const e = createEngine<object>({
            schema: siblings,
            middleware: {
                field: [
                    ({ coordinate, operation }, next) => {
                        if (coordinate === 'Query.stop') operation.abort(new GraphQLError('halt'));
                        return next();
                    },
                ],
            },
        });

        const result = await e.executeIncrementally({
            schema: e.schema,
            document: parse('{ stop after }'),
            contextValue: contextFor(new Request('http://localhost/')) as never,
        });

        expect(after).toHaveBeenCalled();
        expect(result).toMatchObject({ errors: [{ message: 'halt' }] });
        expect(result).not.toHaveProperty('data');
    });

    test('a request abort still rejects with its reason', async () => {
        const page = new AbortController();
        const e = engine({ schema: budget as never });
        const pending = e.executeIncrementally({
            schema: e.schema,
            document: parse('{ watch }'),
            contextValue: {
                ...contextFor(new Request('http://localhost/', { signal: page.signal })),
                seen: vi.fn(),
            } as never,
        });

        page.abort(new Error('client left'));

        await expect(pending).rejects.toThrow('client left');
    });
});

describe('operation.abort during incremental delivery', () => {
    const incremental = composeSchema({
        typeDefs: 'type Query { head: String tail: String list: [Int!]! }',
        resolvers: { Query: { head: () => 'head', tail: () => 'tail', list: () => [1, 2, 3] } },
    });
    const abortAt = (target: string, reason: GraphQLError) =>
        createEngine<object>({
            schema: incremental,
            middleware: {
                field: [
                    ({ coordinate, operation }, next) => {
                        if (coordinate === target) operation.abort(reason);
                        return next();
                    },
                ],
            },
        });
    const start = (e: ReturnType<typeof abortAt>, source: string) =>
        e.executeIncrementally({
            schema: e.schema,
            document: parse(source),
            contextValue: contextFor(new Request('http://localhost/')) as never,
        });

    test('after the initial part: the initial part is delivered, then the stream rejects with the reason', async () => {
        const reason = new GraphQLError('late stop', { extensions: { code: 'BUDGET' } });

        const result = await start(abortAt('Query.tail', reason), '{ head ... @defer { tail } }');

        expect(result).toHaveProperty('initialResult.data', { head: 'head' });
        expect(result).toHaveProperty('initialResult.hasNext', true);
        const parts = (result as { subsequentResults: AsyncGenerator }).subsequentResults;
        await expect(parts.next()).rejects.toMatchObject({ message: 'late stop' });
    });

    test('inside the initial part of a @stream: the result holds the error only', async () => {
        const reason = new GraphQLError('stop list', { extensions: { code: 'BUDGET' } });

        const result = await start(abortAt('Query.list', reason), '{ head list @stream(initialCount: 1) }');

        expect(result).toEqual({ errors: [reason] });
    });
});

describe('field middleware outside engine execution', () => {
    const nested = composeSchema({
        typeDefs: 'type Query { a: A } type A { n: Int }',
        resolvers: { Query: { a: () => ({ n: 1 }) } },
    });

    test('starts the operation at the first resolver call', async () => {
        const seen: [number, number, number][] = [];
        const clock = vi.spyOn(performance, 'now').mockReturnValue(500);
        const e = engine({
            schema: nested,
            middleware: {
                field: [
                    ({ sequence, operation }, next) => {
                        seen.push([sequence, operation.startedAt, performance.now() - operation.startedAt]);
                        return next();
                    },
                ],
            },
        });

        await experimentalExecuteIncrementally({
            schema: e.schema,
            document: parse('{ a { n } }'),
            contextValue: contextFor(new Request('http://localhost/')),
        });
        clock.mockRestore();

        expect(seen).toEqual([
            [1, 500, 0],
            [2, 500, 0],
        ]);
    });
});

describe('operation.done and startedAt', () => {
    const incremental = composeSchema({
        typeDefs: 'type Query { head: String tail: String fail: String list: [Int] bad: [Int] }',
        resolvers: {
            Query: {
                head: () => 'head',
                tail: () => new Promise((resolve) => setTimeout(() => resolve('tail'), 10)),
                fail: () => {
                    throw new Error('boom');
                },
                list: () => [1, 2, 3],
                bad: () => [1, new Error('item'), 3],
            },
        },
    });
    const track = (options: Partial<EngineOptions<object>> = {}) => {
        const handles: OperationHandle[] = [];
        const e = createEngine<object>({
            schema: incremental,
            ...options,
            middleware: {
                ...options.middleware,
                operation: [
                    (event, next) => {
                        handles.push(event.operation);
                        return next();
                    },
                    ...(options.middleware?.operation ?? []),
                ],
            },
        });
        return { e, handles };
    };
    const start = (
        e: ReturnType<typeof track>['e'],
        source: string,
        context = contextFor(new Request('http://localhost/'))
    ) => e.executeIncrementally({ schema: e.schema, document: parse(source), contextValue: context as never });
    const settled = async (handles: OperationHandle[]) =>
        Promise.race([
            (handles[0]?.done ?? Promise.reject(new Error('no operation'))).then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
        ]);

    test('settles right after a plain result', async () => {
        const { e, handles } = track();

        await start(e, '{ head }');

        expect(await settled(handles)).toBe(true);
    });

    test('settles after the last deferred part, not after the first', async () => {
        const { e, handles } = track();

        const result = await start(e, '{ head ... @defer { tail } }');
        const parts = (result as { subsequentResults: AsyncGenerator }).subsequentResults;

        expect(await settled(handles)).toBe(false);
        const deferred = await parts.next();
        expect(deferred.done).toBe(false);
        const end = await parts.next();
        expect(end.done).toBe(true);
        expect(await settled(handles)).toBe(true);
    });

    test('settles when the stream is closed early, even before it started', async () => {
        const { e, handles } = track();

        const result = await start(e, '{ head ... @defer { tail } }');
        await (result as { subsequentResults: AsyncGenerator }).subsequentResults.return(undefined);

        expect(await settled(handles)).toBe(true);
    });

    test('settles when the request aborts mid-stream', async () => {
        const { e, handles } = track();
        const page = new AbortController();

        await start(
            e,
            '{ head ... @defer { tail } }',
            contextFor(new Request('http://localhost/', { signal: page.signal }))
        );
        expect(await settled(handles)).toBe(false);
        page.abort(new Error('left'));

        expect(await settled(handles)).toBe(true);
    });

    test('settles when the combined stream is closed after the initial part', async () => {
        const { e, handles } = track();

        const stream = await e.execute({
            schema: e.schema,
            document: parse('{ head ... @defer { tail } }'),
            contextValue: contextFor(new Request('http://localhost/')) as never,
        });
        const parts = (stream as AsyncGenerator)[Symbol.asyncIterator]();
        await parts.next();
        expect(await settled(handles)).toBe(false);
        await parts.return?.(undefined);

        expect(await settled(handles)).toBe(true);
    });

    test('settles when the stream is thrown into or disposed', async () => {
        for (const close of [
            (parts: AsyncGenerator) => parts.throw(new Error('client')).catch(() => undefined),
            (parts: AsyncGenerator) => parts[Symbol.asyncDispose](),
        ]) {
            const { e, handles } = track();
            const result = await start(e, '{ head ... @defer { tail } }');

            const parts = (result as { subsequentResults: AsyncGenerator }).subsequentResults;
            expect(parts[Symbol.asyncIterator]()).toBe(parts);
            await close(parts);

            expect(await settled(handles)).toBe(true);
        }
    });

    test('settles when a middleware throws', async () => {
        const { e, handles } = track({
            middleware: { operation: [() => Promise.reject(new GraphQLError('no'))] },
        });

        await start(e, '{ head }');

        expect(await settled(handles)).toBe(true);
    });

    test('settles on a resolver error and keeps resolving, never rejecting', async () => {
        const { e, handles } = track();

        await start(e, '{ fail }');

        await expect(handles[0]?.done).resolves.toBeUndefined();
    });

    test('collects the errors of a plain result without any field middleware', async () => {
        const { e, handles } = track();

        await start(e, '{ head fail }');

        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['boom']);
    });

    test('collects the errors of deferred parts as they arrive, and has them all once done settles', async () => {
        const { e, handles } = track();

        const result = await start(e, '{ head ... @defer { fail } }');
        const parts = (result as { subsequentResults: AsyncGenerator }).subsequentResults;
        expect(handles[0]?.errors).toEqual([]);
        for await (const part of parts) void part;
        await handles[0]?.done;

        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['boom']);
    });

    test('collects the error of a middleware that throws a GraphQLError', async () => {
        const { e, handles } = track({
            middleware: { operation: [() => Promise.reject(new GraphQLError('Slow down.'))] },
        });

        await start(e, '{ head }');

        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['Slow down.']);
    });

    test('has the errors of the initial part ready right after next(), deferred ones included', async () => {
        const seen: string[][] = [];
        const { e, handles } = track({
            middleware: {
                operation: [
                    async (event, next) => {
                        const result = await next();
                        seen.push(event.operation.errors.map((error) => error.message));
                        return result;
                    },
                ],
            },
        });

        const result = await start(e, '{ fail ... @defer { head } }');
        for await (const part of (result as { subsequentResults: AsyncGenerator }).subsequentResults) void part;

        expect(seen).toEqual([['boom']]);
        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['boom']);
    });

    test('collects the errors of streamed items', async () => {
        const { e, handles } = track();

        const result = await start(e, '{ bad @stream(initialCount: 0) }');
        for await (const part of (result as { subsequentResults: AsyncGenerator }).subsequentResults) void part;
        await handles[0]?.done;

        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['item']);
    });

    test('collects the errors of a completed group', async () => {
        const last = { hasNext: false, completed: [{ id: '0', errors: [new GraphQLError('group failed')] }] };
        const stream = [last][Symbol.iterator]();
        const subsequentResults = (async function* () {
            for (const next of stream) yield await Promise.resolve(next);
        })();
        const { e, handles } = track({
            middleware: {
                operation: [
                    () =>
                        Promise.resolve({
                            initialResult: { data: null, pending: [], hasNext: true },
                            subsequentResults,
                        } as never),
                ],
            },
        });

        const result = await start(e, '{ head }');
        for await (const part of (result as { subsequentResults: AsyncGenerator }).subsequentResults) void part;

        expect(handles[0]?.errors.map((error) => error.message)).toEqual(['group failed']);
    });

    test('records the reason when the operation is aborted after the initial part', async () => {
        const reason = new GraphQLError('too slow');
        const { e, handles } = track({
            middleware: {
                field: [
                    ({ coordinate, operation }, next) => {
                        if (coordinate === 'Query.tail') operation.abort(reason);
                        return next();
                    },
                ],
            },
        });

        const result = await start(e, '{ head ... @defer { tail } }');
        await expect((result as { subsequentResults: AsyncGenerator }).subsequentResults.next()).rejects.toThrow(
            'too slow'
        );
        await handles[0]?.done;

        expect(handles[0]?.errors).toEqual([reason]);
    });

    test('does not record a request abort after the initial part, which is no error of the result', async () => {
        const { e, handles } = track();
        const page = new AbortController();

        const result = await start(
            e,
            '{ head ... @defer { tail } }',
            contextFor(new Request('http://localhost/', { signal: page.signal }))
        );
        page.abort(new Error('left'));
        await (result as { subsequentResults: AsyncGenerator }).subsequentResults.next().catch(() => undefined);
        await handles[0]?.done;

        expect(handles[0]?.errors).toEqual([]);
    });

    test('has no errors for a result without any', async () => {
        const { e, handles } = track();

        await start(e, '{ head }');

        expect(handles[0]?.errors).toEqual([]);
    });

    test('settles when the stream fails', async () => {
        const reason = new GraphQLError('stop');
        const { e, handles } = track({
            middleware: {
                field: [
                    ({ coordinate, operation }, next) => {
                        if (coordinate === 'Query.tail') operation.abort(reason);
                        return next();
                    },
                ],
            },
        });

        const result = await start(e, '{ head ... @defer { tail } }');
        await expect((result as { subsequentResults: AsyncGenerator }).subsequentResults.next()).rejects.toThrow(
            'stop'
        );

        expect(await settled(handles)).toBe(true);
    });

    test('a field event starts at or after the operation start', async () => {
        const offsets: number[] = [];
        const { e } = track({
            middleware: {
                field: [
                    (event, next) => {
                        offsets.push(event.startedAt - event.operation.startedAt);
                        return next();
                    },
                ],
            },
        });

        await start(e, '{ head }');

        expect(offsets).toHaveLength(1);
        expect(offsets[0]).toBeGreaterThanOrEqual(0);
    });
});
