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
 * Parity: the same operations through the local engine and through a remote engine that talks to a Yoga server (with
 * the remote handler as its result processor) over `yoga.fetch` (no network, the way a service binding behaves) must
 * yield the same settled data and the same errors, and the effects of the executor must reach the caller.
 */
import { buildSchema, GraphQLError, parse, printSchema } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { describe, expect, test, vi } from 'vitest';
import { createEngine } from './engine';
import { createInProcessExecutor } from './in-process';
import { createRemoteEngine, type RemoteConnection, RemoteExecutorError } from './remote-engine';
import { createRemoteHandler, REMOTE_CONTENT_TYPE } from './remote-handler';
import { composeSchema } from './schema';
import type { EffectEmitter, EffectHandlers, Engine, InProcessDocument, OperationContext } from './types';

interface Effects {
    touched: { value: number };
    rows: { count: number };
    reset: void;
}
interface Services {
    emit: EffectEmitter<Effects>;
}

const counter = { touched: 0 };
const schema = composeSchema({
    typeDefs: /* GraphQL */ `
        type Query {
            item: Item
            rows: [Row!]!
            must: String!
        }
        type Mutation {
            touch: Int!
        }
        type Item {
            id: ID!
            title: String
            detail: Detail
            boom: String
        }
        type Detail {
            text: String
        }
        type Row {
            id: Int!
            flaky: String
        }
    `,
    resolvers: {
        Query: {
            item: () => ({ id: 'i1' }),
            rows: (_: unknown, __: unknown, { emit }: Services) => {
                emit('rows', { count: 6 });
                return Array.from({ length: 6 }, (_row, id) => ({ id }));
            },
            must: () => {
                throw new Error('must failed');
            },
        },
        Mutation: {
            touch: (_: unknown, __: unknown, { emit }: Services) => {
                const value = ++counter.touched;
                emit('touched', { value });
                return value;
            },
        },
        Item: {
            title: async (item: { id: string }) => {
                await new Promise((resolve) => setTimeout(resolve, 10));
                return `title ${item.id}`;
            },
            detail: () => ({}),
            boom: () => {
                throw new Error('boom');
            },
        },
        Detail: { text: () => 'text' },
        Row: {
            flaky: ({ id }: { id: number }) => {
                if (id === 4) throw new Error('row 4 failed');
                return `row ${id}`;
            },
        },
    },
});

const localEngine = createEngine<Services>({ schema });
const handler = createRemoteHandler<Effects>();

const operationContext = (request: Request) => {
    const controller = new AbortController();
    return {
        request,
        signal: AbortSignal.any([request.signal, controller.signal]),
        abort: (reason?: unknown) => controller.abort(reason),
    };
};

/** The executor: the local engine behind Yoga, with the remote handler framing the result. */
const bff = createYoga({
    schema: localEngine.schema,
    graphqlEndpoint: '/api/graphql-remote',
    landingPage: false,
    maskedErrors: false,
    context: ({ request }) => ({ ...operationContext(request), emit: handler.emitterFor(request) }),
    plugins: [
        {
            onExecute: ({ setExecuteFn }: { setExecuteFn: (execute: never) => void }) =>
                setExecuteFn(((args: Parameters<Engine<Services>['execute']>[0]) =>
                    localEngine.execute(args)) as never),
            onResultProcess: ({ request, setResultProcessor, acceptableMediaTypes }: never) => {
                if (!(request as Request).headers.get('accept')?.includes(REMOTE_CONTENT_TYPE)) return;
                (acceptableMediaTypes as string[]).push(REMOTE_CONTENT_TYPE);
                (setResultProcessor as (processor: unknown, type: string) => void)(
                    (result: never) => handler.respond(request as Request, result),
                    REMOTE_CONTENT_TYPE
                );
            },
        },
    ],
});

// The consumer knows the schema only as SDL, as it would from a published `schema.graphql`.
const contractSchema = buildSchema(printSchema(localEngine.schema));

const requests: { headers: Headers; body: string; contentType: string | null }[] = [];
const bffFetch = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    const entry = { headers: request.headers, body: await request.clone().text(), contentType: null as string | null };
    requests.push(entry);
    const response = await bff.fetch(request);
    entry.contentType = response.headers.get('content-type');
    return response;
});

const applied: { name: string; payload: unknown }[] = [];
const recordEffects: EffectHandlers<Effects, OperationContext<Services>> = {
    touched: (_context, payload) => void applied.push({ name: 'touched', payload }),
    rows: (_context, payload) => void applied.push({ name: 'rows', payload }),
    reset: (_context, payload) => void applied.push({ name: 'reset', payload }),
};
const remoteEngine = createRemoteEngine<Services, Effects>({
    schema: contractSchema,
    url: 'http://bff.internal/api/graphql-remote',
    fetch: bffFetch as typeof fetch,
    request: () => ({
        headers: { authorization: 'Bearer token-1', Accept: 'text/html', 'Content-Type': 'text/plain' },
        state: { basketId: 'b1' },
    }),
    effects: recordEffects,
});

const noEmit: Services = { emit: () => undefined };
const executorFor = (engine: Engine<Services>) =>
    createInProcessExecutor<undefined, Services>(engine, {
        createContext: ({ request }): OperationContext<Services> => ({ ...operationContext(request), ...noEmit }),
    });
const local = executorFor(localEngine);
const remote = executorFor(remoteEngine);

const doc = <T>(source: string) => parse(source) as unknown as InProcessDocument<T, Record<string, never>>;
const page = (signal?: AbortSignal) => ({ request: new Request('http://storefront/', { signal }), context: undefined });

/** Awaits every Promise and follows every `Streamed` chain, so deferred and streamed data compare by value. */
async function settle(value: unknown): Promise<unknown> {
    const resolved = await value;
    if (Array.isArray(resolved)) return Promise.all(resolved.map(settle));
    if (resolved && typeof resolved === 'object') {
        const record = resolved as Record<string, unknown>;
        if ('items' in record && 'next' in record && Object.keys(record).length === 2) {
            const items = [...(record.items as unknown[])];
            for (
                let next = (await record.next) as typeof record | null;
                next;
                next = (await next.next) as typeof record | null
            ) {
                items.push(...(next.items as unknown[]));
            }
            return Promise.all(items.map(settle));
        }
        return Object.fromEntries(
            await Promise.all(Object.entries(record).map(async ([k, v]) => [k, await settle(v)]))
        );
    }
    return resolved;
}

const bound = executorFor(
    createRemoteEngine<Services, Effects>({
        schema: contractSchema,
        url: 'service://graphql-engine/api/graphql-remote',
        request: () => ({
            headers: { authorization: 'Bearer token-1' },
            state: { basketId: 'b1' },
            resolveConnection: (target): RemoteConnection => ({
                url: new URL(target.pathname, 'https://binding.internal'),
                async fetch(input, init) {
                    const request = new Request(input, init);
                    expect(request.url).toBe(this.url.href);
                    return bff.fetch(request);
                },
            }),
        }),
        effects: recordEffects,
    })
);

async function compare(source: string, executeRemote: typeof local, errorPolicy: 'throw' | 'return' = 'throw') {
    const query = doc<Record<string, unknown>>(source);
    const run = async (execute: typeof local) => {
        try {
            const result = await execute(page(), { query, errorPolicy: errorPolicy as 'return' });
            return {
                data: await settle(result.data),
                deferred: await settle(result.deferred),
                errors: (await result.completed).map((error) => error.message),
            };
        } catch (error) {
            return { thrown: (error as Error).message };
        }
    };
    return { local: await run(local), remote: await run(executeRemote) };
}

describe.each([
    ['HTTP', remote],
    ['service', bound],
] as const)('remote engine parity via %s', (_transport, executeRemote) => {
    const both = (source: string, policy?: 'throw' | 'return') => compare(source, executeRemote, policy);
    test.each([
        ['a plain query', '{ item { id title } }'],
        ['@defer', '{ item { id ... @defer { title detail { text } } } }'],
        ['@stream', '{ rows @stream(initialCount: 2) { id } }'],
        ['@defer and @stream together', '{ item { id ... @defer { title } } rows @stream(initialCount: 1) { id } }'],
    ])('%s settles to the same data', async (_name, source) => {
        const { local: l, remote: r } = await both(source);
        expect(r).toEqual(l);
        expect(r).toHaveProperty('data');
    });

    test('exposes the same plain snapshot and grouped payloads over the remote protocol', async () => {
        const result = await both('{ primary:item { id ... @defer(label:"summary"){ title detail{text} } } }');
        const expected = {
            data: { primary: { id: 'i1' } },
            deferred: { primary: { summary: { title: 'title i1', detail: { text: 'text' } } } },
            errors: [],
        };
        expect(result.local).toEqual(expected);
        expect(result.remote).toEqual(expected);
    });

    test('an error in the initial part is thrown as the first error under the throw policy', async () => {
        const { local: l, remote: r } = await both('{ item { id boom } }');
        expect(r).toEqual(l);
        expect(r).toHaveProperty('thrown');
    });

    test('a nullable field error is returned under the return policy', async () => {
        const { local: l, remote: r } = await both('{ item { id boom } }', 'return');
        expect(r).toEqual(l);
    });

    test('an error inside a streamed item is reported the same way', async () => {
        const { local: l, remote: r } = await both('{ rows @stream(initialCount: 1) { id flaky } }', 'return');
        expect(r).toEqual(l);
    });

    test('a non-null root error arrives as a GraphQLError', async () => {
        const result = await executeRemote(page(), { query: doc<unknown>('{ must }'), errorPolicy: 'return' });
        expect(result.errors?.[0]).toBeInstanceOf(GraphQLError);
        expect(result.errors?.[0]?.message).toBe('must failed');
    });

    test('an error keeps the source location and path the executor reported', async () => {
        const query = doc<unknown>('{ must }');
        const fromRemote = (await executeRemote(page(), { query, errorPolicy: 'return' })).errors?.[0];

        // The executor receives the printed document, so its positions refer to that text (`{\n  must\n}`).
        expect(fromRemote?.locations).toEqual([{ line: 2, column: 3 }]);
        expect(fromRemote?.path).toEqual(['must']);
    });
});

describe('remote engine transport', () => {
    test.each([
        'ftp://bff/api',
        'service:///api',
        'https://user@bff/api',
        'https://:pass@bff/api',
    ])('rejects an invalid executor target before sending credentials to %s', (url) => {
        expect(() =>
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url,
                request: () => ({}),
                effects: recordEffects,
            })
        ).toThrow(/HTTP.*service:.*without credentials/);
    });

    test('an unresolved service cannot fall back to the request or engine transport', async () => {
        const fallback = vi.fn();
        const execute = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'service://graphql-engine/api/graphql-remote',
                fetch: fallback,
                request: () => ({ fetch: fallback, headers: { authorization: 'Bearer token-1' } }),
                effects: recordEffects,
            })
        );

        await expect(execute(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow(
            /No GraphQL connection resolver.*graphql-engine/
        );
        expect(fallback).not.toHaveBeenCalled();
    });

    test('prints a reused document once while sending fresh variables and session state', async () => {
        requests.length = 0;
        const parsed = parse('query Item($show: Boolean!) { item { id title @include(if: $show) } }');
        const definitions = vi.fn(() => parsed.definitions);
        const document = {
            ...parsed,
            get definitions() {
                return definitions();
            },
        };
        let basketId = 'first';
        const engine = createRemoteEngine<Services, Effects>({
            schema: contractSchema,
            url: 'http://bff.internal/api/graphql-remote',
            fetch: bffFetch as typeof fetch,
            request: () => ({ state: { basketId } }),
            effects: recordEffects,
        });
        const send = (show: boolean) =>
            engine.executeIncrementally({
                schema: contractSchema,
                document,
                variableValues: { show },
                contextValue: { ...operationContext(page().request), ...noEmit },
            });
        await send(true);
        expect(definitions).toHaveBeenCalled();
        definitions.mockClear();
        basketId = 'second';
        await send(false);
        expect(definitions).not.toHaveBeenCalled();
        const [first, second] = requests.map(({ body }) => JSON.parse(body));
        expect(first).toMatchObject({ variables: { show: true }, extensions: { state: { basketId: 'first' } } });
        expect(second).toEqual({ ...first, variables: { show: false }, extensions: { state: { basketId: 'second' } } });
    });

    test('sends the printed document, the caller headers and the state', async () => {
        requests.length = 0;
        await remote(page(), { query: doc<unknown>('query Item { item { id } }') });
        expect(JSON.parse(requests[0]?.body ?? 'null')).toMatchObject({
            query: expect.stringContaining('item'),
            extensions: { state: { basketId: 'b1' } },
        });
        expect(requests[0]?.headers.get('authorization')).toBe('Bearer token-1');
        expect(requests[0]?.headers.get('content-type')).toBe('application/json');
        expect(requests[0]?.headers.get('accept')).toBe(REMOTE_CONTENT_TYPE);
    });

    test('answers every operation as one NDJSON stream, incremental ones included', async () => {
        requests.length = 0;
        await remote(page(), {
            query: doc<unknown>('{ item { id ... @defer { title } } rows @stream(initialCount: 1) { id } }'),
        });
        expect(requests[0]?.contentType).toBe(REMOTE_CONTENT_TYPE);
    });

    test('rejects an invalid document locally without a request', async () => {
        bffFetch.mockClear();
        const result = await remote(page(), { query: doc<unknown>('{ nope }'), errorPolicy: 'return' });
        expect(result.errors).toHaveLength(1);
        expect(bffFetch).not.toHaveBeenCalled();
    });

    test('keeps the in-process rule that a page GET cannot mutate, without a request', async () => {
        bffFetch.mockClear();
        await expect(remote(page(), { query: doc<unknown>('mutation { touch }') })).rejects.toThrow(
            /not allowed in GET/
        );
        expect(bffFetch).not.toHaveBeenCalled();
    });

    test.each([remote, bound])('aborting the page request rejects the pending call (%#)', async (execute) => {
        const controller = new AbortController();
        const pending = execute(page(controller.signal), {
            query: doc<unknown>('{ item { id ... @defer { title } } }'),
        });
        controller.abort(new Error('page gone'));
        await expect(pending).rejects.toBeTruthy();
    });

    test.each(['http', 'service'])('propagates cancellation to an in-flight %s transport', async (scheme) => {
        const controller = new AbortController();
        const reason = new Error('page closed');
        let dispatched: AbortSignal | null | undefined;
        const send: typeof fetch = (_input, init) => {
            dispatched = init?.signal;
            controller.abort(reason);
            return Promise.reject(reason);
        };
        const execute = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: `${scheme}://bff/api/graphql-remote`,
                fetch: send,
                request: () => ({
                    resolveConnection: () => ({
                        url: new URL('https://binding.internal/api/graphql-remote'),
                        fetch: send,
                    }),
                }),
                effects: recordEffects,
            })
        );

        await expect(execute(page(controller.signal), { query: doc<unknown>('{ item { id } }') })).rejects.toBe(reason);
        expect(dispatched?.aborted).toBe(true);
        expect(dispatched?.reason).toBe(reason);
    });

    test('does not dispatch after cancellation while resolving a service', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled during resolution');
        const send = vi.fn();
        const engine = createRemoteEngine<Services, Effects>({
            schema: contractSchema,
            url: 'service://bff/api/graphql-remote',
            request: () => ({
                resolveConnection: () => {
                    controller.abort(reason);
                    return { url: new URL('https://binding.internal/api/graphql-remote'), fetch: send };
                },
            }),
            effects: recordEffects,
        });
        await expect(
            engine.executeIncrementally({
                schema: contractSchema,
                document: doc<unknown>('{ item { id } }'),
                contextValue: { ...operationContext(page(controller.signal).request), ...noEmit },
            })
        ).rejects.toBe(reason);
        expect(send).not.toHaveBeenCalled();
    });

    test('sends through the transport the request names instead of the engine one', async () => {
        const seen: string[] = [];
        const perRequest = ((input: URL | RequestInfo, init?: RequestInit) => {
            seen.push(String(input));
            return bffFetch(input, init);
        }) as typeof fetch;
        const viaBinding = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/api/graphql-remote',
                fetch: (() => Promise.reject(new Error('engine transport must not be used'))) as typeof fetch,
                request: () => ({ headers: { authorization: 'Bearer token-1' }, fetch: perRequest }),
                effects: recordEffects,
            })
        );

        await viaBinding(page(), { query: doc<unknown>('query Item { item { id } }') });

        expect(seen).toEqual(['http://bff.internal/api/graphql-remote']);
    });

    test('reports a non-stream answer with its status and error', async () => {
        const denied = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response(JSON.stringify({ error: 'invalid_token' }), {
                            status: 401,
                            headers: { 'content-type': 'application/json' },
                        })
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        const failure = await denied(page(), { query: doc<unknown>('{ item { id } }') }).catch(
            (error: unknown) => error
        );

        expect(failure).toBeInstanceOf(RemoteExecutorError);
        expect(failure).toMatchObject({
            message: 'The executor answered 401: invalid_token',
            status: 401,
            code: 'invalid_token',
        });
    });

    test('rejects a response that is not a frame stream', async () => {
        const garbage = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response('not json\n', { headers: { 'content-type': REMOTE_CONTENT_TYPE } })
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        await expect(garbage(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow('not a frame stream');
    });

    test('rejects a response that ends before any result', async () => {
        const empty = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response('', { headers: { 'content-type': REMOTE_CONTENT_TYPE } })
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        await expect(empty(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow('without a result');
    });

    test('surfaces a fail frame of a broken stream as an error', async () => {
        const broken = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response('{"t":"fail","m":"Unexpected error."}\n', {
                            headers: { 'content-type': REMOTE_CONTENT_TYPE },
                        })
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        await expect(broken(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow('Unexpected error.');
    });
});

describe('remote engine response body', () => {
    /** An executor whose answer starts with `lines` and then stays open, as a long incremental response does. */
    function openAnswer(lines: string, cancelled: () => void) {
        return executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response(
                            new ReadableStream<Uint8Array>({
                                start: (controller) => controller.enqueue(new TextEncoder().encode(lines)),
                                cancel: cancelled,
                            }),
                            { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                        )
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
    }

    test('is released when the first result is a fail frame', async () => {
        const cancelled = vi.fn();
        const failing = openAnswer('{"t":"fail","m":"Unexpected error."}\n', cancelled);

        await expect(failing(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow('Unexpected error.');
        expect(cancelled).toHaveBeenCalledOnce();
    });

    test('is released when an effect of the first result is unknown', async () => {
        const cancelled = vi.fn();
        const skewed = openAnswer('{"t":"effect","n":"nope","p":1}\n', cancelled);

        await expect(skewed(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow('does not handle');
        expect(cancelled).toHaveBeenCalledOnce();
    });
});

describe('remote engine effects', () => {
    test('a mutation runs remotely and its effect is applied before the result is returned', async () => {
        applied.length = 0;
        const before = counter.touched;
        const action = { request: new Request('http://storefront/', { method: 'POST' }), context: undefined };

        const { data } = await remote(action, { query: doc<{ touch: number }>('mutation { touch }') });

        expect(data.touch).toBe(before + 1);
        expect(applied).toEqual([{ name: 'touched', payload: { value: before + 1 } }]);
    });

    test('an effect made by a query is applied too', async () => {
        applied.length = 0;
        await remote(page(), { query: doc<unknown>('{ rows { id } }') });
        expect(applied).toEqual([{ name: 'rows', payload: { count: 6 } }]);
    });

    test('applies an effect before the result it belongs to is handed out', async () => {
        const order: string[] = [];
        const ordered = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response(
                            '{"t":"effect","n":"rows","p":{"count":1}}\n{"t":"result","r":{"data":{"item":null}}}\n',
                            {
                                headers: { 'content-type': REMOTE_CONTENT_TYPE },
                            }
                        )
                    )) as typeof fetch,
                request: () => ({}),
                effects: { ...recordEffects, rows: () => void order.push('effect') },
            })
        );
        await ordered(page(), { query: doc<unknown>('{ item { id } }') });
        order.push('result');
        expect(order).toEqual(['effect', 'result']);
    });

    test('hands a payload-free effect to its handler without a payload', async () => {
        applied.length = 0;
        const reset = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response('{"t":"effect","n":"reset"}\n{"t":"result","r":{"data":{"item":null}}}\n', {
                            headers: { 'content-type': REMOTE_CONTENT_TYPE },
                        })
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        await reset(page(), { query: doc<unknown>('{ item { id } }') });
        expect(applied).toEqual([{ name: 'reset', payload: undefined }]);
    });

    test.each([
        'unknown',
        'toString',
        '__proto__',
    ])('rejects the effect "%s" that the caller has no handler for', async (name) => {
        applied.length = 0;
        const skewed = executorFor(
            createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                fetch: (() =>
                    Promise.resolve(
                        new Response(
                            `{"t":"effect","n":"${name}","p":1}\n{"t":"result","r":{"data":{"item":null}}}\n`,
                            {
                                headers: { 'content-type': REMOTE_CONTENT_TYPE },
                            }
                        )
                    )) as typeof fetch,
                request: () => ({}),
                effects: recordEffects,
            })
        );
        await expect(skewed(page(), { query: doc<unknown>('{ item { id } }') })).rejects.toThrow(
            `The executor sent the effect "${name}", which this project does not handle`
        );
        expect(applied).toEqual([]);
    });
});

describe('remote engine answers that are not a clean frame stream', () => {
    const engineAnswering = (answer: () => Response | Promise<Response>, overrides: object = {}) =>
        createRemoteEngine<Services, Effects>({
            schema: contractSchema,
            url: 'http://bff.internal/x',
            fetch: (() => Promise.resolve(answer())) as typeof fetch,
            request: () => ({}),
            effects: recordEffects,
            ...overrides,
        });
    const answering = (answer: () => Response | Promise<Response>) => executorFor(engineAnswering(answer));
    const frameStream = (text: string) => new Response(text, { headers: { 'content-type': REMOTE_CONTENT_TYPE } });
    const query = () => doc<unknown>('{ item { id } }');
    const args = () => ({
        schema: contractSchema,
        document: parse('{ item { id ... @defer { title } } }'),
        contextValue: { ...operationContext(new Request('http://storefront/')), ...noEmit },
    });

    test('names only the status when the answer has no error code', () => {
        expect(new RemoteExecutorError(502).message).toBe('The executor answered 502');
    });

    test('reports the status of an answer without a body', async () => {
        const failure = await answering(() => new Response(null, { status: 204 }))(page(), { query: query() }).catch(
            (error: unknown) => error
        );

        expect(failure).toMatchObject({ name: 'RemoteExecutorError', status: 204, code: undefined });
    });

    test('reports the status of an answer that is neither JSON nor a frame stream', async () => {
        const failure = await answering(
            () => new Response(new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }))
        )(page(), { query: query() }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ name: 'RemoteExecutorError', status: 200, code: undefined });
    });

    test('returns the errors of a JSON answer, with the positions it reports and without any it does not', async () => {
        const result = await answering(
            () =>
                new Response(
                    JSON.stringify({
                        errors: [
                            { message: 'with position', locations: [{ line: 1, column: 2 }] },
                            { message: 'without position' },
                        ],
                    }),
                    { status: 400, headers: { 'content-type': 'application/json' } }
                )
        )(page(), { query: query(), errorPolicy: 'return' });

        expect(result.errors?.map((error) => error.message)).toEqual(['with position', 'without position']);
        expect(result.errors?.[0]?.locations).toEqual([{ line: 1, column: 2 }]);
        expect(result.errors?.[1]?.locations).toBeUndefined();
    });

    test('reads a last frame that has no newline and skips blank lines between frames', async () => {
        const result = await answering(() => frameStream('\n \n{"t":"result","r":{"data":{"item":null}}}'))(page(), {
            query: query(),
        });

        expect(result.data).toEqual({ item: null });
    });

    test('puts a frame together from chunks that cut it in the middle', async () => {
        const encoder = new TextEncoder();
        const result = await answering(
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.enqueue(encoder.encode('{"t":"result","r":{"da'));
                            controller.enqueue(encoder.encode('ta":{"item":null}}}\n'));
                            controller.close();
                        },
                    }),
                    { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                )
        )(page(), { query: query() });

        expect(result.data).toEqual({ item: null });
    });

    test.each([
        [],
        {},
        { data: 1 },
        { data: {}, extensions: [] },
        { errors: [null] },
        { data: {}, pending: [{ id: '0', path: 42 }] },
        { data: {}, hasNext: 'true' },
    ])('rejects malformed initial result %j', async (r) => {
        await expect(
            answering(() => frameStream(JSON.stringify({ t: 'result', r })))(page(), { query: query() })
        ).rejects.toThrow('not a frame stream');
    });

    test('rejects a next frame before the initial result', async () => {
        const execute = answering(() => frameStream('{"t":"next","r":{"hasNext":false}}'));
        await expect(execute(page(), { query: query() })).rejects.toThrow('result frame out of order');
    });

    const deferredAnswer = (r: unknown) => () =>
        frameStream(
            `{"t":"result","r":{"data":{"item":{"id":"i1"}},"pending":[{"id":"0","path":["item"],"label":"info"}],"hasNext":true}}\n${JSON.stringify({ t: 'next', r })}`
        );
    const deferredQuery = () => doc<unknown>('{ item { id ... @defer(label:"info"){title} } }');

    test.each([
        { data: {} },
        { completed: [{ id: '0', errors: [{}] }] },
        { incremental: [{ id: '0', subPath: [-1], data: {} }] },
        { incremental: [{ id: '0', items: 42 }] },
    ])('rejects malformed incremental result %j', async (patch) => {
        const result = await answering(deferredAnswer({ ...patch, hasNext: false }))(page(), {
            query: deferredQuery(),
        });
        await expect(settle(result.deferred)).rejects.toThrow('not a frame stream');
    });

    test('revives a top-level deadline error in the terminal frame', async () => {
        const deadline = { message: 'Deadline exceeded', extensions: { code: 'DEADLINE_EXCEEDED' } };
        const engine = engineAnswering(deferredAnswer({ errors: [deadline], hasNext: false }));
        const result = await engine.executeIncrementally(args());

        if (!('initialResult' in result)) throw new Error('expected incremental results');
        const parts = [];
        for await (const part of result.subsequentResults) parts.push(part);
        expect(parts).toMatchObject([{ errors: [deadline], hasNext: false }]);
        expect(parts).toMatchObject([{ errors: [expect.any(GraphQLError)] }]);
    });

    test('decodes split UTF-8, multiple frames per chunk and an unterminated final frame', async () => {
        const text =
            '{"t":"result","r":{"data":{"item":{"id":"靴"}},"pending":[{"id":"0","path":["item"],"label":"info"}],"hasNext":true}}\n\n{"t":"next","r":{"incremental":[{"id":"0","data":{"title":"🎁"}}],"completed":[{"id":"0"}],"hasNext":false}}';
        const bytes = new TextEncoder().encode(text);
        const result = await answering(
            () =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            for (const byte of bytes.slice(0, bytes.indexOf(0xe9) + 1))
                                controller.enqueue(Uint8Array.of(byte));
                            controller.enqueue(bytes.slice(bytes.indexOf(0xe9) + 1));
                            controller.close();
                        },
                    }),
                    { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                )
        )(page(), {
            query: doc<unknown>('{ item { id ... @defer(label:"info"){title} } }'),
        });
        expect(result.data).toEqual({ item: { id: '靴' } });
        expect(await settle(result.deferred)).toEqual({ item: { info: { title: '🎁' } } });
    });

    test('still reports the failure when the body cannot be released', async () => {
        const stuck = answering(
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start: (controller) =>
                            controller.enqueue(new TextEncoder().encode('{"t":"fail","m":"Unexpected error."}\n')),
                        cancel: () => Promise.reject(new Error('cannot cancel')),
                    }),
                    { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                )
        );

        await expect(stuck(page(), { query: query() })).rejects.toThrow('Unexpected error.');
    });

    test('falls back to the global fetch when neither the engine nor the request names a transport', async () => {
        const globalFetch = vi.fn(() => Promise.resolve(frameStream('{"t":"result","r":{"data":{"item":null}}}\n')));
        vi.stubGlobal('fetch', globalFetch);
        try {
            const engine = createRemoteEngine<Services, Effects>({
                schema: contractSchema,
                url: 'http://bff.internal/x',
                request: () => ({}),
                effects: recordEffects,
            });
            await executorFor(engine)(page(), { query: query() });
        } finally {
            vi.unstubAllGlobals();
        }

        expect(globalFetch).toHaveBeenCalledOnce();
    });

    test('ends the incremental results when the stream closes before the last part', async () => {
        const engine = engineAnswering(() =>
            frameStream('{"t":"result","r":{"data":{"item":{"id":"i1"}},"hasNext":true}}\n')
        );

        const result = await engine.executeIncrementally(args());

        if (!('initialResult' in result)) throw new Error('expected incremental results');
        const rest: unknown[] = [];
        for await (const part of result.subsequentResults) rest.push(part);
        expect(rest).toEqual([]);
    });

    test('execute returns a single result as it is', async () => {
        const engine = engineAnswering(() => frameStream('{"t":"result","r":{"data":{"item":null}}}\n'));

        expect(await engine.execute(args())).toEqual({ data: { item: null } });
    });

    test('execute hands incremental results out as one async iterable', async () => {
        const engine = engineAnswering(() =>
            frameStream(
                '{"t":"result","r":{"data":{"item":{"id":"i1"}},"hasNext":true}}\n' +
                    '{"t":"next","r":{"incremental":[{"data":{"title":"t"},"path":["item"]}],"hasNext":false}}\n'
            )
        );

        const result = await engine.execute(args());

        if (!(Symbol.asyncIterator in result)) throw new Error('expected an async iterable');
        const parts: unknown[] = [];
        for await (const part of result) parts.push(part);
        expect(parts).toEqual([
            { data: { item: { id: 'i1' } }, hasNext: true },
            { incremental: [{ data: { title: 't' }, path: ['item'] }], hasNext: false },
        ]);
    });

    test('releases the response when the caller closes the incremental results before reading a part', async () => {
        const cancelled = vi.fn();
        const open = answering(
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start: (controller) =>
                            controller.enqueue(
                                new TextEncoder().encode(
                                    '{"t":"result","r":{"data":null,"errors":[{"message":"nope"}],"hasNext":true}}\n'
                                )
                            ),
                        cancel: cancelled,
                    }),
                    { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                )
        );

        // The throw policy closes the unread incremental results when the initial result has errors.
        await expect(open(page(), { query: query() })).rejects.toThrow('nope');

        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
    });

    test('execute releases the response when the caller stops after the initial result', async () => {
        const cancelled = vi.fn();
        const engine = engineAnswering(
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start: (controller) =>
                            controller.enqueue(
                                new TextEncoder().encode(
                                    '{"t":"result","r":{"data":{"item":{"id":"i1"}},"hasNext":true}}\n'
                                )
                            ),
                        cancel: cancelled,
                    }),
                    { headers: { 'content-type': REMOTE_CONTENT_TYPE } }
                )
        );

        const result = await engine.execute(args());
        if (!(Symbol.asyncIterator in result)) throw new Error('expected an async iterable');
        const iterator = result[Symbol.asyncIterator]();
        await iterator.next();
        await iterator.return?.();

        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
    });

    test.each([
        ['null', 'null'],
        ['a number', '5'],
        ['an unknown type', '{"t":"nope"}'],
        ['an effect without a name', '{"t":"effect"}'],
        ['a fail without a message', '{"t":"fail"}'],
        ['a result without a body', '{"t":"result"}'],
        ['a result whose body is null', '{"t":"result","r":null}'],
    ])('rejects a frame that is %s', async (_name, line) => {
        const malformed = answering(() => frameStream(`${line}\n`));

        await expect(malformed(page(), { query: query() })).rejects.toThrow('not a frame stream');
    });

    test.each([
        ['null', 'null', undefined],
        ['errors that are not a list', '{"errors":"nope","error":"bad_gateway"}', 'bad_gateway'],
        ['an error code that is not a string', '{"error":5}', undefined],
    ])('reports the status for a JSON answer with %s', async (_name, json, code) => {
        const failure = await answering(
            () => new Response(json, { status: 502, headers: { 'content-type': 'application/json' } })
        )(page(), { query: query() }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ name: 'RemoteExecutorError', status: 502, code });
    });
});
