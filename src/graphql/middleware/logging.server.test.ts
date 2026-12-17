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
import { createOperationLogging } from './logging.server';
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
            context: { logger, upstream: { calls: () => 2 } },
        };

        await createOperationLogging({ level: 'debug' })(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() =>
            expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('query Quiet'), {
                errors: 0,
                upstreamCalls: 2,
            })
        );
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('logs the operation type, name, duration, error count and upstream calls once it is done', async () => {
        const { logger, send } = setup();

        await send('query ProductPage { product(id: "p1") { id name } }');

        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[GraphQL\] query ProductPage \d+ms$/), {
            errors: 0,
            upstreamCalls: 1,
        });
    });

    test('logs a deferred operation once, after its last part', async () => {
        const { logger, send } = setup();

        await send('query Deferred { product(id: "p1") { id ... @defer { name } } }', undefined, 'text/event-stream');

        await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('query Deferred'), {
            errors: 0,
            upstreamCalls: 1,
        });
    });

    test('counts the errors of a deferred part over HTTP', async () => {
        const { logger, send } = setup();

        await send(
            'query Late { __typename ... @defer { product(id: "   ") { id } } }',
            undefined,
            'text/event-stream'
        );

        await vi.waitFor(() =>
            expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('query Late'), {
                errors: 1,
                upstreamCalls: 0,
            })
        );
    });

    describe('the logged operation name', () => {
        const loggedLine = async (name: string, maxNameLength = DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH) => {
            const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
            const event = {
                operation: { type: 'query', name, startedAt: performance.now(), errors: [], done: Promise.resolve() },
                context: { logger, upstream: { calls: () => 0 } },
            };
            await createOperationLogging({ maxNameLength })(event as never, () => Promise.resolve({ data: null }));
            await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));
            return (logger.info.mock.calls[0] as [string])[0];
        };

        test('stays whole at the length limit', async () => {
            const name = 'A'.repeat(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH);

            expect(await loggedLine(name)).toMatch(new RegExp(`^\\[GraphQL\\] query ${name} \\d+ms$`));
        });

        test('is cut beyond the limit and ends with a marker that says so', async () => {
            const line = await loggedLine('A'.repeat(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH + 1));

            expect(line).toMatch(
                new RegExp(`^\\[GraphQL\\] query A{${DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH}}\\.\\.\\. \\d+ms$`)
            );
        });

        test('is cut at the length given in maxNameLength', async () => {
            expect(await loggedLine('ProductPage', 7)).toMatch(/^\[GraphQL\] query Product\.\.\. \d+ms$/);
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
                context: { logger, upstream: { calls: () => 0 } },
            };
            await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));
            await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(1));

            expect((logger.info.mock.calls[0] as [string])[0]).toMatch(/^\[GraphQL\] query A{64}\.\.\. \d+ms$/);
        });

        test('replaces characters a GraphQL name cannot contain, so a name cannot forge or split a log line', async () => {
            const line = await loggedLine('Evil\n[GraphQL] mutation Fake\u001b[31m 0ms');

            expect(line).toMatch(/^\[GraphQL\] query Evil\?\?GraphQL\?\?mutation\?Fake\?\?31m\?0ms \d+ms$/);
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

        expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[GraphQL\] query \(anonymous\) \d+ms$/), {
            errors: 0,
            upstreamCalls: 1,
        });
    });

    test('counts resolver errors', async () => {
        const { logger, send } = setup();

        await send('query Bad { product(id: "   ") { id } }');

        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('query Bad'), {
            errors: 1,
            upstreamCalls: 0,
        });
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
            expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('query Rejected'), {
                errors: 1,
                upstreamCalls: 0,
            })
        );
    });

    test('counts the errors of every part, deferred ones included', async () => {
        const info = vi.fn();
        const event = {
            operation: {
                type: 'query',
                name: 'Parts',
                startedAt: performance.now(),
                errors: [new Error('initial'), new Error('deferred')],
                done: Promise.resolve(),
            },
            context: { logger: { info }, upstream: { calls: () => 0 } },
        };

        await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.anything(), { errors: 2, upstreamCalls: 0 }));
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
            context: { logger: { info }, upstream: { calls: () => 3 } },
        };

        await createOperationLogging()(event as never, () => Promise.resolve({ data: null }));

        await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.anything(), { errors: 0, upstreamCalls: 3 }));
    });

    test('never logs variables', async () => {
        const { logger, send } = setup();

        await send('query Named($id: ID!) { product(id: $id) { id } }', { id: 'secret-value' });

        expect(JSON.stringify(logger.info.mock.calls)).not.toContain('secret-value');
    });
});
