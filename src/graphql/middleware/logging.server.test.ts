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
/** Operation logging: one line per operation with its name, type, duration, field and error counts and upstream calls. */
import { GraphQLError } from 'graphql';
import { describe, expect, test, vi } from 'vitest';
import { loggerContext } from '@/lib/logger.server';
import type { Logger } from '@/lib/logger';
import { createApiClientStats } from '@/lib/api-clients.stats.server';
import type { ApiClients } from '@/lib/api-clients.server';
import { asApiClients, createRouterContext } from '@/graphql/__fixtures__/harness';
import { createOperationDeadline } from './limits.server';
import { createOperationLogging } from './logging.server';
import type { GraphqlOperationMiddleware } from './types';
import { DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH } from '@/graphql/config.server';
import { createGraphqlEngine } from '@/graphql/engine.server';
import { createGraphqlServer } from '@/graphql/graphql.server';

function setup() {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
    const yoga = createGraphqlServer(
        createGraphqlEngine({
            createClients: () => {
                // Every product lookup is one upstream call through the statistics of the request's clients, as with the real clients.
                const { stats, count } = createApiClientStats();
                const upstreamCall = count(() => Promise.resolve(new Response()));
                return {
                    stats,
                    shopperProducts: {
                        getProduct: vi.fn(async () => {
                            await upstreamCall('https://scapi.example/product');
                            return { data: { id: 'p1', name: 'Shirt' } };
                        }),
                        getProducts: vi.fn(),
                    },
                } as unknown as ApiClients;
            },
            middleware: {
                operation: [createOperationLogging({ maxNameLength: DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH })],
            },
        }),
        { endpoint: '/api/graphql' }
    );
    const send = async (query: string, variables?: Record<string, unknown>, accept = 'application/json') => {
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);
        const response = await yoga.fetch(
            'http://localhost/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept },
                body: JSON.stringify({ query, variables }),
            },
            { routerContext }
        );
        return accept === 'application/json' ? ((await response.json()) as { errors?: unknown[] }) : response.text();
    };
    return { logger, send };
}

describe('createOperationLogging', () => {
    test('logs at the configured level instead of info', async () => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
        const event = {
            operation: {
                type: 'query',
                name: 'Quiet',
                startedAt: performance.now(),
                errors: [],
                done: Promise.resolve(),
            },
            context: { signal: new AbortController().signal, logger, upstream: { calls: () => 2 } },
        };

        await createOperationLogging({ level: 'debug' })(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() =>
            expect(logger.debug).toHaveBeenCalledWith(
                expect.stringContaining('query Quiet'),
                expect.objectContaining({ errors: 0, upstreamCalls: 2 })
            )
        );
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('leaves no unhandled rejection when the line cannot be built', async () => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
        const event = {
            operation: {
                type: 'query',
                name: 'Broken',
                startedAt: performance.now(),
                errors: [],
                done: Promise.resolve(),
            },
            context: {
                signal: new AbortController().signal,
                logger,
                upstream: {
                    calls: () => {
                        throw new Error('summary failed');
                    },
                },
            },
        };
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);

        try {
            await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));
            await new Promise((resolve) => setImmediate(resolve));
            expect(unhandled).not.toHaveBeenCalled();
            expect(logger.info).not.toHaveBeenCalled();
        } finally {
            process.off('unhandledRejection', unhandled);
        }
    });

    test('logs an operation that ends at its deadline as a fault, also when a middleware ignores the deadline', async () => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
        const stuck: GraphqlOperationMiddleware = () => new Promise(() => {});
        const yoga = createGraphqlServer(
            createGraphqlEngine({
                createClients: () => asApiClients({}),
                middleware: { operation: [createOperationDeadline(50), createOperationLogging(), stuck] },
            }),
            { endpoint: '/api/graphql' }
        );
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);

        const response = await yoga.fetch(
            'http://localhost/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ query: '{ __typename }' }),
            },
            { routerContext }
        );

        expect(response.status).toBe(504);
        await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(1));
        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            '[GraphQL] query (anonymous)',
            expect.objectContaining({ errors: 1, errorCodes: ['DEADLINE_EXCEEDED'] })
        );
    });

    test('logs the operation type, name, duration, error count and upstream calls once it is done', async () => {
        const { logger, send } = setup();

        await send('query ProductPage { product(id: "p1") { id name } }');

        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[GraphQL\] query ProductPage$/), {
            type: 'query',
            name: 'ProductPage',
            errors: 0,
            upstreamCalls: 1,
            transport: 'http',
            duration: {
                parse: expect.any(Number),
                validate: expect.any(Number),
                context: expect.any(Number),
                execute: expect.any(Number),
                total: expect.any(Number),
            },
        });
    });

    test('reports only execute and total when the operation has no phases', async () => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
        const event = {
            operation: {
                type: 'query',
                name: 'Plain',
                startedAt: performance.now(),
                errors: [],
                done: Promise.resolve(),
            },
            context: {
                logger,
                transport: 'in-process',
                signal: new AbortController().signal,
                upstream: { calls: () => 0 },
            },
        };

        await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() => expect(logger.info).toHaveBeenCalled());
        const metadata = logger.info.mock.calls[0]?.[1] as { duration: object };
        expect(Object.keys(metadata.duration).sort()).toEqual(['execute', 'total']);
    });

    test('logs a deferred operation once, after its last part', async () => {
        const { logger, send } = setup();

        await send('query Deferred { product(id: "p1") { id ... @defer { name } } }', undefined, 'text/event-stream');

        await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));
        expect(logger.info).toHaveBeenCalledWith(
            expect.stringContaining('query Deferred'),
            expect.objectContaining({ errors: 0, upstreamCalls: 1 })
        );
    });

    test('counts the errors of a deferred part over HTTP', async () => {
        const { logger, send } = setup();

        await send(
            'query Late { __typename ... @defer { product(id: "   ") { id } } }',
            undefined,
            'text/event-stream'
        );

        await vi.waitFor(() =>
            expect(logger.info).toHaveBeenCalledWith(
                expect.stringContaining('query Late'),
                expect.objectContaining({ errors: 1, upstreamCalls: 0, errorCodes: ['BAD_USER_INPUT'] })
            )
        );
    });

    describe('the logged operation name', () => {
        const loggedLine = async (name: string, maxNameLength = DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH) => {
            const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
            const event = {
                operation: { type: 'query', name, startedAt: performance.now(), errors: [], done: Promise.resolve() },
                context: { signal: new AbortController().signal, logger, upstream: { calls: () => 0 } },
            };
            await createOperationLogging({ maxNameLength })(event as never, () => Promise.resolve({ data: null }));
            await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));
            return (logger.info.mock.calls[0] as [string])[0];
        };

        test('stays whole at the length limit', async () => {
            const name = 'A'.repeat(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH);

            expect(await loggedLine(name)).toMatch(new RegExp(`^query ${name}$`));
        });

        test('is cut beyond the limit and ends with a marker that says so', async () => {
            const line = await loggedLine('A'.repeat(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH + 1));

            expect(line).toMatch(new RegExp(`^query A{${DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH}}\\.\\.\\.$`));
        });

        test('is cut at the length given in maxNameLength', async () => {
            expect(await loggedLine('ProductPage', 7)).toMatch(/^query Product\.\.\.$/);
        });

        test('is cut at 64 characters when no length is given', async () => {
            const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
            const event = {
                operation: {
                    type: 'query',
                    name: 'A'.repeat(65),
                    startedAt: performance.now(),
                    errors: [],
                    done: Promise.resolve(),
                },
                context: { signal: new AbortController().signal, logger, upstream: { calls: () => 0 } },
            };
            await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));
            await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));

            expect((logger.info.mock.calls[0] as [string])[0]).toMatch(/^query A{64}\.\.\.$/);
        });

        test('replaces characters a GraphQL name cannot contain, so a name cannot forge or split a log line', async () => {
            const line = await loggedLine('Evil\n[GraphQL] mutation Fake\u001b[31m 0ms');

            expect(line).toMatch(/^query Evil\?\?GraphQL\?\?mutation\?Fake\?\?31m\?0ms$/);
        });

        test('bounds an oversized name sent over HTTP', async () => {
            const { logger, send } = setup();

            await send(`query ${'N'.repeat(5000)} { product(id: "p1") { id } }`);

            const [line] = logger.info.mock.calls[0] as [string];
            expect(line.length).toBeLessThan(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH + 40);
            expect(line).toContain('...');
        });
    });

    test('names an anonymous operation', async () => {
        const { logger, send } = setup();

        await send('{ product(id: "p1") { id } }');

        expect(logger.info).toHaveBeenCalledWith(
            expect.stringMatching(/^\[GraphQL\] query \(anonymous\)$/),
            expect.objectContaining({ errors: 0, upstreamCalls: 1 })
        );
    });

    test('counts resolver errors', async () => {
        const { logger, send } = setup();

        await send('query Bad { product(id: "   ") { id } }');

        expect(logger.info).toHaveBeenCalledWith(
            expect.stringContaining('query Bad'),
            expect.objectContaining({ errors: 1, upstreamCalls: 0, errorCodes: ['BAD_USER_INPUT'] })
        );
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('rejects a level that is no logger method', () => {
        expect(() => createOperationLogging({ level: 'trace' as never })).toThrow(RangeError);
        expect(() => createOperationLogging({ level: 'toString' as never })).toThrow(RangeError);
    });

    test('rejects a name length that is not a positive integer', () => {
        for (const maxNameLength of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(() => createOperationLogging({ maxNameLength })).toThrow(RangeError);
        }
    });

    test('logs an operation whose chain rejects before the first part', async () => {
        const { logger } = setup();
        const yoga = createGraphqlServer(
            createGraphqlEngine({
                createClients: () => asApiClients({}),
                middleware: {
                    operation: [createOperationLogging(), () => Promise.reject(new GraphQLError('Slow down.'))],
                },
            }),
            { endpoint: '/api/graphql' }
        );
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);

        await yoga.fetch(
            'http://localhost/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ query: 'query Rejected { __typename }' }),
            },
            { routerContext }
        );

        await vi.waitFor(() =>
            expect(logger.info).toHaveBeenCalledWith(
                expect.stringContaining('query Rejected'),
                expect.objectContaining({ errors: 1, upstreamCalls: 0 })
            )
        );
    });

    test('counts the errors of every part, deferred ones included', async () => {
        const info = vi.fn();
        const event = {
            operation: {
                type: 'query',
                name: 'Parts',
                startedAt: performance.now(),
                errors: [new GraphQLError('initial'), new GraphQLError('deferred')],
                done: Promise.resolve(),
            },
            context: { signal: new AbortController().signal, logger: { info }, upstream: { calls: () => 0 } },
        };

        await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() =>
            expect(info).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ errors: 2, upstreamCalls: 0 })
            )
        );
    });

    test('logs the count the resolver context reports', async () => {
        const info = vi.fn();
        const event = {
            operation: {
                type: 'query',
                name: 'Ctx',
                startedAt: performance.now(),
                errors: [],
                done: Promise.resolve(),
            },
            context: { signal: new AbortController().signal, logger: { info }, upstream: { calls: () => 3 } },
        };

        await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() =>
            expect(info).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ errors: 0, upstreamCalls: 3 })
            )
        );
    });

    test('never logs variables', async () => {
        const { logger, send } = setup();

        await send('query Named($id: ID!) { product(id: $id) { id } }', { id: 'secret-value' });

        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('secret-value');
    });

    describe('the outcome of an operation', () => {
        const unexpected = () => new GraphQLError('boom', { cause: new Error('boom') });
        const coded = (code: string) => new GraphQLError('coded', { extensions: { code } });

        /** Runs the middleware on a finished operation and returns the one line it wrote. */
        async function logged(
            operation: Record<string, unknown> = {},
            options: Parameters<typeof createOperationLogging>[0] = {},
            transport = 'http'
        ) {
            const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
            const event = {
                operation: {
                    type: 'query',
                    name: 'Op',
                    startedAt: performance.now(),
                    errors: [],
                    done: Promise.resolve(),
                    ...operation,
                },
                context: { signal: new AbortController().signal, logger, transport, upstream: { calls: () => 0 } },
            };
            await createOperationLogging(options)(event as never, () => Promise.resolve({ data: null }));
            await vi.waitFor(() => {
                const total = Object.values(logger).reduce((sum, method) => sum + method.mock.calls.length, 0);
                expect(total).toBe(1);
            });
            const level = (['error', 'warn', 'info', 'debug'] as const).find((name) => logger[name].mock.calls.length);
            if (!level) {
                throw new Error('No log line was written');
            }
            const [message, metadata] = logger[level].mock.calls[0] as [string, Record<string, unknown>];
            return { level, message, metadata };
        }

        test('reports the transport and the duration as a number', async () => {
            const { metadata } = await logged({}, {}, 'in-process');

            expect(metadata).toMatchObject({
                transport: 'in-process',
                duration: expect.objectContaining({ total: expect.any(Number) }),
            });
        });

        test('logs a healthy operation at the configured level and names no error codes', async () => {
            const { level, metadata } = await logged();

            expect(level).toBe('info');
            expect(metadata).not.toHaveProperty('errorCodes');
        });

        test('logs an error the client caused at the configured level, with its code', async () => {
            const { level, metadata } = await logged({ errors: [coded('BAD_USER_INPUT'), coded('NOT_FOUND')] });

            expect(level).toBe('info');
            expect(metadata).toMatchObject({ errors: 2, errorCodes: ['BAD_USER_INPUT', 'NOT_FOUND'] });
        });

        test('treats a mapped SCAPI error and an error without code or cause as the client causing it', async () => {
            const mapped = new GraphQLError('Not found.', { cause: coded('NOT_FOUND') });
            const coercion = new GraphQLError('Variable "$id" of required type "ID!" was not provided.');

            const { level, metadata } = await logged({ errors: [mapped, coercion] });

            expect(level).toBe('info');
            expect(metadata).toMatchObject({ errors: 2, errorCodes: ['NOT_FOUND'] });
        });

        test.each([
            ['DEADLINE_EXCEEDED'],
            ['TOO_MANY_UPSTREAM_CALLS'],
            ['INTERNAL_SERVER_ERROR'],
        ])('escalates to a warning for %s', async (code) => {
            const { level, metadata } = await logged({ errors: [coded(code)] });

            expect(level).toBe('warn');
            expect(metadata).toMatchObject({ errorCodes: [code] });
        });

        test('escalates to a warning for a failure nobody mapped, and names it UNEXPECTED', async () => {
            const { level, metadata } = await logged({ errors: [unexpected()] });

            expect(level).toBe('warn');
            expect(metadata).toMatchObject({ errors: 1, errorCodes: ['UNEXPECTED'] });
        });

        test('escalates a quiet configured level, but never softens a stricter one', async () => {
            expect((await logged({ errors: [unexpected()] }, { level: 'debug' })).level).toBe('warn');
            expect((await logged({ errors: [unexpected()] }, { level: 'error' })).level).toBe('error');
            expect((await logged({ errors: [unexpected()] }, { level: 'warn' })).level).toBe('warn');
        });

        test('lists each code once and at most ten', async () => {
            const same = Array.from({ length: 5 }, () => coded('BAD_USER_INPUT'));
            const many = Array.from({ length: 12 }, (_, index) => coded(`CODE_${index}`));

            expect((await logged({ errors: same })).metadata).toMatchObject({
                errors: 5,
                errorCodes: ['BAD_USER_INPUT'],
            });
            const { metadata } = await logged({ errors: many });
            expect(metadata).toMatchObject({ errors: 12 });
            expect(metadata.errorCodes).toHaveLength(10);
        });

        test('escalates an error whose code faultCodes names', async () => {
            const own = coded('BUDGET_EXCEEDED');

            expect((await logged({ errors: [own] })).level).toBe('info');
            expect((await logged({ errors: [own] }, { faultCodes: ['BUDGET_EXCEEDED'] })).level).toBe('warn');
        });

        test('escalates a slow operation, at 1500 ms by default', async () => {
            const slow = await logged({ startedAt: performance.now() - 1600 });
            const quick = await logged({ startedAt: performance.now() - 1200 });

            expect(slow.level).toBe('warn');
            expect((slow.metadata.duration as { total: number }).total).toBeGreaterThanOrEqual(1500);
            expect(quick.level).toBe('info');
        });

        test('escalates a slow operation at the threshold given in slowMs', async () => {
            expect((await logged({ startedAt: performance.now() - 300 }, { slowMs: 250 })).level).toBe('warn');
            expect((await logged({ startedAt: performance.now() - 300 }, { slowMs: 5000 })).level).toBe('info');
        });

        test('rejects a slow threshold that is not a positive integer', () => {
            for (const slowMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
                expect(() => createOperationLogging({ slowMs })).toThrow(RangeError);
            }
        });
    });

    test.each([
        ['rejects', async () => Promise.reject(new RangeError('createUpstreamCallLimit: max must be valid'))],
        [
            'throws',
            () => {
                throw new RangeError('createUpstreamCallLimit: max must be valid');
            },
        ],
    ])('logs an operation as a fault when a middleware below it %s an exception the engine does not record', async (_how, broken) => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
        const yoga = createGraphqlServer(
            createGraphqlEngine({
                createClients: () => asApiClients({}),
                middleware: { operation: [createOperationLogging(), broken as GraphqlOperationMiddleware] },
            }),
            { endpoint: '/api/graphql' }
        );
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);

        const response = await yoga.fetch(
            'http://localhost/api/graphql',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ query: '{ __typename }' }),
            },
            { routerContext }
        );

        expect(response.status).toBeGreaterThanOrEqual(500);
        await vi.waitFor(() =>
            expect(logger.warn).toHaveBeenCalledWith(
                '[GraphQL] query (anonymous)',
                expect.objectContaining({ errors: 1, errorCodes: ['UNEXPECTED'] })
            )
        );
        expect(logger.info).not.toHaveBeenCalled();
    });
});
