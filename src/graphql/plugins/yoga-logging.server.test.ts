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
/** Yoga's own log lines (masked errors, internal warnings) reach the request logger in the GraphQL message layout. */
import { Logger as HiveLogger } from '@graphql-hive/logger';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRouterContext } from '@/graphql/__fixtures__/harness';
import { createGraphqlEngine } from '@/graphql/engine.server';
import { createGraphqlServer } from '@/graphql/graphql.server';
import { setLogLevel, type Logger } from '@/lib/logger';
import { loggerContext } from '@/lib/logger.server';
import { createYogaLogging, createYogaWriter, yogaLevel } from './yoga-logging.server';

afterEach(() => {
    setLogLevel(undefined);
});

const appLogger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) satisfies Logger;

describe('createYogaWriter', () => {
    test.each([
        ['error', 'error'],
        ['warn', 'warn'],
        ['info', 'info'],
        ['debug', 'debug'],
        ['trace', 'debug'],
    ] as const)('writes a %s line to the %s method with its message and attributes', (level, method) => {
        const logger = appLogger();

        void createYogaWriter(() => logger).write(level, { requestId: 'r1' }, 'Something happened');

        expect(logger[method]).toHaveBeenCalledWith('Something happened', { requestId: 'r1' });
    });

    test('writes a line without attributes or message', () => {
        const logger = appLogger();

        void createYogaWriter(() => logger).write('warn', null, undefined);

        expect(logger.warn).toHaveBeenCalledWith('yoga warn', {});
    });

    test('keeps a list of attributes under one key', () => {
        const logger = appLogger();

        void createYogaWriter(() => logger).write('warn', ['a', 'b'], 'list');

        expect(logger.warn).toHaveBeenCalledWith('list', { values: ['a', 'b'] });
    });
});

describe('yogaLevel', () => {
    test('lets warnings and errors through, and hides Yoga’s informational lines', () => {
        const logger = appLogger();
        const hive = new HiveLogger({ level: yogaLevel, writers: [createYogaWriter(() => logger)] });

        void hive.info('Request processed');
        void hive.warn('careful');
        void hive.error('broken');

        expect(logger.info).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledTimes(1);
    });

    test('lets everything through while the application logs at debug, following later changes', () => {
        const logger = appLogger();
        const hive = new HiveLogger({ level: yogaLevel, writers: [createYogaWriter(() => logger)] });

        setLogLevel('debug');
        void hive.info('Request processed');

        expect(logger.info).toHaveBeenCalledTimes(1);
    });
});

describe('createYogaLogging', () => {
    test('writes a line outside a request to the application logger in the GraphQL layout', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        void createYogaLogging().logging.warn('outside a request');

        expect(warn).toHaveBeenCalledWith(expect.stringContaining('[GraphQL] outside a request'), expect.anything());
        warn.mockRestore();
    });
});

describe('Yoga logging in an instance', () => {
    function setup() {
        const logger = appLogger();
        const yoga = createGraphqlServer(
            createGraphqlEngine({
                createClients: () => {
                    throw new Error('boom');
                },
            }),
            { endpoint: '/api/graphql' }
        );
        const send = async () => {
            const routerContext = createRouterContext();
            routerContext.set(loggerContext, logger);
            const response = await yoga.fetch(
                'http://localhost/api/graphql',
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' },
                    body: JSON.stringify({ query: '{ product(id: "p1") { id } }' }),
                },
                { routerContext }
            );
            await response.text();
        };
        return { logger, send };
    }

    test('writes a masked error to the request logger in the GraphQL layout, without the request-processed line', async () => {
        const { logger, send } = setup();

        await send();

        const lines = Object.values(logger).flatMap((method) => method.mock.calls as [string, unknown][]);
        expect(lines.map(([message]) => message).every((message) => message.startsWith('[GraphQL] '))).toBe(true);
        expect(logger.error).toHaveBeenCalledWith(
            '[GraphQL] yoga error',
            expect.objectContaining({ requestId: 'req-1', err: expect.objectContaining({ message: 'boom' }) })
        );
        expect(logger.info).not.toHaveBeenCalled();
    });
});
