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
 * Kernel tests with a self-contained schema: incremental delivery mapped onto loader data (nested and overlapping
 * `@defer`, `@stream`, errors in later parts, error policy), mutation handling and abort handling.
 */
import { describe, expect, expectTypeOf, test, vi } from 'vitest';
import {
    experimentalExecuteIncrementally,
    GraphQLError,
    GraphQLScalarType,
    Kind,
    parse,
    visit,
    type DocumentNode,
} from 'graphql';
import { createEngine } from './engine';
import { createFieldExecutor, createInProcessExecutor } from './in-process';
import type { Engine, InProcessDocument, InProcessResultOf, InProcessVariablesOf, Streamed } from './types';
import { composeSchema } from './schema';

const barriers = new WeakMap<object, Promise<void>>();
/** One barrier per parent object: every field of it that awaits the barrier settles in the same turn, so their results reach one part. */
const together = (parent: object) => {
    const known = barriers.get(parent);
    if (known) return known;
    const created = new Promise<void>((resolve) => setTimeout(resolve, 20));
    barriers.set(parent, created);
    return created;
};

const schema = composeSchema({
    typeDefs: /* GraphQL */ `
        type Query {
            item: Item
            items: [Item!]!
            hang: String
            gated: [String!]!
            failing: [String!]!
            rows: [Row!]!
            slowRows: [Row!]!
            groups: [Group!]!
            group: Group
            must: String!
            sparse: [Item]!
        }
        type Group {
            id: Int!
            members: [Row!]!
            detail: Detail
        }
        type Row {
            id: Int!
            flaky: String
            flaky2: String
        }
        type Mutation {
            touch: Boolean!
        }
        type Item {
            id: ID!
            title: String
            detail: Detail
            boom: String
            required: String!
            slow: String
            late: String
            soon: String
            soonRequired: String!
        }
        type Detail {
            text: String
            more: String
        }
    `,
    resolvers: {
        Query: {
            item: () => ({ id: 'i1' }),
            items: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
            async *gated(_root: unknown, _args: unknown, context: { signal: AbortSignal }) {
                yield 'first';
                await new Promise((_resolve, reject) =>
                    context.signal.addEventListener('abort', () => reject(context.signal.reason))
                );
            },
            async *failing() {
                await Promise.resolve();
                yield 'ok';
                throw new Error('stream broke');
            },
            rows: () => Array.from({ length: 20 }, (_, id) => ({ id })),
            async *slowRows() {
                for (const id of [3, 4, 5]) {
                    await new Promise((resolve) => setTimeout(resolve, 5));
                    yield { id };
                }
            },
            group: () => ({ id: 7 }),
            sparse: () => [{ id: 'a' }, null, { id: 'c' }],
            must: () => {
                throw new Error('must failed');
            },
            groups: () => [{ id: 0 }, { id: 1 }, { id: 2 }],
            hang: (_root: unknown, _args: unknown, context: { signal: AbortSignal }) =>
                new Promise((_resolve, reject) =>
                    context.signal.addEventListener('abort', () => reject(context.signal.reason))
                ),
        },
        Mutation: { touch: () => true },
        Group: {
            members: ({ id }: { id: number }) => Array.from({ length: 5 }, (_, index) => ({ id: id * 10 + index })),
            detail: () => ({}),
        },
        Row: {
            flaky: ({ id }: { id: number }) => {
                if (id === 7) throw new Error('row 7 failed');
                return `row ${id}`;
            },
            flaky2: ({ id }: { id: number }) => {
                if (id === 3 || id === 5) throw new Error(`row ${id} failed`);
                return `row ${id}`;
            },
        },
        Item: {
            title: (item: { id: string }) => `title ${item.id}`,
            detail: () => ({}),
            boom: () => {
                throw new Error('boom');
            },
            required: () => {
                throw new Error('required failed');
            },
            slow: () => new Promise(() => undefined),
            late: () => new Promise((resolve) => setTimeout(() => resolve('late'), 20)),
            soon: async (item: object) => {
                await together(item);
                return 'soon';
            },
            soonRequired: async (item: object) => {
                await together(item);
                throw new Error('soon required failed');
            },
        },
        Detail: { text: () => 'text', more: () => 'more' },
    },
});

const executorFor = (
    e: ReturnType<typeof createEngine<object>>,
    options: { toThrown?: (errors: readonly GraphQLError[]) => Error; deadlineMs?: number } = {}
) =>
    createFieldExecutor<undefined, object>(e, {
        createContext: ({ request }) => {
            const controller = new AbortController();
            return {
                request,
                signal: AbortSignal.any([
                    request.signal,
                    AbortSignal.timeout(options.deadlineMs ?? 5000),
                    controller.signal,
                ]),
                abort: (reason) => controller.abort(reason),
            };
        },
        toThrown: options.toThrown,
    });
const engine = createEngine<object>({ schema });
const run = executorFor(engine);
const doc = <T>(source: string) => parse(source) as unknown as InProcessDocument<T, Record<string, never>>;
const page = (signal?: AbortSignal) => ({ request: new Request('http://localhost/', { signal }), context: undefined });

describe('validation cache', () => {
    test('validates a document object once, whether valid or not', async () => {
        const counting = createEngine<object>({ schema });
        const validate = vi.spyOn(counting, 'validate');
        const execute = executorFor(counting);
        const valid = doc<{ item: { id: string } }>('{ item { id } }');
        const invalid = doc<unknown>('{ nope }');

        await execute(page(), { query: valid });
        await execute(page(), { query: valid });
        await execute(page(), { query: invalid, errorPolicy: 'return' });
        const again = await execute(page(), { query: invalid, errorPolicy: 'return' });

        expect(validate).toHaveBeenCalledTimes(2);
        expect(again.errors).toHaveLength(1);
    });
});

describe('in-process adapter', () => {
    test('puts promises at the fields of a deferred fragment and leaves delivered fields plain', async () => {
        type Data = { item: { id: string; title: Promise<string>; detail: Promise<{ text: string }> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { title detail { text } } } }'),
        });

        expect(data.item.id).toBe('i1');
        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
        expect(await completed).toEqual([]);
    });

    test('does not replace a field the initial part already delivered', async () => {
        type Data = { item: { title: string; detail: Promise<{ text: string }> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { title ... @defer { title detail { text } } } }'),
        });

        expect(data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('tells apart overlapping unlabeled defers and nested defers', async () => {
        type Data = { item: { title: Promise<string>; detail: Promise<{ text: string; more: Promise<string> }> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { ... @defer { title } ... @defer { detail { text ... @defer { more } } } } }'),
        });

        expect(await data.item.title).toBe('title i1');
        const detail = await data.item.detail;
        expect(detail.text).toBe('text');
        expect(await detail.more).toBe('more');
    });

    test('streams list items in chunks and ends the chain with null', async () => {
        type Data = { items: { items: { id: string }[]; next: Promise<unknown> } };
        type Chunk = { items: { id: string }[]; next: Promise<Chunk | null> };

        const { data } = await run(page(), { query: doc<Data>('{ items @stream(initialCount: 0) { id } }') });
        const ids: string[] = [];
        let chunk: Chunk | null = data.items as unknown as Chunk;
        while (chunk) {
            ids.push(...chunk.items.map((item) => item.id));
            chunk = await chunk.next;
        }

        expect(ids).toEqual(['a', 'b', 'c']);
    });

    test('rejects the promises of a deferred part that carries an error', async () => {
        type Data = { item: { id: string; boom: Promise<string> } };

        const { data, completed } = await run(page(), { query: doc<Data>('{ item { id ... @defer { boom } } }') });

        await expect(data.item.boom).rejects.toThrow('boom');
        expect(await completed).toEqual([]);
    });

    test('collects errors instead of throwing under the return policy', async () => {
        type Data = { item: { id: string; boom: Promise<string | null> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { boom } } }'),
            errorPolicy: 'return',
        });

        expect(await data?.item.boom).toBeNull();
        expect((await completed).map((error) => error.message)).toEqual(['boom']);
    });

    test('throws an error of the initial part by default and returns it under the return policy', async () => {
        const query = doc<{ item: { boom: string | null } }>('{ item { boom } }');

        await expect(run(page(), { query })).rejects.toThrow('boom');
        const { errors } = await run(page(), { query, errorPolicy: 'return' });
        expect(errors?.map((error) => error.message)).toEqual(['boom']);
    });

    test('throws validation errors', async () => {
        await expect(run(page(), { query: doc('{ nope }') })).rejects.toThrow(/nope/);
    });

    test('rejects a pending call and a pending deferred field when the page request aborts', async () => {
        const first = new AbortController();
        const pending = run(page(first.signal), { query: doc('{ hang }') });
        const outcome = expect(pending).rejects.toThrow('gone');
        first.abort(new Error('gone'));
        await outcome;

        const second = new AbortController();
        const { data } = await run(page(second.signal), {
            query: doc<{ item: { id: string; slow: Promise<string> } }>('{ item { id ... @defer { slow } } }'),
        });
        second.abort(new Error('gone'));
        await expect(data.item.slow).rejects.toThrow('gone');
    });
});

describe('@stream contract', () => {
    type Chunk = { items: { id: string }[]; next: Promise<Chunk | null> };
    const streamed = (source: string, variables?: Record<string, unknown>) =>
        run(page(), {
            query: doc<{ items: Chunk }>(source),
            variables: variables as never,
        });

    test('yields Streamed for a list shorter than initialCount, ending with null', async () => {
        const { data } = await streamed('{ items @stream(initialCount: 10) { id } }');

        expect(data.items.items.map((item) => item.id)).toEqual(['a', 'b', 'c']);
        expect(await data.items.next).toBeNull();
    });

    test('yields Streamed for a list exactly as long as initialCount', async () => {
        const { data } = await streamed('{ items @stream(initialCount: 3) { id } }');

        expect(data.items.items).toHaveLength(3);
        expect(await data.items.next).toBeNull();
    });

    test('yields Streamed for an empty list', async () => {
        const emptySchema = composeSchema({
            typeDefs: 'type Query { items: [Int!]! }',
            resolvers: { Query: { items: () => [] } },
        });
        const run2 = executorFor(createEngine<object>({ schema: emptySchema }));

        const { data } = await run2(page(), {
            query: doc<{ items: { items: number[]; next: Promise<unknown> } }>('{ items @stream(initialCount: 0) }'),
        });

        expect(data.items.items).toEqual([]);
        expect(await data.items.next).toBeNull();
    });

    test('leaves the list plain when if is false, literally or through a variable', async () => {
        const literal = await run(page(), {
            query: doc<{ items: { id: string }[] }>('{ items @stream(initialCount: 10, if: false) { id } }'),
        });
        const variable = await run(page(), {
            query: doc<{ items: { id: string }[] }>(
                'query ($on: Boolean!) { items @stream(initialCount: 10, if: $on) { id } }'
            ),
            variables: { on: false } as never,
        });

        expect(Array.isArray(literal.data.items)).toBe(true);
        expect(Array.isArray(variable.data.items)).toBe(true);
    });

    test('yields Streamed through a variable that is true and for nested lists behind fragments', async () => {
        const enabled = await streamed(
            'query ($on: Boolean = true) { items @stream(initialCount: 10, if: $on) { id } }'
        );
        expect(await enabled.data.items.next).toBeNull();

        const nested = await run(page(), {
            query: doc<{ item: { id: string } }>(
                '{ ...F } fragment F on Query { items @stream(initialCount: 5) { id } }'
            ),
        });
        expect(await (nested.data as unknown as { items: Chunk }).items.next).toBeNull();
    });
});

describe('mutations', () => {
    const touch = doc<{ touch: boolean }>('mutation { touch }');
    const request = (method: string) => ({ request: new Request('http://localhost/', { method }), context: undefined });

    test.each(['GET', 'HEAD'])('are rejected when the page request is a %s', async (method) => {
        await expect(run(request(method), { query: touch })).rejects.toThrow(
            `Mutations are not allowed in ${method} requests.`
        );
    });

    test('return the rejection under the return policy', async () => {
        const { data, errors, completed } = await run(request('GET'), { query: touch, errorPolicy: 'return' });

        expect(data).toBeNull();
        expect(errors?.[0]?.message).toMatch(/not allowed in GET/);
        expect(await completed).toEqual(errors);
    });

    test('run when the page request is a POST', async () => {
        expect((await run(request('POST'), { query: touch })).data).toEqual({ touch: true });
    });
});

describe('errors and options', () => {
    test('converts errors with toThrown', async () => {
        const custom = executorFor(engine, { toThrown: (errors) => new Error(`wrapped ${errors.length}`) });

        await expect(custom(page(), { query: doc('{ item { boom } }') })).rejects.toThrow('wrapped 1');
    });

    test('rejects a call whose page request was already aborted', async () => {
        const controller = new AbortController();
        controller.abort(new Error('early'));

        await expect(run(page(controller.signal), { query: doc('{ item { id } }') })).rejects.toThrow('early');
    });

    test('rejects the pending chunk of a streamed list when the page request aborts', async () => {
        type Chunk = { items: string[]; next: Promise<Chunk | null> };
        const controller = new AbortController();
        const { data } = await run(page(controller.signal), {
            query: doc<{ gated: Chunk }>('{ gated @stream(initialCount: 1) }'),
        });
        const outcome = expect(data.gated.next).rejects.toThrow('gone');
        controller.abort(new Error('gone'));

        expect(data.gated.items).toEqual(['first']);
        await outcome;
    });

    test('rejects every pending promise on abort and still resolves completed with the errors collected so far', async () => {
        type Data = { item: { id: string; slow: Promise<string> } };
        const controller = new AbortController();
        const { data, completed } = await run(page(controller.signal), {
            query: doc<Data>('{ item { id ... @defer { slow } } }'),
        });
        const rejected = expect(data.item.slow).rejects.toThrow('gone');
        controller.abort(new Error('gone'));

        await rejected;
        expect(await completed).toEqual([]);
    });

    test('runs the named operation', async () => {
        const { data } = await run(page(), {
            query: doc<{ item: { id: string } }>('query A { item { id } } query B { items { id } }'),
            operationName: 'A',
        });

        expect(data.item.id).toBe('i1');
    });
});

describe('streams and defers in depth', () => {
    type Chunk<T> = { items: T[]; next: Promise<Chunk<T> | null> };

    test('rejects the pending chunk when a streamed item carries an error', async () => {
        type Data = { items: Chunk<{ id: string; boom: string | null }> };

        const { data } = await run(page(), { query: doc<Data>('{ items @stream(initialCount: 0) { id boom } }') });

        await expect(data.items.next).rejects.toThrow('boom');
    });

    test('fails the stream at a chunk with an error under the throw policy and keeps the chunks read before', async () => {
        type Row = { id: number; flaky: string | null };
        const { data, completed } = await run(page(), {
            query: doc<{ rows: Chunk<Row> }>('{ rows @stream(initialCount: 2) { id flaky } }'),
        });
        const ids = data.rows.items.map(({ id }) => id);
        let chunk: Chunk<Row> | null = data.rows;
        let failure: unknown;
        while (chunk) {
            try {
                chunk = await chunk.next;
                if (chunk) ids.push(...chunk.items.map(({ id }) => id));
            } catch (error) {
                failure = error;
                chunk = null;
            }
        }

        expect(ids.slice(0, 2)).toEqual([0, 1]);
        expect(ids).not.toContain(7);
        expect((failure as Error).message).toBe('row 7 failed');
        expect(await completed).toEqual([]);
    });

    test('delivers the chunk with the error and collects it under the return policy', async () => {
        type Row = { id: number; flaky: string | null };
        const { data, completed } = await run(page(), {
            query: doc<{ rows: Chunk<Row> }>('{ rows @stream(initialCount: 2) { id flaky } }'),
            errorPolicy: 'return',
        });
        const ids = (data?.rows.items ?? []).map(({ id }) => id);
        for (let chunk = await data?.rows.next; chunk; chunk = await chunk.next)
            ids.push(...chunk.items.map(({ id }) => id));

        expect(ids).toEqual(Array.from({ length: 20 }, (_, id) => id));
        expect((await completed).map((error) => error.message)).toEqual(['row 7 failed']);
    });

    test('puts promises at deferred fields inside list items', async () => {
        type Data = { items: { id: string; title: Promise<string> }[] };

        const { data } = await run(page(), { query: doc<Data>('{ items { id ... @defer { title } } }') });

        expect(data.items.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
        expect(await Promise.all(data.items.map(({ title }) => title))).toEqual(['title a', 'title b', 'title c']);
    });

    test('rejects the pending chunk when the deadline passes mid-stream', async () => {
        const short = executorFor(createEngine<object>({ schema }), { deadlineMs: 30 });

        const { data } = await short(page(), {
            query: doc<{ gated: Chunk<string> }>('{ gated @stream(initialCount: 1) }'),
        });

        expect(data.gated.items).toEqual(['first']);
        await expect(data.gated.next).rejects.toMatchObject({ name: 'TimeoutError' });
    });

    test('rejects the pending chunk of a stream whose completion carries errors', async () => {
        const { data, completed } = await run(page(), {
            query: doc<{ failing: Chunk<string> }>('{ failing @stream(initialCount: 1) }'),
        });

        expect(data.failing.items).toEqual(['ok']);
        await expect(data.failing.next).rejects.toThrow('stream broke');
        expect(await completed).toEqual([]);
    });

    test('collects the errors of a completed stream and ends it under the return policy', async () => {
        const { data, completed } = await run(page(), {
            query: doc<{ failing: Chunk<string> }>('{ failing @stream(initialCount: 1) }'),
            errorPolicy: 'return',
        });

        expect(await data?.failing.next).toBeNull();
        expect((await completed).map((error) => error.message)).toEqual(['stream broke']);
    });

    test('keeps a client-chosen __proto__ alias an own property, delivered initially or deferred', async () => {
        type Data = { item: Record<string, unknown> };

        const initial = await run(page(), { query: doc<Data>('{ item { __proto__: id } }') });
        const deferred = await run(page(), { query: doc<Data>('{ item { id ... @defer { __proto__: title } } }') });

        expect(Object.getPrototypeOf(initial.data.item)).toBe(Object.prototype);
        expect(Object.getOwnPropertyDescriptor(initial.data.item, '__proto__')?.value).toBe('i1');
        expect(Object.getPrototypeOf(deferred.data.item)).toBe(Object.prototype);
        expect(await Object.getOwnPropertyDescriptor(deferred.data.item, '__proto__')?.value).toBe('title i1');
    });
});

describe('iterator cleanup', () => {
    const subsequent = (next: () => Promise<IteratorResult<never>>) => {
        const close = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
        const results = { next, return: close, [Symbol.asyncIterator]: () => results };
        return { close, results };
    };
    const withExecution = (execute: () => Promise<unknown>) =>
        executorFor({ ...engine, executeIncrementally: execute } as unknown as typeof engine);

    test('closes the stream of an execution that resolves after the page request aborted', async () => {
        const { close, results } = subsequent(() => new Promise(() => undefined));
        let finish!: () => void;
        const late = withExecution(
            () =>
                new Promise((resolve) => {
                    finish = () =>
                        resolve({ initialResult: { data: { item: { id: 'x' } } }, subsequentResults: results });
                })
        );
        const controller = new AbortController();
        const outcome = expect(late(page(controller.signal), { query: doc('{ item { id } }') })).rejects.toThrow(
            'gone'
        );
        controller.abort(new Error('gone'));
        await outcome;
        expect(close).not.toHaveBeenCalled();

        finish();

        await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    });

    test('closes the stream when the page request aborts while parts are pending', async () => {
        const { close, results } = subsequent(() => new Promise(() => undefined));
        const executor = withExecution(() =>
            Promise.resolve({ initialResult: { data: { item: { id: 'x' } } }, subsequentResults: results })
        );
        const controller = new AbortController();
        const { completed } = await executor(page(controller.signal), { query: doc('{ item { id } }') });

        controller.abort(new Error('gone'));
        await completed;

        expect(close).toHaveBeenCalledOnce();
    });
});

describe('nested @defer and @stream', () => {
    type Chunk<T> = { items: T[]; next: Promise<Chunk<T> | null> };
    type Rows = Chunk<{ id: number }>;

    /** Every item of a streamed list: the initial ones, then each chunk until the stream ends. */
    async function collect<T>(stream: Chunk<T>): Promise<T[]> {
        const all = [...stream.items];
        for (let chunk = await stream.next; chunk; chunk = await chunk.next) all.push(...chunk.items);
        return all;
    }

    const twenty = Array.from({ length: 20 }, (_, id) => id);

    test.each([0, 2, 20, 25])('streams a list inside a defer (initialCount %i)', async (initialCount) => {
        const { data } = await run(page(), {
            query: doc<{ rows: Promise<Rows> }>(
                `{ items { id } ... @defer { rows @stream(initialCount: ${initialCount}) { id } } }`
            ),
        });

        expect((await collect(await data.rows)).map(({ id }) => id)).toEqual(twenty);
    });

    test('streams a list that sits inside an object a defer delivers', async () => {
        const { data } = await run(page(), {
            query: doc<{ group: Promise<{ id: number; members: Rows }> }>(
                '{ items { id } ... @defer { group { id members @stream(initialCount: 2) { id } } } }'
            ),
        });

        const group = await data.group;

        expect((await collect(group.members)).map(({ id }) => id)).toEqual([70, 71, 72, 73, 74]);
    });

    test.each([1, 6])('streams lists inside the items of a streamed list (inner initialCount %i)', async (count) => {
        type Groups = Chunk<{ id: number; members: Rows }>;
        const { data } = await run(page(), {
            query: doc<{ groups: Groups }>(
                `{ groups @stream(initialCount: 1) { id members @stream(initialCount: ${count}) { id } } }`
            ),
        });

        const groups = await collect(data.groups);
        const members = await Promise.all(groups.map((group) => collect(group.members)));

        expect(groups.map(({ id }) => id)).toEqual([0, 1, 2]);
        expect(members.map((list) => list.map(({ id }) => id))).toEqual([
            [0, 1, 2, 3, 4],
            [10, 11, 12, 13, 14],
            [20, 21, 22, 23, 24],
        ]);
    });

    test('streams items of a list inside a defer whose items defer a field', async () => {
        type Groups = Chunk<{ id: number; detail: Promise<{ text: string }> }>;
        const { data } = await run(page(), {
            query: doc<{ groups: Promise<Groups> }>(
                '{ items { id } ... @defer { groups @stream(initialCount: 1) { id ... @defer { detail { text } } } } }'
            ),
        });

        const groups = await collect(await data.groups);

        expect(groups.map(({ id }) => id)).toEqual([0, 1, 2]);
        expect(await Promise.all(groups.map((group) => group.detail))).toEqual(Array(3).fill({ text: 'text' }));
    });

    test('streams a list inside a defer that is nested in another defer', async () => {
        type Group = { id: number; members: Promise<Rows> };
        const { data } = await run(page(), {
            query: doc<{ group: Promise<Group> }>(
                '{ items { id } ... @defer { group { id ... @defer { members @stream(initialCount: 1) { id } } } } }'
            ),
        });

        const group = await data.group;

        expect((await collect(await group.members)).map(({ id }) => id)).toEqual([70, 71, 72, 73, 74]);
    });
});

describe('deferred fragments in depth', () => {
    test('delivers fields selected through inline fragments and fragment spreads of a deferred fragment', async () => {
        type Data = { item: { id: string; title: Promise<string>; detail: Promise<{ text: string }> } };

        const { data } = await run(page(), {
            query: doc<Data>(
                '{ item { id ... @defer { ... on Item { title } ...Rest } } } fragment Rest on Item { detail { text } }'
            ),
        });

        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('defers a fragment spread', async () => {
        type Data = { item: { id: string; title: Promise<string> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { id ...Title @defer } } fragment Title on Item { title }'),
        });

        expect(await data.item.title).toBe('title i1');
    });

    test('keeps the label the caller gave to a defer', async () => {
        type Data = { item: { id: string; title: Promise<string> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer(label: "mine") { title } } }'),
        });

        expect(await data.item.title).toBe('title i1');
    });

    test('treats a null label as no label, also next to a generated one', async () => {
        type Data = { item: { id: string; title: Promise<string>; detail: Promise<{ text: string }> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer(label: null) { title } ... @defer { detail { text } } } }'),
        });

        expect(data.item.title).toBeInstanceOf(Promise);
        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('rejects the promises of a deferred fragment that fails as a whole', async () => {
        type Data = { item: { id: string; required: Promise<string>; title: Promise<string> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { required title } } }'),
        });

        await expect(data.item.required).rejects.toThrow('required failed');
        await expect(data.item.title).rejects.toThrow('required failed');
        expect(await completed).toEqual([]);
    });

    test('settles the promises of a deferred fragment that fails as a whole with undefined under the return policy', async () => {
        type Data = { item: { id: string; required: Promise<string | undefined> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { required } } }'),
            errorPolicy: 'return',
        });

        expect(await data?.item.required).toBeUndefined();
        expect((await completed).map((error) => error.message)).toEqual(['required failed']);
    });

    test('delivers a field a failed fragment shares with a nested fragment under the return policy', async () => {
        type Data = { item: { required: Promise<string | undefined>; late: Promise<string | undefined> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>(
                '{ item { ... @defer(label: "R") { required late } ... @defer(label: "P") { id ... @defer(label: "C") { late } } } }'
            ),
            errorPolicy: 'return',
        });

        expect(await data?.item.required).toBeUndefined();
        expect(await data?.item.late).toBe('late');
        expect((await completed).map((error) => error.message)).toEqual(['required failed']);
    });

    test('delivers a field a failed fragment shares with a pending fragment under the return policy', async () => {
        type Data = { item: { required: Promise<string | undefined>; late: Promise<string | undefined> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { ... @defer { required late } ... @defer { late } } }'),
            errorPolicy: 'return',
        });

        expect(await data?.item.required).toBeUndefined();
        expect(await data?.item.late).toBe('late');
        expect((await completed).map((error) => error.message)).toEqual(['required failed']);
    });

    test('keeps completed empty under the throw policy when an error rejected a promise', async () => {
        type Data = { item: { id: string; required: Promise<string> } };

        const { data, completed } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { required } } }'),
        });

        await expect(data.item.required).rejects.toThrow('required failed');
        expect(await completed).toEqual([]);
    });

    test('leaves the fields of a defer nested directly in a defer to the nested one', async () => {
        type Data = { item: { id: string; title: Promise<string>; detail: Promise<{ text: string }> } };

        const { data } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { title ... @defer { detail { text } } } } }'),
        });

        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('streams a list with null items inside a defer', async () => {
        type Chunk = { items: ({ id: string } | null)[]; next: Promise<Chunk | null> };
        const { data } = await run(page(), {
            query: doc<{ sparse: Promise<Chunk> }>(
                '{ items { id } ... @defer { sparse @stream(initialCount: 0) { id } } }'
            ),
        });

        const stream = await data.sparse;
        const all = [...stream.items];
        for (let chunk = await stream.next; chunk; chunk = await chunk.next) all.push(...chunk.items);

        expect(all).toEqual([{ id: 'a' }, null, { id: 'c' }]);
    });
});

describe('conditional @defer', () => {
    const withVariables = <T, V>(source: string) => parse(source) as unknown as InProcessDocument<T, V>;
    type Data = { item: { id: string; title: string | Promise<string> } };
    const query = withVariables<Data, { d: boolean }>(
        'query ($d: Boolean!) { item { id ... @defer(if: $d) { title } } }'
    );

    test('@defer(if: $variable) delivers a Promise per field when the variable is true', async () => {
        const { data } = await run(page(), { query, variables: { d: true } });

        expect(data.item.title).toBeInstanceOf(Promise);
        expect(await data.item.title).toBe('title i1');
    });

    test('@defer(if: $variable) delivers the plain value when the variable is false', async () => {
        const { data } = await run(page(), { query, variables: { d: false } });

        expect(data.item.title).toBe('title i1');
    });

    test('a @defer under a @skip / @include with a variable exists only when the condition holds', async () => {
        const skipped = withVariables<{ item: { id: string; title?: Promise<string> } }, { s: boolean }>(
            'query ($s: Boolean!) { item { id ... @defer @skip(if: $s) { title } } }'
        );

        const shown = await run(page(), { query: skipped, variables: { s: false } });
        const hidden = await run(page(), { query: skipped, variables: { s: true } });

        expect(await shown.data.item.title).toBe('title i1');
        expect('title' in hidden.data.item).toBe(false);
    });
});

describe('the result type follows the error policy', () => {
    type Data = { item: { id: string } | null };

    test('data may be null under "return" and is always set under "throw"', async () => {
        const query = doc<Data>('{ item { id } }');
        const lenient = await run(page(), { query, errorPolicy: 'return' });
        const strict = await run(page(), { query });
        const explicit = await run(page(), { query, errorPolicy: 'throw' });

        expectTypeOf(lenient.data).toEqualTypeOf<Data | null>();
        expectTypeOf(strict.data).toEqualTypeOf<Data>();
        expectTypeOf(explicit.data).toEqualTypeOf<Data>();
        expect(lenient.data).toEqual({ item: { id: 'i1' } });
    });
});

describe('the document type', () => {
    type Data = { item: { id: string; title: Promise<string> } };
    type Variables = { id: string };
    const query = parse('query Q($id: ID!) { item(id: $id) { id } }') as unknown as InProcessDocument<Data, Variables>;

    test('derives the result and the variables of a document', () => {
        expectTypeOf<InProcessResultOf<typeof query>>().toEqualTypeOf<Data>();
        expectTypeOf<InProcessVariablesOf<typeof query>>().toEqualTypeOf<Variables>();
        expectTypeOf<InProcessResultOf<DocumentNode>>().toBeNever();
        expectTypeOf<InProcessVariablesOf<DocumentNode>>().toBeNever();
    });

    test('is the only document the executor accepts', () => {
        const other = parse('{ item { id } }') as unknown as DocumentNode & {
            __apiType?: (variables: Record<string, never>) => Data;
        };

        // @ts-expect-error a plain document, or one typed for HTTP clients, lacks the in-process brand
        const call = () => run(page(), { query: other });

        expect(call).toBeTypeOf('function');
    });
});

describe('a deferred fragment on a type the object does not have', () => {
    const things = composeSchema({
        typeDefs: /* GraphQL */ `
            type Query {
                thing: Thing
            }
            union Thing = Alpha | Beta
            type Alpha {
                a: String
            }
            type Beta {
                b: String
            }
        `,
        resolvers: {
            Query: { thing: () => ({ kind: 'Beta', b: 'bee' }) },
            Thing: { __resolveType: (value: { kind: string }) => value.kind },
        },
    });
    const run2 = executorFor(createEngine<object>({ schema: things }));

    test('resolves the Promise of a field only another member has with undefined', async () => {
        type Thing = { __typename: string; a: Promise<string | undefined>; b: Promise<string> };
        const { data } = await run2(page(), {
            query: doc<{ thing: Thing }>(
                '{ thing { __typename ... @defer { ... on Alpha { a } ... on Beta { b } } } }'
            ),
        });

        expect(data.thing.__typename).toBe('Beta');
        expect(await data.thing.b).toBe('bee');
        expect(await data.thing.a).toBeUndefined();
    });
});

describe('the fields of one @defer fragment', () => {
    test('settle together, so awaiting one means the others are ready', async () => {
        type Item = { title: Promise<string>; detail: Promise<{ text: string }> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { title detail { text } } } }'),
        });

        await data.item.title;
        const state = await Promise.race([data.item.detail, Promise.resolve('pending')]);

        expect(state).toEqual({ text: 'text' });
    });
});

describe('@skip / @include inside a @defer', () => {
    const withVariables = <T, V>(source: string) => parse(source) as unknown as InProcessDocument<T, V>;
    type Item = { title?: Promise<string>; detail: Promise<{ text: string }> };
    const field = withVariables<{ item: Item }, { s: boolean }>(
        'query ($s: Boolean!) { item { id ... @defer { title @include(if: $s) detail { text } } } }'
    );
    const fragment = withVariables<{ item: Item }, { s?: boolean }>(
        'query ($s: Boolean = true) { item { id ... @defer { ... @skip(if: $s) { title } detail { text } } } }'
    );

    test('has no Promise for a field a variable @include leaves out', async () => {
        const { data } = await run(page(), { query: field, variables: { s: false } });

        expect('title' in data.item).toBe(false);
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('has a Promise for a field a variable @include keeps', async () => {
        const { data } = await run(page(), { query: field, variables: { s: true } });

        expect(await data.item.title).toBe('title i1');
    });

    test('has no Promise for the fields of a fragment a variable @skip leaves out, defaults included', async () => {
        const skipped = await run(page(), { query: fragment, variables: {} });
        const kept = await run(page(), { query: fragment, variables: { s: false } });

        expect('title' in skipped.data.item).toBe(false);
        expect(await kept.data.item.title).toBe('title i1');
    });
});

describe('a leaf field selected by several @defer fragments', () => {
    const withVariables = <T, V>(source: string) => parse(source) as unknown as InProcessDocument<T, V>;
    type Data = { item: { title: string | Promise<string> } };

    test('is one Promise when every fragment defers', async () => {
        const { data } = await run(page(), {
            query: doc<Data>('{ item { id ... @defer { title } ... @defer { title } } }'),
        });

        expect(data.item.title).toBeInstanceOf(Promise);
        expect(await data.item.title).toBe('title i1');
    });

    test.each([
        [true, true],
        [false, false],
    ])('is a Promise only if the variable @defer(if: %s) next to a literal @defer defers (%s)', async (d, deferred) => {
        const { data } = await run(page(), {
            query: withVariables<Data, { d: boolean }>(
                'query ($d: Boolean!) { item { id ... @defer { title } ... @defer(if: $d) { title } } }'
            ),
            variables: { d },
        });

        expect(data.item.title instanceof Promise).toBe(deferred);
        expect(await data.item.title).toBe('title i1');
    });

    test.each([true, false])('follows two variable @defer(if: %s) fragments', async (d) => {
        const { data } = await run(page(), {
            query: withVariables<Data, { d: boolean }>(
                'query ($d: Boolean!) { item { id ... @defer(if: $d) { title } ... @defer(if: $d) { title } } }'
            ),
            variables: { d },
        });

        expect(data.item.title instanceof Promise).toBe(d);
        expect(await data.item.title).toBe('title i1');
    });
});

describe('@defer nested at the same object level', () => {
    test('has a Promise for the nested fragment’s fields as soon as the loader returns', async () => {
        type Item = { id: string; title: Promise<string>; detail: Promise<{ text: string }> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { title ... @defer { detail { text } } } } }'),
        });

        expect(data.item.detail).toBeInstanceOf(Promise);
        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('has a Promise for every level of a chain of nested defers', async () => {
        type Item = { title: Promise<string>; detail: Promise<{ text: string; more: Promise<string> }> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>(
                '{ item { id ... @defer { title ... @defer { detail { text ... @defer { more } } } } } }'
            ),
        });

        expect(data.item.title).toBeInstanceOf(Promise);
        expect(data.item.detail).toBeInstanceOf(Promise);
        const detail = await data.item.detail;
        expect(detail.text).toBe('text');
        expect(await detail.more).toBe('more');
    });

    test('has a Promise for a nested defer inside every item of a list', async () => {
        type Row = { id: string; title: Promise<string>; detail: Promise<{ text: string }> };
        const { data } = await run(page(), {
            query: doc<{ items: Row[] }>('{ items { id ... @defer { title ... @defer { detail { text } } } } }'),
        });

        expect(data.items.every((row) => row.detail instanceof Promise)).toBe(true);
        expect(await Promise.all(data.items.map((row) => row.detail))).toEqual(Array(3).fill({ text: 'text' }));
    });

    test('keeps one Promise for a key the nested fragment repeats', async () => {
        type Item = { title: Promise<string> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { title ... @defer { title } } } }'),
        });

        expect(await data.item.title).toBe('title i1');
    });

    test('rejects the nested fragment’s Promise when the fragment around it fails', async () => {
        type Item = { required: Promise<string>; detail: Promise<unknown> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { required ... @defer { detail { text } } } } }'),
        });

        await expect(data.item.required).rejects.toThrow('required failed');
        await expect(data.item.detail).rejects.toThrow('required failed');
    });

    test('settles the nested fragment’s Promise with undefined under errorPolicy "return"', async () => {
        type Item = { required: Promise<string | undefined>; detail: Promise<unknown> };
        const { data, completed } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { required ... @defer { detail { text } } } } }'),
            errorPolicy: 'return',
        });

        expect(await data?.item.required).toBeUndefined();
        expect(await data?.item.detail).toBeUndefined();
        expect((await completed).map((error) => error.message)).toEqual(['required failed']);
    });

    describe('a chain of three defers', () => {
        type Item = {
            title: Promise<string>;
            detail: Promise<{ text: string } | undefined>;
            required: Promise<string | undefined>;
        };
        const deepestFails =
            '{ item { id ... @defer { title ... @defer { detail { text } ... @defer { required } } } } }';
        const middleFails =
            '{ item { id ... @defer { title ... @defer { required ... @defer { detail { text } } } } } }';

        test('rejects the Promise of the deepest level when that level fails', async () => {
            const { data } = await run(page(), { query: doc<{ item: Item }>(deepestFails) });

            expect(await data.item.title).toBe('title i1');
            expect(await data.item.detail).toEqual({ text: 'text' });
            await expect(data.item.required).rejects.toThrow('required failed');
        });

        test('rejects the Promise of the level below a middle level that fails', async () => {
            const { data } = await run(page(), { query: doc<{ item: Item }>(middleFails) });

            expect(await data.item.title).toBe('title i1');
            await expect(data.item.required).rejects.toThrow('required failed');
            await expect(data.item.detail).rejects.toThrow('required failed');
        });

        test('settles the Promise of the deepest level with undefined under errorPolicy "return"', async () => {
            const { data, completed } = await run(page(), {
                query: doc<{ item: Item }>(deepestFails),
                errorPolicy: 'return',
            });

            expect(await data?.item.detail).toEqual({ text: 'text' });
            expect(await data?.item.required).toBeUndefined();
            expect((await completed).map((error) => error.message)).toEqual(['required failed']);
        });

        test('settles the Promises below a middle level that fails with undefined under errorPolicy "return"', async () => {
            const { data } = await run(page(), { query: doc<{ item: Item }>(middleFails), errorPolicy: 'return' });

            expect(await data?.item.required).toBeUndefined();
            expect(await data?.item.detail).toBeUndefined();
        });
    });

    test('rejects the Promise of every list item whose nested fragment is never announced', async () => {
        type Row = { required: Promise<string>; detail: Promise<unknown> };
        const { data } = await run(page(), {
            query: doc<{ items: Row[] }>('{ items { id ... @defer { required ... @defer { detail { text } } } } }'),
        });

        const details = data.items.map((row) => row.detail);
        for (const detail of details) await expect(detail).rejects.toThrow('required failed');
    });

    test('fails a fragment whose nested fragment selects only fields that are already delivered', async () => {
        type Item = { id: string; required: Promise<string> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { required ... @defer { id } } } }'),
        });

        expect(data.item.id).toBe('i1');
        await expect(data.item.required).rejects.toThrow('required failed');
    });

    test('rejects only the Promise of the nested fragment that fails when siblings are nested together', async () => {
        type Item = { required: Promise<string>; detail: Promise<{ text: string }> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>(
                '{ item { id ... @defer { title ... @defer { required } ... @defer { detail { text } } } } }'
            ),
        });

        await expect(data.item.required).rejects.toThrow('required failed');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });

    test('rejects the Promise of a failing nested fragment in every list item', async () => {
        type Row = { required: Promise<string> };
        const { data } = await run(page(), {
            query: doc<{ items: Row[] }>('{ items { id ... @defer { title ... @defer { required } } } }'),
        });

        for (const row of data.items) await expect(row.required).rejects.toThrow('required failed');
    });

    test('settles a nested fragment as soon as the fragment around it fails under errorPolicy "return"', async () => {
        type Item = { required: Promise<string | undefined>; detail: Promise<unknown>; slow: Promise<unknown> };
        const controller = new AbortController();
        const { data } = await run(page(controller.signal), {
            query: doc<{ item: Item }>(
                '{ item { id ... @defer { required ... @defer { detail { text } } } ... @defer { slow } } }'
            ),
            errorPolicy: 'return',
        });
        data?.item.slow.catch(() => undefined);

        try {
            expect(await data?.item.required).toBeUndefined();
            // `slow` never delivers, so the delivery has not ended: only the failed fragment's completion can settle this.
            expect(await data?.item.detail).toBeUndefined();
        } finally {
            controller.abort(new Error('done'));
        }
    });

    test('lists a fragment spread twice in a defer once', async () => {
        type Item = { title: Promise<string>; detail: Promise<{ text: string }> };
        const { data } = await run(page(), {
            query: doc<{ item: Item }>(
                '{ item { id ... @defer { title ...Detail ...Detail } } } fragment Detail on Item { ... @defer { detail { text } } }'
            ),
        });

        expect(await data.item.title).toBe('title i1');
        expect(await data.item.detail).toEqual({ text: 'text' });
    });
});

describe('failure modes', () => {
    test('returns null data with the errors when the initial part fails entirely under the return policy', async () => {
        const { data, errors, completed } = await run(page(), {
            query: doc<{ must: string }>('{ must }'),
            errorPolicy: 'return',
        });

        expect(data).toBeNull();
        expect(errors?.map((error) => error.message)).toEqual(['must failed']);
        expect((await completed).map((error) => error.message)).toEqual(['must failed']);
    });

    test('rejects with an Error made of a non-Error abort reason', async () => {
        const controller = new AbortController();
        const pending = run(page(controller.signal), { query: doc('{ hang }') });
        const outcome = expect(pending).rejects.toThrow(new Error('stringly'));
        controller.abort('stringly');

        await outcome;
    });

    test('keeps a non-Error abort reason as the cause', async () => {
        const controller = new AbortController();
        const pending = run(page(controller.signal), { query: doc('{ hang }') });
        const outcome = expect(pending).rejects.toHaveProperty('cause', 'stringly');
        controller.abort('stringly');

        await outcome;
    });
});

describe('stream conditions', () => {
    type Items = { items: { id: string }[] };
    const streamedWith = (header: string, variables?: Record<string, unknown>) =>
        run(page(), {
            query: doc<Items>(`${header} { items @stream(initialCount: 10, if: $on) { id } }`),
            variables: variables as never,
        });

    test('falls back to the default of a variable the caller did not provide', async () => {
        const withoutVariables = await run(page(), {
            query: doc<Items>('query ($on: Boolean! = false) { items @stream(initialCount: 10, if: $on) { id } }'),
        });
        const withEmpty = await streamedWith('query ($on: Boolean! = false)', {});

        expect(Array.isArray(withoutVariables.data.items)).toBe(true);
        expect(Array.isArray(withEmpty.data.items)).toBe(true);
    });

    test('prefers the provided variable over its default', async () => {
        const { data } = await streamedWith('query ($on: Boolean! = false)', { on: true });

        expect(Array.isArray(data.items)).toBe(false);
    });
});

describe('one document run again and again', () => {
    const withVariables = <T, V>(source: string) => parse(source) as unknown as InProcessDocument<T, V>;

    test('follows the variables of each run when a @defer fragment has a @skip / @include', async () => {
        type Data = { item: { title?: Promise<string> } };
        const query = withVariables<Data, { s: boolean }>(
            'query ($s: Boolean!) { item { id ... @defer { title @include(if: $s) } } }'
        );

        const shapes: boolean[] = [];
        for (const s of [false, true, false, true]) {
            const { data, completed } = await run(page(), { query, variables: { s } });
            shapes.push('title' in data.item);
            await completed;
        }

        expect(shapes).toEqual([false, true, false, true]);
    });

    test('keeps the fragments of a document without conditions intact across runs', async () => {
        type Data = { item: { title: Promise<string>; detail: Promise<{ text: string }> } };
        const query = doc<Data>('{ item { id ... @defer { title ... @defer { detail { text } } } } }');

        for (let round = 0; round < 3; round++) {
            const { data } = await run(page(), { query });
            expect(await data.item.title).toBe('title i1');
            expect(await data.item.detail).toEqual({ text: 'text' });
        }
    });

    test('keeps a deferred fragment spread intact across runs, also with a nested one inside', async () => {
        type Data = { item: { title: Promise<string>; detail: Promise<{ text: string }> } };
        const query = doc<Data>(
            '{ item { id ...Title @defer } } fragment Title on Item { title ... @defer { detail { text } } }'
        );

        for (let round = 0; round < 3; round++) {
            const { data } = await run(page(), { query });
            expect(await data.item.title).toBe('title i1');
            expect(await data.item.detail).toEqual({ text: 'text' });
        }
    });

    test('reads the variable defaults of the operation each run selects', async () => {
        type Data = { items: unknown };
        const query = doc<Data>(
            'query A($on: Boolean! = true) { items @stream(initialCount: 10, if: $on) { id } } ' +
                'query B($on: Boolean! = false) { items @stream(initialCount: 10, if: $on) { id } }'
        );

        const streamed: boolean[] = [];
        for (const operationName of ['A', 'B', 'A', 'B']) {
            const { data } = await run(page(), { query, operationName });
            streamed.push(!Array.isArray(data.items));
        }

        expect(streamed).toEqual([true, false, true, false]);
    });
});

/** Engines that replay hand-made deliveries, for shapes a conforming engine does not produce for a valid query. */
describe('deliveries the engine does not normally produce', () => {
    type Obj = Record<string, unknown>;
    const accepted = () => [];

    function replaying(parts: Obj[], end: 'done' | 'hang' | Error = 'done') {
        const queue = [...parts];
        const close = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
        const results = {
            next: () => {
                if (queue.length) return Promise.resolve({ done: false as const, value: queue.shift() });
                if (end === 'done') return Promise.resolve({ done: true as const, value: undefined });
                return end === 'hang' ? new Promise<never>(() => undefined) : Promise.reject(end);
            },
            return: close,
            [Symbol.asyncIterator]: () => results,
        };
        return { results, close };
    }

    function scripted(initialResult: Obj, parts: Obj[] = [], end: 'done' | 'hang' | Error = 'done') {
        const { results, close } = replaying(parts, end);
        const executor = executorFor({
            ...engine,
            validate: accepted,
            executeIncrementally: () => Promise.resolve({ initialResult, subsequentResults: results }),
        } as unknown as Engine<object>);
        return { executor, close };
    }

    test('delivers scalar stream tails without an item selection set', async () => {
        const { executor } = scripted({ data: { gated: ['first'] }, pending: [{ id: '0', path: ['gated'] }] }, [
            { incremental: [{ id: '0', items: ['second'] }], completed: [{ id: '0' }] },
        ]);
        const { data } = await executor(page(), {
            query: doc<{ gated: Streamed<string> }>('{ gated @stream(initialCount:1) }'),
        });
        expect(data.gated.items).toEqual(['first']);
        const tail = await data.gated.next;
        expect(tail?.items).toEqual(['second']);
        expect(await tail?.next).toBeNull();
    });

    test('projects a partial result with a missing fragment and an undelivered selection', async () => {
        const partial = createInProcessExecutor<undefined, object>(
            {
                ...engine,
                validate: accepted,
                executeIncrementally: () => Promise.resolve({ data: { gated: ['ok'] } }),
            } as unknown as Engine<object>,
            {
                createContext: ({ request }) => ({ request, signal: request.signal, abort: () => undefined }),
            }
        );
        const result = await partial(page(), {
            query: parse(
                '{ gated @stream(initialCount:2) ...Missing ... @defer(label:"extra"){ hang } }'
            ) as unknown as InProcessDocument<
                unknown,
                Record<string, never>,
                { extra: Promise<unknown>; gated: Streamed<string> }
            >,
        });
        expect(result.deferred.gated.items).toEqual(['ok']);
        expect(await result.deferred.gated.next).toBeNull();
        expect(await result.deferred.extra).toStrictEqual({ hang: undefined });
    });

    test('leaves a response alone when a replay has no selected operation', async () => {
        const { executor } = scripted({ data: { gated: ['ok'] } });
        const result = await executor(page(), { query: doc('query A { gated @stream } query B { must }') });
        expect(result.data).toEqual({ gated: ['ok'] });
    });

    const deferredItem = {
        data: { item: { id: 'x' } },
        pending: [{ id: '0', path: ['item'], label: '__defer_0' }],
    };
    const titleOfItem = doc<{ item: { id: string; title: Promise<string | undefined> } }>(
        '{ item { id ... @defer { title } } }'
    );

    test.each([
        'throw',
        'return',
    ] as const)('applies a top-level error to all pending fragments and stream tails (%s)', async (errorPolicy) => {
        const deadline = new GraphQLError('Deadline exceeded', { extensions: { code: 'DEADLINE_EXCEEDED' } });
        const { executor } = scripted(
            {
                data: { ...deferredItem.data, gated: ['first'] },
                pending: [...deferredItem.pending, { id: '1', path: ['gated'] }],
            },
            [{ errors: [deadline], hasNext: false }]
        );
        const { data, completed } = await executor(page(), {
            query: doc<{ item: { title: Promise<string | undefined> }; gated: Streamed<string> }>(
                '{ item { id ... @defer { title } } gated @stream(initialCount: 1) }'
            ),
            errorPolicy,
        });

        if (!data) throw new Error('expected initial data');
        expect(data.gated.items).toEqual(['first']);
        if (errorPolicy === 'throw') {
            await expect(data.item.title).rejects.toBe(deadline);
            await expect(data.gated.next).rejects.toBe(deadline);
            expect(await completed).toEqual([]);
        } else {
            await expect(data.item.title).resolves.toBeUndefined();
            await expect(data.gated.next).resolves.toBeNull();
            expect(await completed).toEqual([deadline]);
        }
    });

    test('collects a top-level error when every delivery has already settled', async () => {
        const deadline = new GraphQLError('Deadline exceeded');
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', data: { title: 'delivered' } }], completed: [{ id: '0' }] },
            { errors: [deadline], hasNext: false },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        expect(await completed).toEqual([deadline]);
        expect(await data.item.title).toBe('delivered');
    });

    test('settles the fields of a nested fragment with undefined when the stream ends before its parent completes', async () => {
        type Item = { title: Promise<string | undefined>; detail: Promise<unknown> };
        const { executor } = scripted(deferredItem);

        const { data, completed } = await executor(page(), {
            query: doc<{ item: Item }>('{ item { id ... @defer { title ... @defer { detail { text } } } } }'),
        });

        expect(await data.item.title).toBeUndefined();
        expect(await data.item.detail).toBeUndefined();
        expect(await completed).toEqual([]);
    });

    test('arms multiple child fragments when their parent first appears in the same patch batch', async () => {
        const { executor } = scripted({ data: {}, pending: [{ id: 'p', path: [], label: 'parent' }] }, [
            {
                pending: [
                    { id: 'a', path: ['item'], label: 'first' },
                    { id: 'b', path: ['item'], label: 'second' },
                ],
                incremental: [
                    { id: 'p', data: { item: { id: 'x' } } },
                    { id: 'b', data: { late: 'second' } },
                    { id: 'a', data: { title: 'first' } },
                ],
                completed: [{ id: 'p' }, { id: 'a' }, { id: 'b' }],
            },
        ]);
        const { data } = await executor(page(), {
            query: doc<{ item: Promise<{ title: Promise<string>; late: Promise<string> }> }>(
                '{... @defer(label:"parent") {item{id ... @defer(label:"first"){title} ... @defer(label:"second"){late}}}}'
            ),
        });
        const item = await data.item;
        expect(item.title).toBeInstanceOf(Promise);
        expect(item.late).toBeInstanceOf(Promise);
        expect(await Promise.all([item.title, item.late])).toEqual(['first', 'second']);
    });

    test('ignores deliveries and completions for ids it never announced', async () => {
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: 'unknown', data: { title: 'lost' } }], completed: [{ id: 'unknown' }, { id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        expect(await data.item.title).toBeUndefined();
        expect(await completed).toEqual([]);
    });

    test('keeps a delivered __proto__ key an own property of the object it arrives in, and leaves Object.prototype alone', async () => {
        const { executor } = scripted(deferredItem, [
            {
                incremental: [{ id: '0', data: JSON.parse('{ "title": "t", "__proto__": { "polluted": true } }') }],
                completed: [{ id: '0' }],
            },
        ]);

        try {
            const { data } = await executor(page(), { query: titleOfItem });

            expect(await data.item.title).toBe('t');
            expect(Object.getOwnPropertyDescriptor(data.item, '__proto__')?.value).toEqual({ polluted: true });
            expect(Object.getPrototypeOf(data.item)).toBe(Object.prototype);
            expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
        } finally {
            delete (Object.prototype as Obj).polluted;
        }
    });

    test('ignores items delivered to a pending that has no stream', async () => {
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', items: ['stray'] }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        expect(await data.item.title).toBeUndefined();
        expect(await completed).toEqual([]);
    });

    test('drops the chunks that follow a chunk that failed the stream', async () => {
        type Rows = { rows: { items: { id: number }[]; next: Promise<unknown> } };
        const { executor } = scripted({ data: { rows: [{ id: 0 }] }, pending: [{ id: '0', path: ['rows'] }] }, [
            { incremental: [{ id: '0', items: [{ id: 1 }], errors: [new GraphQLError('chunk failed')] }] },
            { incremental: [{ id: '0', items: [{ id: 2 }] }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), {
            query: doc<Rows>('{ rows @stream(initialCount: 1) { id } }'),
        });

        await expect(data.rows.next).rejects.toThrow('chunk failed');
        expect(data.rows.items).toEqual([{ id: 0 }]);
        expect(await completed).toEqual([]);
    });

    test.each([
        'throw',
        'return',
    ] as const)('collects the errors of the chunks that follow a chunk that failed the stream (%s)', async (policy) => {
        type Rows = { rows: { items: { id: number }[]; next: Promise<unknown> } };
        const { executor } = scripted({ data: { rows: [{ id: 0 }] }, pending: [{ id: '0', path: ['rows'] }] }, [
            { incremental: [{ id: '0', items: [{ id: 1 }], errors: [new GraphQLError('first chunk failed')] }] },
            { incremental: [{ id: '0', items: [{ id: 2 }], errors: [new GraphQLError('second chunk failed')] }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), {
            query: doc<Rows>('{ rows @stream(initialCount: 1) { id } }'),
            errorPolicy: policy,
        });

        const { next } = (data as Rows).rows;
        if (policy === 'throw') await expect(next).rejects.toThrow('first chunk failed');
        else expect(((await next) as { items: unknown[] }).items).toEqual([{ id: 1 }]);
        expect((await completed).map((error) => error.message)).toEqual(
            policy === 'throw' ? ['second chunk failed'] : ['first chunk failed', 'second chunk failed']
        );
    });

    test('closes the stream and throws when the initial part fails but more parts are announced', async () => {
        const { executor, close } = scripted({
            data: { item: null },
            errors: [new GraphQLError('initial failed')],
            pending: [{ id: '0', path: [], label: '__defer_0' }],
        });

        await expect(executor(page(), { query: titleOfItem })).rejects.toThrow('initial failed');
        expect(close).toHaveBeenCalledOnce();
    });

    test('rejects the pending promises and closes the stream when the delivery itself fails', async () => {
        const { executor, close } = scripted(deferredItem, [], new Error('transport'));

        const { data, completed } = await executor(page(), { query: titleOfItem });

        await expect(data.item.title).rejects.toThrow('transport');
        expect(await completed).toEqual([]);
        expect(close).toHaveBeenCalledOnce();
    });

    test('rejects the call when the page request aborts while the engine starts executing', async () => {
        const controller = new AbortController();
        const starting = executorFor({
            ...engine,
            executeIncrementally: () => {
                controller.abort(new Error('during start'));
                return new Promise(() => undefined);
            },
        } as unknown as Engine<object>);

        await expect(starting(page(controller.signal), { query: doc('{ item { id } }') })).rejects.toThrow(
            'during start'
        );
    });

    test('settles a delivery that the page request aborts right after the engine answered', async () => {
        const controller = new AbortController();
        const { results, close } = replaying([], 'hang');
        const racing = executorFor({
            ...engine,
            executeIncrementally: () =>
                new Promise((resolve) =>
                    setTimeout(() => {
                        resolve({ initialResult: deferredItem, subsequentResults: results });
                        queueMicrotask(() => controller.abort(new Error('late')));
                    }, 0)
                ),
        } as unknown as Engine<object>);

        const { data, completed } = await racing(page(controller.signal), { query: titleOfItem });

        await expect(data.item.title).rejects.toThrow('late');
        expect(await completed).toEqual([]);
        expect(close).toHaveBeenCalledOnce();
    });

    test('ignores a defer whose label or fragment it cannot resolve', async () => {
        const { executor } = scripted({ data: { item: { id: 'x' } }, pending: [] });

        const { data } = await executor(page(), {
            query: doc<{ item: { id: string } }>(
                '{ item { id ... @defer(label: $label) { title } ...Missing @defer ... @defer { ...Missing } } }'
            ),
        });

        expect(data).toEqual({ item: { id: 'x' } });
    });

    test('ignores a nested defer whose label or fragment it cannot resolve', async () => {
        const { executor } = scripted({ data: { item: { id: 'x' } }, pending: [] });

        const { data } = await executor(page(), {
            query: doc<{ item: { id: string } }>(
                '{ item { id ... @defer { title ...Missing @defer ... @defer(label: $label) { detail { text } } } } }'
            ),
        });

        expect(data).toEqual({ item: { id: 'x' } });
    });

    test('adds the data of a delivery whose fragment it does not know', async () => {
        const { executor } = scripted({ data: { item: { id: 'x' } }, pending: [{ id: '0', path: ['item'] }] }, [
            { incremental: [{ id: '0', data: { title: 'added' } }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data } = await executor(page(), { query: doc<{ item: { id: string } }>('{ item { id } }') });

        await vi.waitFor(() => expect(data.item).toEqual({ id: 'x', title: 'added' }));
    });

    test('keeps delivered data whose shape differs from the data it meets', async () => {
        const { executor } = scripted(
            {
                data: { record: { x: 1 }, text: 'str', list: [1] },
                pending: [{ id: '0', path: [], label: '__defer_0' }],
            },
            [
                {
                    incremental: [
                        { id: '0', data: { record: 'now text', text: { n: 1 }, list: { m: 1 }, none: null } },
                    ],
                },
                { completed: [{ id: '0' }] },
            ]
        );

        const { data } = await executor(page(), {
            query: doc<Obj>('{ record { x } text list ... @defer { other } }'),
        });

        await vi.waitFor(() => expect(data).toHaveProperty('none', null));
        expect(data).toEqual({
            record: { x: 1 },
            text: 'str',
            list: [1],
            other: expect.any(Promise),
            none: null,
        });
        expect(await (data as { other: Promise<unknown> }).other).toBeUndefined();
    });

    test('keeps the value of a settled promise and collects the error that completes its fragment afterwards', async () => {
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', data: { title: 't' } }] },
            { completed: [{ id: '0', errors: [new GraphQLError('late failure')] }] },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        expect(await data.item.title).toBe('t');
        expect((await completed).map((error) => error.message)).toEqual(['late failure']);
    });

    test('rejects a promise with the first error it receives and collects the errors that follow', async () => {
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', data: {}, errors: [new GraphQLError('first failure')] }] },
            { completed: [{ id: '0', errors: [new GraphQLError('second failure')] }] },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        await expect(data.item.title).rejects.toThrow('first failure');
        expect((await completed).map((error) => error.message)).toEqual(['second failure']);
    });

    test('hands shared fields only to still pending fragments announced after another row fails', async () => {
        const { executor } = scripted(
            {
                data: { items: [{ id: 'a' }, { id: 'b' }] },
                pending: [
                    { id: '0', path: ['items', 0], label: 'main' },
                    { id: '1', path: ['items', 1], label: 'main' },
                ],
            },
            [
                { completed: [{ id: '0', errors: [new GraphQLError('first failed')] }] },
                {
                    pending: [
                        { id: '2', path: ['items', 1], label: 'old' },
                        { id: '3', path: ['items', 1], label: 'replacement' },
                    ],
                    completed: [{ id: '2' }, { id: '1', errors: [new GraphQLError('second failed')] }],
                },
                { completed: [{ id: '3', errors: [new GraphQLError('replacement failed')] }] },
            ]
        );
        const { data } = await executor(page(), {
            query: doc<{ items: Array<{ title: Promise<string> }> }>(`{
                items {
                    id
                    ... @defer(label:"main") { title }
                    ... @defer(label:"old") { title }
                    ... @defer(label:"replacement") { title }
                }
            }`),
        });
        await expect(data.items[0].title).rejects.toThrow('first failed');
        await expect(data.items[1].title).rejects.toThrow('replacement failed');
    });

    test('hands a failed fragment’s field only to a fragment at the same object', async () => {
        type Side = { id: string; required: Promise<string> };
        const { executor } = scripted(
            {
                data: { a: { id: 'x' }, b: { id: 'y' } },
                pending: [
                    { id: '0', path: ['a'], label: '__defer_0' },
                    { id: '1', path: ['b'], label: '__defer_1' },
                ],
            },
            [
                { incremental: [{ id: '1', data: { required: 'ok' } }] },
                { completed: [{ id: '0', errors: [new GraphQLError('a failed')] }, { id: '1' }] },
            ]
        );

        const { data } = await executor(page(), {
            query: doc<{ a: Side; b: Side }>(
                '{ a: item { id ... @defer { required } } b: item { id ... @defer { required } } }'
            ),
        });

        await expect(data.a.required).rejects.toThrow('a failed');
        expect(await data.b.required).toBe('ok');
    });

    test('tells apart object paths whose keys join to the same text without a separator', async () => {
        type Data = { a: { b: { y: number; title: Promise<string> } }; ab: { x: number } };
        const { executor } = scripted(
            {
                data: { a: { b: { y: 2 } }, ab: { x: 1 } },
                pending: [{ id: '0', path: ['a', 'b'], label: '__defer_0' }],
            },
            [{ incremental: [{ id: '0', data: { title: 't' } }] }, { completed: [{ id: '0' }] }]
        );

        const { data } = await executor(page(), {
            query: doc<Data>('{ a { b { y ... @defer { title } } } ab { x } }'),
        });

        expect(await data.a.b.title).toBe('t');
        expect(data.ab).toEqual({ x: 1 });
    });

    test('treats a stream condition it cannot evaluate as enabled', async () => {
        type Rows = { items: { items: { id: string }[]; next: Promise<unknown> } };
        const { executor } = scripted({ data: { items: [{ id: 'a' }] }, pending: [] });

        const odd = await executor(page(), { query: doc<Rows>('{ items @stream(if: 1) { id } }') });
        const unset = await executor(page(), {
            query: doc<Rows>('query ($on: Boolean) { items @stream(if: $on) { id } }'),
        });

        expect(await odd.data.items.next).toBeNull();
        expect(await unset.data.items.next).toBeNull();
    });

    test('merges delivered objects and lists into the ones already in the tree', async () => {
        const { executor } = scripted(
            {
                data: { record: { x: 1 }, list: [{ a: 1 }, { a: 2 }] },
                pending: [{ id: '0', path: [], label: '__defer_0' }],
            },
            [
                {
                    incremental: [{ id: '0', data: { record: { y: 2 }, list: [{ b: 1 }, { b: 2 }] } }],
                },
                { completed: [{ id: '0' }] },
            ]
        );

        const { data, completed } = await executor(page(), {
            query: doc<Obj>('{ record { x } list { a } ... @defer { other } }'),
        });
        await completed;

        expect(data).toEqual({
            record: { x: 1, y: 2 },
            list: [
                { a: 1, b: 1 },
                { a: 2, b: 2 },
            ],
            other: expect.any(Promise),
        });
        expect(await (data as { other: Promise<unknown> }).other).toBeUndefined();
    });

    test('merges later deliveries into an object a deferred field already holds and ignores other shapes', async () => {
        type Data = { item: { detail: Promise<Obj> } };
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', data: { detail: { text: 't' } } }] },
            { incremental: [{ id: '0', data: { detail: { more: 'm' } } }] },
            { incremental: [{ id: '0', data: { detail: 'scalar' } }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), {
            query: doc<Data>('{ item { id ... @defer { detail { text more } } } }'),
        });
        await completed;

        expect(await data.item.detail).toEqual({ text: 't', more: 'm' });
    });

    test('keeps the first value a deferred field receives when one part delivers it twice', async () => {
        const { executor } = scripted(deferredItem, [
            {
                incremental: [
                    { id: '0', data: { title: 'first' } },
                    { id: '0', data: { title: { second: true } } },
                ],
            },
            { completed: [{ id: '0' }] },
        ]);

        const { data } = await executor(page(), { query: titleOfItem });

        expect(await data.item.title).toBe('first');
    });

    test('leaves a list behind a deferred field alone when a stream is announced for it without a stream selection', async () => {
        type Data = { rows: Promise<{ id: number }[]> };
        const { executor } = scripted({ data: {}, pending: [{ id: '0', path: [], label: '__defer_0' }] }, [
            {
                pending: [{ id: '1', path: ['rows'] }],
                incremental: [{ id: '0', data: { rows: [{ id: 1 }] } }],
            },
            { completed: [{ id: '1' }, { id: '0' }] },
        ]);

        const { data } = await executor(page(), { query: doc<Data>('{ ... @defer { rows { id } } }') });

        expect(await data.rows).toEqual([{ id: 1 }]);
    });

    test('keeps the data when the document names no operation it can walk', async () => {
        const { executor } = scripted({ data: { item: { id: 'x' } }, pending: [] });

        const { data } = await executor(page(), {
            query: doc<{ item: { id: string } }>('query A { item { id } } query B { items { id } }'),
        });

        expect(data).toEqual({ item: { id: 'x' } });
    });

    test('ignores data delivered to a path that is not in the tree', async () => {
        const { executor } = scripted(deferredItem, [
            { incremental: [{ id: '0', subPath: ['missing'], data: { title: 'lost' } }] },
            { completed: [{ id: '0' }] },
        ]);

        const { data, completed } = await executor(page(), { query: titleOfItem });

        expect(await data.item.title).toBeUndefined();
        expect(data.item).not.toHaveProperty('missing');
        expect(await completed).toEqual([]);
    });

    test('drops a plain result the engine produces after the page request aborted', async () => {
        const controller = new AbortController();
        let finish!: () => void;
        const late = executorFor({
            ...engine,
            executeIncrementally: () =>
                new Promise((resolve) => {
                    finish = () => resolve({ data: { item: { id: 'x' } } });
                }),
        } as unknown as Engine<object>);
        const outcome = expect(late(page(controller.signal), { query: doc('{ item { id } }') })).rejects.toThrow(
            'gone'
        );
        controller.abort(new Error('gone'));
        await outcome;

        finish();

        await new Promise((resolve) => setTimeout(resolve, 0));
    });
});

describe('generated defer labels', () => {
    type Chunk<T> = { items: T[]; next: Promise<Chunk<T> | null> };
    type Data = { item: { id: string; title: Promise<string> }; items: Chunk<{ id: string }> };

    const labelsOf = (document: DocumentNode) => {
        const labels: string[] = [];
        visit(document, {
            Directive(node) {
                const label = node.arguments?.find((argument) => argument.name.value === 'label')?.value;
                if (label?.kind === Kind.STRING) labels.push(label.value);
            },
        });
        return labels;
    };
    const query = doc<Data>(
        '{ item { id ... @defer { title } } items @stream(initialCount: 0, label: "__defer_0") { id } }'
    );

    test('never equals a label a @stream of the document uses', async () => {
        const spied = createEngine<object>({ schema });
        const execute = vi.spyOn(spied, 'executeIncrementally');

        const { data } = await executorFor(spied)(page(), { query });

        const labels = labelsOf(execute.mock.calls[0]?.[0].document as DocumentNode);
        expect(labels).toHaveLength(2);
        expect(new Set(labels).size).toBe(2);
        expect(await data.item.title).toBe('title i1');
        const ids: string[] = [];
        for (let chunk: Chunk<{ id: string }> | null = data.items; chunk; chunk = await chunk.next)
            ids.push(...chunk.items.map(({ id }) => id));
        expect(ids).toEqual(['a', 'b', 'c']);
    });

    test('labels a document once per executor, however often it runs', async () => {
        const spied = createEngine<object>({ schema });
        const execute = vi.spyOn(spied, 'executeIncrementally');
        const again = executorFor(spied);

        await again(page(), { query });
        await again(page(), { query });

        const [first, second] = execute.mock.calls.map(([args]) => args.document);
        expect(second).toBe(first);
    });
});

describe('against graphql-js on shared fields and errors', () => {
    type Merged = { data: unknown; errors: string[] };
    type Chunk<T> = { items: T[]; next: Promise<Chunk<T> | null> };

    const describeError = (error: { message: string; path?: ReadonlyArray<string | number> }) =>
        `${error.message}@${error.path?.join('.') ?? ''}`;

    /** Merges `incoming` into `target`: objects by key, lists by index. */
    const mergeInto = (target: Record<string, unknown>, incoming: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(incoming)) {
            const existing = target[key];
            if (typeof existing === 'object' && existing && typeof value === 'object' && value) {
                mergeInto(existing as Record<string, unknown>, value as Record<string, unknown>);
            } else target[key] = value;
        }
    };

    /** What graphql-js delivers for `source` on the test schema, merged by the incremental delivery format. */
    async function oracleOf(source: string): Promise<Merged> {
        const result = await experimentalExecuteIncrementally({ schema, document: parse(source) });
        if (!('initialResult' in result))
            return { data: result.data, errors: (result.errors ?? []).map(describeError) };
        const data = structuredClone(result.initialResult.data) as Record<string, unknown>;
        const errors = [...(result.initialResult.errors ?? [])];
        const paths = new Map<string, ReadonlyArray<string | number>>();
        const note = (pending: ReadonlyArray<{ id: string; path: ReadonlyArray<string | number> }> | undefined) =>
            pending?.forEach(({ id, path }) => paths.set(id, path));
        note(result.initialResult.pending);
        for await (const part of result.subsequentResults) {
            note(part.pending);
            for (const entry of part.incremental ?? []) {
                errors.push(...(entry.errors ?? []));
                const at = [...(paths.get(entry.id) ?? [])];
                if ('items' in entry) {
                    const list = at.reduce<any>((node, key) => node[key], data);
                    list.push(...structuredClone(entry.items));
                } else {
                    const node = [...at, ...(entry.subPath ?? [])].reduce<any>((n, key) => n[key], data);
                    mergeInto(node, structuredClone(entry.data));
                }
            }
            for (const entry of part.completed ?? []) errors.push(...(entry.errors ?? []));
        }
        return { data, errors: errors.map(describeError) };
    }

    /** Follows promises and streamed lists to the end; a rejection leaves `undefined` and is recorded. */
    async function settleAll(value: unknown, rejected: Set<GraphQLError>): Promise<unknown> {
        if (value instanceof Promise) {
            try {
                return await settleAll(await value, rejected);
            } catch (error) {
                rejected.add(error as GraphQLError);
                return undefined;
            }
        }
        if (Array.isArray(value)) return Promise.all(value.map((item) => settleAll(item, rejected)));
        if (typeof value === 'object' && value !== null) {
            if ('items' in value && 'next' in value) {
                const items: unknown[] = [];
                try {
                    for (let chunk = value as Chunk<unknown> | null; chunk; chunk = await chunk.next) {
                        items.push(...(await Promise.all(chunk.items.map((item) => settleAll(item, rejected)))));
                    }
                } catch (error) {
                    rejected.add(error as GraphQLError);
                }
                return items;
            }
            return Object.fromEntries(
                await Promise.all(
                    Object.entries(value).map(async ([key, item]) => [key, await settleAll(item, rejected)])
                )
            );
        }
        return value;
    }

    const clean = (value: unknown): unknown =>
        Array.isArray(value)
            ? value.map(clean)
            : typeof value === 'object' && value !== null
              ? Object.fromEntries(
                    Object.entries(value)
                        .filter(([, item]) => item !== undefined)
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([key, item]) => [key, clean(item)])
                )
              : value;

    /** What the loader delivers for `source`: the data, and where each error went. */
    async function loaderOf(source: string, errorPolicy: 'throw' | 'return') {
        const rejected = new Set<GraphQLError>();
        const result = await run(page(), { query: doc<unknown>(source), errorPolicy });
        const completed = await result.completed;
        const data = clean(await settleAll(result.data, rejected));
        return {
            data,
            rejected: [...rejected].map(describeError),
            completed: completed.map(describeError),
            initial: (result.errors ?? []).map(describeError),
        };
    }

    /** The loader against the oracle: the errors where they went, and the data once the delivery ended. */
    async function agrees(source: string, errorPolicy: 'throw' | 'return', { data = true } = {}) {
        const oracle = await oracleOf(source);
        const got = await loaderOf(source, errorPolicy);
        const errors = (list: string[]) => [...list].sort();
        expect({
            errors: errors([...got.initial, ...got.rejected, ...got.completed]),
            ...(data && { data: got.data }),
        }).toEqual({ errors: errors(oracle.errors), ...(data && { data: clean(oracle.data) }) });
    }

    const POLICIES = ['throw', 'return'] as const;

    test.each(
        POLICIES
    )('delivers a field a failed fragment shares with a fragment announced next to a survivor (%s)', async (policy) => {
        await agrees(
            '{ item { id ... @defer(label: "P") { soonRequired title } ... @defer(label: "R") { soon ... @defer(label: "N") { title late } } } }',
            policy
        );
    });

    test.each(POLICIES)('keeps a shared field whichever fragment creates its promise first (%s)', async (policy) => {
        await agrees(
            '{ item { id ... @defer(label: "P") { late required } ... @defer(label: "Q") { late } } }',
            policy
        );
        await agrees(
            '{ item { id ... @defer(label: "Q") { late } ... @defer(label: "P") { late required } } }',
            policy
        );
    });

    test.each(POLICIES)('accounts once for each error of fragments that fail alike (%s)', async (policy) => {
        await agrees('{ item { id ... @defer(label: "P") { required } ... @defer(label: "Q") { required } } }', policy);
    });

    test.each(POLICIES)('accounts for the errors of every chunk of a stream (%s)', async (policy) => {
        await agrees('{ slowRows @stream(initialCount: 0) { id flaky2 } }', policy, { data: policy === 'return' });
    });
});

describe('documents without @defer and @stream', () => {
    test('return the data as plain objects and arrays', async () => {
        const result = await run(page(), { query: doc<{ items: Array<{ id: string }> }>('{ items { id } }') });
        expect(result.data.items.length).toBeGreaterThan(0);
        expect(Object.getPrototypeOf(result.data)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(result.data.items[0])).toBe(Object.prototype);
        await expect(result.completed).resolves.toEqual([]);
    });

    test('are plain when they use other directives', async () => {
        const result = await run(page(), {
            query: doc<{ item: { id: string } }>('{ item @include(if: true) { id } }'),
        });
        expect(result.data).toEqual({ item: { id: 'i1' } });
        expect(Object.getPrototypeOf(result.data.item)).toBe(Object.prototype);
    });
});

describe('a failed initial result of a document with @defer', () => {
    test('has no data under the return policy', async () => {
        const result = await run(page(), {
            query: doc('{ must ... @defer { item { id } } }'),
            errorPolicy: 'return',
        });
        expect(result.data).toBeNull();
        expect(result.errors?.length).toBeGreaterThan(0);
        await result.completed;
    });
});

describe('scalars that serialize to class instances', () => {
    // A scalar's serialized value is not always JSON: `DateTime` of graphql-scalars is a `Date`, `Byte` a `Buffer`.
    const instant = new GraphQLScalarType({ name: 'Instant', coerceOutputValue: (value) => value });
    const when = new Date('2026-01-02T03:04:05.000Z');
    const bytes = Buffer.from('hi');
    const scalarEngine = createEngine<object>({
        schema: composeSchema({
            typeDefs: /* GraphQL */ `
                scalar Instant
                type Event {
                    id: ID!
                    at: Instant
                    data: Instant
                    later: Instant
                }
                type Query {
                    event: Event
                    events: [Event!]!
                }
            `,
            resolvers: {
                Instant: instant,
                Event: { later: async (parent: object) => (await together(parent), when) },
                Query: {
                    event: () => ({ id: 'e1', at: when, data: bytes }),
                    events: () => [{ id: 'e1', at: when, data: bytes }],
                },
            },
        }),
    });
    const runScalars = executorFor(scalarEngine);

    test('keep their value in the initial data', async () => {
        const { data } = await runScalars(page(), {
            query: doc<{ event: { at: Date; data: Buffer } }>('{ event { at data } }'),
        });
        expect(data.event.at).toBe(when);
        expect(data.event.data).toBe(bytes);
    });

    test('keep their value in the initial data of a document with @defer', async () => {
        const { data } = await runScalars(page(), {
            query: doc<{ event: { at: Date; id: Promise<string> } }>('{ event { at ... @defer { id } } }'),
        });
        expect(data.event.at).toBe(when);
    });

    test('keep their value in a deferred field and in a deferred fragment merged into delivered data', async () => {
        const { data } = await runScalars(page(), {
            query: doc<{ event: { id: string; later: Promise<Date>; at: Promise<Date> } }>(
                '{ event { id later ... @defer { at } } }'
            ),
        });
        expect(await data.event.later).toBe(when);
        expect(await data.event.at).toBe(when);
    });

    test('keep their value in streamed items', async () => {
        const { data } = await runScalars(page(), {
            query: doc<{ events: Streamed<{ at: Date }> }>('{ events @stream(initialCount: 0) { at } }'),
        });
        const first = await data.events.next;
        expect(first?.items[0]?.at).toBe(when);
    });
});

describe('public incremental delivery', () => {
    const execute = createInProcessExecutor<undefined, object>(engine, {
        createContext: ({ request }) => ({ request, signal: request.signal, abort: () => undefined }),
    });
    const query = <D, V = Record<string, never>>(text: string) =>
        parse(text) as unknown as InProcessDocument<unknown, V, D>;

    test('keeps cached plans separate by operation and creates fresh promises per execution', async () => {
        const document = query<{ item: Record<string, Promise<unknown>> }>(`
          query A { item { id ... @defer(label:"first"){title} } }
          query B { item { id ... @defer(label:"second"){late} } }
        `);
        const runNamed = (operationName: string) => execute(page(), { query: document, operationName });
        const first = await runNamed('A');
        const second = await runNamed('B');
        const again = await runNamed('A');
        expect(Object.keys(second.deferred.item)).toEqual(['second']);
        expect(again.deferred.item.first).not.toBe(first.deferred.item.first);
        expect(await again.deferred.item.first).toEqual({ title: 'title i1' });
        expect(await second.deferred.item.second).toEqual({ late: 'late' });
    });

    test('re-evaluates delivery conditions on a reused document', async () => {
        const document = query<
            { item: { titlePart?: Promise<unknown> }; items?: Streamed<unknown> },
            { later: boolean }
        >(`
          query Mixed($later:Boolean!) {
            item {id ... @defer(label:"titlePart",if:$later){title}}
            items @stream(initialCount:1,if:$later){id}
          }
        `);
        for (const later of [true, false, true]) {
            const { deferred, completed } = await execute(page(), { query: document, variables: { later } });
            expect(!!deferred.item.titlePart).toBe(later);
            expect(!!deferred.items?.next).toBe(later);
            await completed;
        }
    });

    test('returns a plain snapshot and groups aliased fields independently of a stalled sibling', async () => {
        const controller = new AbortController();
        const result = await execute(page(controller.signal), {
            query: query<{
                primary: { summary: Promise<{ name: string; detail: { text: string } }>; delayed: Promise<unknown> };
            }>(`{ primary:item { id ... @defer(label:"delayed") { slow }
            ... @defer(label:"summary") { name:title detail { text } } } }`),
        });
        const expected = { primary: { id: 'i1' } };
        expect(result.data).toEqual(expected);
        expect(result.deferred.primary.summary).toBeInstanceOf(Promise);
        expect(await result.deferred.primary.summary).toEqual({ name: 'title i1', detail: { text: 'text' } });
        controller.abort(new Error('gone'));
        await expect(result.deferred.primary.delayed).rejects.toThrow('gone');
        expect(await result.completed).toEqual([]);
        expect(result.data).toEqual(expected);
    });

    test('preserves sparse indices, aliases and fragment spread labels', async () => {
        const result = await execute(page(), {
            query: query<{ rows: Array<{ info: Promise<{ name: string }> } | null> }>(
                '{ rows:sparse { id ...Info @defer(label:"info") } } fragment Info on Item { name:title }'
            ),
        });
        expect(result.data).toEqual({ rows: [{ id: 'a' }, null, { id: 'c' }] });
        expect(await Promise.all(result.deferred.rows.map((row) => (row ? row.info : Promise.resolve(null))))).toEqual([
            { name: 'title a' },
            null,
            { name: 'title c' },
        ]);
    });

    test.each([
        [true, true],
        [false, true],
        [true, false],
    ])('evaluates defer=%s and include=%s', async (later, show) => {
        const result = await execute(page(), {
            query: query<{ item: { info?: Promise<{ title: string }> } }, { later: boolean; show: boolean }>(
                'query($later:Boolean!, $show:Boolean!){item{id ... @include(if:$show) @defer(if:$later,label:"info"){title}}}'
            ),
            variables: { later, show },
        });
        expect(result.data).toEqual({ item: show && !later ? { id: 'i1', title: 'title i1' } : { id: 'i1' } });
        if (later && show) expect(await result.deferred.item.info).toEqual({ title: 'title i1' });
        else expect(result.deferred.item).toEqual({});
    });

    test('keeps nested deliveries separate from the resolved parent payload', async () => {
        const result = await execute(page(), {
            query: query<{
                item: {
                    summary: Promise<unknown>;
                    extra: Promise<unknown>;
                    detail: Promise<{ inner: Promise<unknown> }>;
                };
            }>(
                '{ item { id ... @defer(label:"summary"){title detail{text ... @defer(label:"inner"){more}} ... @defer(label:"extra"){late}} } }'
            ),
        });
        const { summary, extra, detail } = result.deferred.item;
        expect(await summary).toEqual({ title: 'title i1', detail: { text: 'text' } });
        expect(await (await detail).inner).toEqual({ more: 'more' });
        expect(await extra).toEqual({ late: 'late' });
    });

    test('preserves null rows and projects streams delivered inside a fragment', async () => {
        const { deferred } = await execute(page(), {
            query: query<{ rowsPart: Promise<unknown>; sparse: Promise<Streamed<unknown>> }>(
                '{ ... @defer(label:"rowsPart") { sparse @stream(initialCount:2) {id ... @defer(label:"info"){title}} } }'
            ),
        });
        expect(await deferred.rowsPart).toEqual({});
        const rows = await deferred.sparse;
        expect(rows.items[1]).toBeNull();
        expect((await rows.next)?.items[0]).toMatchObject({ data: { id: 'c' } });
    });

    test('returns a null projection for a failed non-null root', async () => {
        const result = await execute(page(), {
            query: query<unknown>('{ must ... @defer { items {id} } }'),
            errorPolicy: 'return',
        });
        expect(result.data).toBeNull();
        expect(result.deferred).toBeNull();
        expect(result.errors?.[0].message).toContain('must failed');
    });

    test('includes eager fields repeated in a fragment and inlines disabled descendants', async () => {
        const { deferred } = await execute(page(), {
            query: query<{ item: { info: Promise<unknown> } }>(
                '{ item { id ... @defer(label:"info") { id ... @defer(if:false) { title } } } }'
            ),
        });
        expect(await deferred.item.info).toEqual({ id: 'i1', title: 'title i1' });
    });

    test.each([0, 10])('rejects label collisions even when the stream fits its initial count of %i', async (count) => {
        await expect(
            execute(page(), {
                query: query<unknown>(
                    `{ __typename items @stream(initialCount:${count}) {id} ... @defer(label:"items"){ __typename } }`
                ),
            })
        ).rejects.toThrow('conflicts with a deferred response path');
    });

    test('keeps stream items plain when a literal condition excludes the only nested defer', async () => {
        const { deferred } = await execute(page(), {
            query: query<{ items: Streamed<{ id: string }> }>(`{
                items @stream(initialCount:1) {
                    id
                    ... @skip(if:true) @defer(label:"info") { title }
                    ... @include(if:false) { ... @defer(label:"extra") { late } }
                }
            }`),
        });
        expect(deferred.items.items[0]).toEqual({ id: 'a' });
        expect((await deferred.items.next)?.items[0]).toEqual({ id: 'b' });
    });

    test('keeps stream item pairs when a variable excludes a nested defer', async () => {
        const { deferred } = await execute(page(), {
            query: query<{ items: Streamed<unknown> }, { skip: boolean }>(`query Rows($skip:Boolean!) {
                items @stream(initialCount:1) { id ... @skip(if:$skip) @defer(label:"info") { title } }
            }`),
            variables: { skip: true },
        });
        expect(deferred.items.items[0]).toEqual({ data: { id: 'a' }, deferred: {} });
        expect((await deferred.items.next)?.items[0]).toEqual({ data: { id: 'b' }, deferred: {} });
    });

    test('keeps stream item pairs when a variable hides the parent of a deferred selection', async () => {
        const { deferred } = await execute(page(), {
            query: query<{ items: Streamed<unknown> }, { show: boolean }>(`query Rows($show:Boolean!) {
                items @stream(initialCount:1) {
                    id
                    detail @include(if:$show) { text ... @defer(label:"extra") { more } }
                }
            }`),
            variables: { show: false },
        });
        expect(deferred.items.items[0]).toEqual({ data: { id: 'a' }, deferred: {} });
        expect((await deferred.items.next)?.items[0]).toEqual({ data: { id: 'b' }, deferred: {} });
    });

    test('keeps a skipped fragment inactive when another selection supplies its parent', async () => {
        const document = query<{ item: { info?: Promise<unknown> } }, { show: boolean }>(`
            query Alternate($show:Boolean!) {
                item @include(if:$show) { id ... @defer(label:"info") { title } }
                item @skip(if:$show) { id }
            }
        `);
        const hidden = await execute(page(), { query: document, variables: { show: false } });
        expect(hidden.data).toEqual({ item: { id: 'i1' } });
        expect(hidden.deferred.item).toEqual({});
        const shown = await execute(page(), { query: document, variables: { show: true } });
        expect(await shown.deferred.item.info).toEqual({ title: 'title i1' });
    });

    test('separates stream chunks and their nested fragment promises', async () => {
        const result = await execute(page(), {
            query: query<{ items: Streamed<{ data: { id: string }; deferred: { info: Promise<unknown> } }> }>(
                '{items @stream(initialCount:1){id ... @defer(label:"info"){title}}}'
            ),
        });
        expect(result.data).toEqual({});
        expect(result.deferred.items.items[0]?.data).toEqual({ id: 'a' });
        expect(await result.deferred.items.items[0]?.deferred.info).toEqual({ title: 'title a' });
        const next = await result.deferred.items.next;
        expect(await next?.items[0]?.deferred.info).toEqual({ title: 'title b' });
    });

    test('propagates fragment errors under both policies', async () => {
        const operation = query<{ item: { bad: Promise<unknown>; good: Promise<unknown> } }>(
            '{item{id ... @defer(label:"bad"){boom} ... @defer(label:"good"){title}}}'
        );
        const throwing = await execute(page(), { query: operation });
        await expect(throwing.deferred.item.bad).rejects.toThrow('boom');
        expect(await throwing.deferred.item.good).toEqual({ title: 'title i1' });
        const returning = await execute(page(), { query: operation, errorPolicy: 'return' });
        expect(await returning.deferred?.item.bad).toEqual({ boom: null });
        expect(await returning.completed).toHaveLength(1);
    });

    test('preserves __proto__ as an own response key and label', async () => {
        const result = await execute(page(), {
            query: query<{ __proto__: { __proto__: Promise<unknown> } }>(
                '{__proto__:item{id ... @defer(label:"__proto__"){__proto__:title}}}'
            ),
        });
        expect(Object.hasOwn(result.deferred, '__proto__')).toBe(true);
        expect(await result.deferred.__proto__.__proto__).toEqual({ ['__proto__']: 'title i1' });
    });
});
