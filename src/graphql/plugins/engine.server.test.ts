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
 * The engine plugin: the engine's rules (and no introspection unless the plugin is given `introspection: true`) at validation, and at execution the end
 * of an operation when its signal aborts, with errors of later `@defer` / `@stream` parts masked.
 */
import { GraphQLError, NoSchemaIntrospectionCustomRule, parse, type DocumentNode, type ParseOptions } from 'graphql';
import { describe, expect, test, vi } from 'vitest';
import {
    asApiClients,
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    JSON_HEADERS,
    post,
    query,
    sseParts,
} from '@/graphql/__fixtures__/harness';
import {
    DEFAULT_MAX_PARSE_TOKENS,
    DEFAULT_MAX_SOURCE_LENGTH,
    DEFAULT_MAX_VALIDATION_ERRORS,
} from '@/graphql/config.server';
import type { GraphqlContext } from '@/graphql/context/types';
import { createOperationDeadline, deadlineExceededError } from '@/graphql/middleware/limits.server';
import type { GraphqlOperationMiddleware } from '@/graphql/middleware/types';
import { createEnginePlugin } from './engine.server';

vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);
vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

describe('createEnginePlugin', () => {
    const introspection = '{ __schema { queryType { name } } }';
    const engine = { rules: [vi.fn(), vi.fn()] } as never as Parameters<typeof createEnginePlugin>[0];

    test('adds the rules of the engine at validation', () => {
        const addValidationRule = vi.fn();

        createEnginePlugin(engine, {
            introspection: true,
            maxLexicalTokens: 1000,
            maxSourceLength: 10_000,
        }).onValidate?.({
            addValidationRule,
            setValidationFn: vi.fn(),
        } as never);

        expect(addValidationRule.mock.calls.map(([rule]) => rule)).toEqual(engine.rules);
    });

    describe('onExecute', () => {
        const hidden = (message: string) => new GraphQLError('failed', { originalError: new Error(message) });
        const executeWith = (execute: () => Promise<unknown>) => {
            const executeFns: ((args: unknown) => Promise<unknown>)[] = [];
            void createEnginePlugin({ rules: [], execute } as never, {
                introspection: true,
                maxLexicalTokens: 1000,
                maxSourceLength: 10_000,
            }).onExecute?.({
                setExecuteFn: (fn: never) => executeFns.push(fn),
            } as never);
            return (signal = new AbortController().signal) => executeFns[0]({ contextValue: { signal } });
        };
        const collect = async (iterable: unknown) => {
            const result: unknown[] = [];
            for await (const part of iterable as AsyncIterable<unknown>) result.push(part);
            return result;
        };
        const stream = (...items: object[]) =>
            Promise.resolve(
                (async function* () {
                    for (const item of items) yield await Promise.resolve(item);
                })()
            );

        test('hands a single result through as it is', async () => {
            const run = executeWith(() => Promise.resolve({ data: { ok: true } }));

            expect(await run()).toEqual({ data: { ok: true } });
        });

        test('masks the errors of later incremental and completed entries and leaves other parts alone', async () => {
            const run = executeWith(() =>
                stream(
                    { data: { a: 1 }, hasNext: true },
                    {
                        incremental: [{ items: [1], errors: [hidden('secret item')] }, { data: { b: 2 } }],
                        hasNext: true,
                    },
                    { completed: [{ id: '0', errors: [hidden('secret completion')] }], hasNext: false }
                )
            );

            const delivered = (await collect(await run())) as {
                incremental?: { errors?: { message: string }[] }[];
                completed?: { errors?: { message: string }[] }[];
            }[];

            expect(delivered[0]).toEqual({ data: { a: 1 }, hasNext: true });
            expect(delivered[1].incremental?.[0].errors?.map((error) => error.message)).toEqual(['Unexpected error.']);
            expect(delivered[1].incremental?.[1]).toEqual({ data: { b: 2 } });
            expect(delivered[2].completed?.[0].errors?.map((error) => error.message)).toEqual(['Unexpected error.']);
            expect(JSON.stringify(delivered)).not.toContain('secret');
        });

        test('ends with the abort reason, and ignores the failure the work reports afterwards', async () => {
            const client = new AbortController();
            const run = executeWith(() => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 20)));

            const outcome = run(client.signal);
            client.abort(new Error('client left'));

            await expect(outcome).rejects.toThrow('client left');
            await new Promise((resolve) => setTimeout(resolve, 40));
        });

        test('rethrows a failure of a later part that is not a deadline', async () => {
            const run = executeWith(() =>
                Promise.resolve(
                    (async function* () {
                        yield await Promise.resolve({ data: {}, hasNext: true });
                        throw new Error('stream broke');
                    })()
                )
            );

            await expect(collect(await run())).rejects.toThrow('stream broke');
        });
    });

    test('adds the rejection of introspection unless introspection is on', () => {
        const off = vi.fn();
        const on = vi.fn();

        createEnginePlugin(engine, {
            introspection: false,
            maxLexicalTokens: 1000,
            maxSourceLength: 10_000,
        }).onValidate?.({
            addValidationRule: off,
            setValidationFn: vi.fn(),
        } as never);
        createEnginePlugin(engine, {
            introspection: true,
            maxLexicalTokens: 1000,
            maxSourceLength: 10_000,
        }).onValidate?.({
            addValidationRule: on,
            setValidationFn: vi.fn(),
        } as never);

        expect(off).toHaveBeenCalledWith(NoSchemaIntrospectionCustomRule);
        expect(on).not.toHaveBeenCalledWith(NoSchemaIntrospectionCustomRule);
    });

    describe('hideSuggestions', () => {
        const options = { introspection: true, maxLexicalTokens: 1000, maxSourceLength: 10_000 };

        test.each([
            [true],
            [undefined],
        ])('validates with suggestions hidden when hideSuggestions is %s', (hideSuggestions) => {
            const validateFn = vi.fn(() => []);
            const setValidationFn = vi.fn();

            createEnginePlugin(engine, { ...options, hideSuggestions }).onValidate?.({
                addValidationRule: vi.fn(),
                validateFn,
                setValidationFn,
            } as never);
            const installed = setValidationFn.mock.calls[0][0] as (...args: unknown[]) => unknown;
            installed('schema', 'document', ['rule'], 'typeInfo', { maxErrors: 5 });

            expect(validateFn).toHaveBeenCalledWith('schema', 'document', ['rule'], { hideSuggestions: true });
        });

        test('leaves validation alone when hideSuggestions is false', () => {
            const setValidationFn = vi.fn();

            createEnginePlugin(engine, { ...options, hideSuggestions: false }).onValidate?.({
                addValidationRule: vi.fn(),
                validateFn: vi.fn(),
                setValidationFn,
            } as never);

            expect(setValidationFn).not.toHaveBeenCalled();
        });

        test.each([
            [true, true],
            [undefined, true],
            [false, undefined],
        ])('executes with hideSuggestions %s as %s passed to the engine', async (hideSuggestions, passed) => {
            const execute = vi.fn((_args: object) => Promise.resolve({ data: {} }));
            const executeFns: ((args: unknown) => Promise<unknown>)[] = [];
            void createEnginePlugin({ rules: [], execute } as never, { ...options, hideSuggestions }).onExecute?.({
                setExecuteFn: (fn: never) => executeFns.push(fn),
            } as never);

            await executeFns[0]({ contextValue: { signal: new AbortController().signal } });

            expect((execute.mock.calls[0][0] as { hideSuggestions?: boolean }).hideSuggestions).toBe(passed);
        });
    });

    describe('error caps', () => {
        const options = { introspection: true, maxLexicalTokens: 1000, maxSourceLength: 10_000 };
        const validateWith = (pluginOptions: object, hideSuggestions: boolean) => {
            const validateFn = vi.fn(() => []);
            const setValidationFn = vi.fn();
            createEnginePlugin(engine, { ...options, hideSuggestions, ...pluginOptions }).onValidate?.({
                addValidationRule: vi.fn(),
                validateFn,
                setValidationFn,
            } as never);
            return { validateFn, setValidationFn };
        };

        test('validates with the cap on reported errors, with suggestions shown or hidden', () => {
            const { validateFn, setValidationFn } = validateWith({ maxErrors: 7 }, false);

            (setValidationFn.mock.calls[0][0] as (...args: unknown[]) => unknown)('schema', 'document', ['rule']);

            expect(validateFn).toHaveBeenCalledWith('schema', 'document', ['rule'], {
                hideSuggestions: false,
                maxErrors: 7,
            });
        });

        test('leaves validation alone when suggestions are shown and no cap is set', () => {
            expect(validateWith({}, false).setValidationFn).not.toHaveBeenCalled();
        });

        test.each([
            [3, { options: { maxCoercionErrors: 3 } }],
            [undefined, undefined],
        ])('executes with maxCoercionErrors %s as the engine option %j', async (maxCoercionErrors, passed) => {
            const execute = vi.fn((_args: object) => Promise.resolve({ data: {} }));
            const executeFns: ((args: unknown) => Promise<unknown>)[] = [];
            void createEnginePlugin({ rules: [], execute } as never, {
                ...options,
                hideSuggestions: false,
                maxCoercionErrors,
            }).onExecute?.({ setExecuteFn: (fn: never) => executeFns.push(fn) } as never);

            await executeFns[0]({ contextValue: { signal: new AbortController().signal } });

            expect((execute.mock.calls[0][0] as { options?: object }).options).toEqual(passed?.options);
        });

        test('stops reporting validation errors at the configured cap and says so', async () => {
            const unknownFields = Array.from({ length: DEFAULT_MAX_VALIDATION_ERRORS * 2 }, (_, i) => `x${i}`);

            const { errors } = await query(createTestGraphql().gql, `{ ${unknownFields.join(' ')} }`);

            expect(errors).toHaveLength(DEFAULT_MAX_VALIDATION_ERRORS + 1);
            expect(errors?.at(-1)?.message).toContain('Too many validation errors');
        });
    });

    test.each(['test', 'development', 'production'])('rejects __schema and __type when NODE_ENV is %s', async (env) => {
        vi.stubEnv('NODE_ENV', env);
        try {
            const { gql } = createTestGraphql();

            const schema = await query(gql, introspection);
            const type = await query(gql, '{ __type(name: "Query") { name } }');

            expect(schema.errors?.[0]?.message).toContain('introspection');
            expect(type.errors?.[0]?.message).toContain('introspection');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    test('allows __typename', async () => {
        expect((await query(createTestGraphql().gql, '{ __typename }')).errors).toBeUndefined();
    });

    describe('onParse', () => {
        /** The parse function the plugin installs around graphql-js `parse`. */
        const installedParse = (maxLexicalTokens: number, maxSourceLength = 10_000) => {
            let installed: ((source: string, options?: ParseOptions) => DocumentNode) | undefined;
            createEnginePlugin(engine, { introspection: true, maxLexicalTokens, maxSourceLength }).onParse?.({
                parseFn: parse,
                setParseFn: (fn: never) => (installed = fn),
            } as never);
            if (!installed) throw new Error('onParse did not install a parse function');
            return installed;
        };

        test('stops a document over the token limit and keeps the options of the caller', () => {
            const parseWithLimit = installedParse(3);

            expect(() => parseWithLimit('{ a b c }')).toThrow('more than 3 tokens');
            expect(parseWithLimit('{ a }', { noLocation: true }).loc).toBeUndefined();
            expect(parseWithLimit('{ a }').loc).toBeDefined();
        });

        test('stops a document over the source length limit although comments cost no tokens', () => {
            const parseWithLimit = installedParse(1000, 20);

            expect(() => parseWithLimit(`{ a } # ${'x'.repeat(20)}`)).toThrow('more than 20 UTF-16 code units');
            expect(parseWithLimit(`{ a } # ${'x'.repeat(12)}`).kind).toBe('Document');
        });
    });

    describe('source length limit', () => {
        /** A document of `length` characters whose tail is a comment, so it costs two tokens whatever its length. */
        const padded = (length: number) => `{ __typename }${' #'.repeat(length)}`.slice(0, length);
        const get = (gql: ReturnType<typeof createTestGraphql>['gql'], source: string) =>
            gql.fetch(`${ENDPOINT}?query=${encodeURIComponent(source)}`, {}, { routerContext: createRouterContext() });

        test('answers a GET query of exactly the limit', async () => {
            const response = await get(createTestGraphql().gql, padded(DEFAULT_MAX_SOURCE_LENGTH));

            expect(((await response.json()) as { errors?: unknown }).errors).toBeUndefined();
        });

        test('rejects a GET query over the limit at parsing, before any SCAPI client is created', async () => {
            const { gql, createClients } = createTestGraphql();

            const response = await get(gql, padded(DEFAULT_MAX_SOURCE_LENGTH + 1));

            const { errors } = (await response.json()) as { errors?: { message: string }[] };
            expect(errors?.[0]?.message).toContain(`more than ${DEFAULT_MAX_SOURCE_LENGTH} UTF-16 code units`);
            expect(createClients).not.toHaveBeenCalled();
        });
    });

    describe('token limit', () => {
        /** A document of `count` tokens: the two braces, aliased fields of three tokens each, and up to two plain ones. */
        const tokens = (count: number) => {
            const aliased = Math.floor((count - 2) / 3);
            const fields = Array.from({ length: aliased }, () => 'a: __typename');
            return `{ ${fields.join(' ')}${' __typename'.repeat((count - 2) % 3)} }`;
        };

        test('answers a document of exactly the limit', async () => {
            const result = await query(createTestGraphql().gql, tokens(DEFAULT_MAX_PARSE_TOKENS));

            expect(result.errors).toBeUndefined();
            expect(result.data).toHaveProperty('a');
        });

        test('rejects a document over the limit at parsing, before any SCAPI client is created', async () => {
            const { gql, createClients } = createTestGraphql();

            const result = await query(gql, tokens(DEFAULT_MAX_PARSE_TOKENS + 1));

            expect(result.data).toBeUndefined();
            expect(result.errors?.[0]?.message).toContain(`more than ${DEFAULT_MAX_PARSE_TOKENS} tokens`);
            expect(createClients).not.toHaveBeenCalled();
        });
    });
});

describe('operation deadline', () => {
    test('aborts the signal given to the SCAPI clients when the deadline passes', async () => {
        const signals: AbortSignal[] = [];
        const stuck: GraphqlOperationMiddleware = () => new Promise(() => {});
        const { gql } = createTestGraphql({ middleware: { operation: [createOperationDeadline(10), stuck] } }, ((
            _context: unknown,
            signal: AbortSignal
        ) => {
            signals.push(signal);
            return asApiClients({});
        }) as never);

        await query(gql, '{ __typename }');

        await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
        expect(signals[0]?.reason).toMatchObject({ extensions: { code: 'DEADLINE_EXCEEDED' } });
    });

    /** A schema extension whose resolvers wait until the request signal aborts. */
    const hanging = {
        name: 'hanging',
        typeDefs: 'extend type Query { quick: String! slowItems: [String!]! slow: String! }',
        resolvers: {
            Query: {
                quick: () => 'fast',
                slow: (_source: unknown, _args: unknown, { signal }: { signal: AbortSignal }) =>
                    new Promise<string>((_resolve, reject) => {
                        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                    }),
            },
        },
    };

    test('reports a later part that hits the deadline as a DEADLINE_EXCEEDED error part', async () => {
        const { gql } = createTestGraphql({
            extensions: [hanging],
            middleware: { operation: [createOperationDeadline(50)] },
        });

        const response = await post(gql, '{ quick ... @defer { slow } }', { accept: 'text/event-stream' });
        const parts = sseParts(await response.text());

        expect(parts[0]?.data).toEqual({ quick: 'fast' });
        expect(JSON.stringify(parts.slice(1))).toContain('DEADLINE_EXCEEDED');
    });

    test('answers promptly when an operation middleware ignores the deadline', async () => {
        const stuck: GraphqlOperationMiddleware = () => new Promise(() => {});
        const { gql } = createTestGraphql({ middleware: { operation: [createOperationDeadline(50), stuck] } });

        const started = Date.now();
        const response = await post(gql, '{ __typename }');
        const body = await response.json();

        expect(Date.now() - started).toBeLessThan(1000);
        expect(response.status).toBe(504);
        expect(JSON.stringify(body.errors)).toContain('DEADLINE_EXCEEDED');
    });

    test('closes a stream that a slow middleware delivers after the deadline', async () => {
        const slow: GraphqlOperationMiddleware = async (_event, next) => {
            const result = await next();
            await new Promise((resolve) => setTimeout(resolve, 150));
            return result;
        };
        const { gql } = createTestGraphql({ middleware: { operation: [createOperationDeadline(50), slow] } });

        const response = await post(gql, '{ alphaItem { id ... @defer { tag } } }', { accept: 'text/event-stream' });
        const text = await response.text();
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(text).toContain('DEADLINE_EXCEEDED');
    });

    test('tolerates a late stream whose close fails', async () => {
        const close = vi.fn(() => Promise.reject(new Error('close failed')));
        const { gql } = createTestGraphql();
        vi.spyOn(gql.engine, 'execute').mockImplementation(async (args) => {
            (args.contextValue as GraphqlContext).abort(deadlineExceededError());
            await new Promise((resolve) => setTimeout(resolve, 150));
            return {
                next: () => Promise.resolve({ done: true, value: undefined }),
                return: close,
                [Symbol.asyncIterator]() {
                    return this;
                },
            } as never;
        });

        const body = await (await post(gql, '{ __typename }')).json();

        expect(JSON.stringify(body.errors)).toContain('DEADLINE_EXCEEDED');
        await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    });

    test('masks an operation middleware that fails with an internal error before the deadline', async () => {
        const failing: GraphqlOperationMiddleware = () => Promise.reject(new Error('secret-middleware'));
        const { gql } = createTestGraphql({ middleware: { operation: [failing] } });

        const response = await post(gql, '{ __typename }');
        const text = await response.text();

        expect(text).not.toContain('secret-middleware');
        expect(text).toContain('Unexpected error.');
    });

    test('answers once with the deadline when a slow middleware then fails on the aborted signal', async () => {
        const slow: GraphqlOperationMiddleware = async (_event, next) => {
            await new Promise((resolve) => setTimeout(resolve, 150));
            return next();
        };
        const { gql } = createTestGraphql({ middleware: { operation: [createOperationDeadline(50), slow] } });

        const body = await (await post(gql, '{ __typename }')).json();
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(JSON.stringify(body.errors)).toContain('DEADLINE_EXCEEDED');
    });

    test('does not report a client abort as a deadline', async () => {
        const stuck: GraphqlOperationMiddleware = () => new Promise(() => {});
        const { gql } = createTestGraphql({ middleware: { operation: [createOperationDeadline(5000), stuck] } });
        const controller = new AbortController();
        const pending = gql.fetch(
            ENDPOINT,
            {
                method: 'POST',
                headers: JSON_HEADERS,
                body: JSON.stringify({ query: '{ __typename }' }),
                signal: controller.signal,
            },
            { routerContext: createRouterContext() }
        );
        setTimeout(() => controller.abort(), 20);

        const outcome = await Promise.resolve(pending)
            .then((response) => response.text())
            .catch((error: unknown) => String(error));

        expect(outcome).not.toContain('DEADLINE_EXCEEDED');
    });
});
