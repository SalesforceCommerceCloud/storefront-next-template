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
/** Persisted-operation rejections happen before an operation exists, so this plugin is what makes them visible. */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRouterContext } from '@/graphql/__fixtures__/harness';
import { createGraphqlEngine } from '@/graphql/engine.server';
import { createGraphqlServer } from '@/graphql/graphql.server';
import { createApiClientStats } from '@/lib/api-clients.stats.server';
import type { Logger } from '@/lib/logger';
import { loggerContext } from '@/lib/logger.server';

const TRACER_KEY = Symbol.for('sfnext.otel.tracer');
const slot = globalThis as Record<symbol, unknown>;

afterEach(() => {
    delete slot[TRACER_KEY];
});

function setup() {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
    const span = { setAttributes: vi.fn(), end: vi.fn() };
    const tracer = { startSpan: vi.fn(() => span) };
    const yoga = createGraphqlServer(
        createGraphqlEngine({ createClients: () => ({ stats: createApiClientStats().stats }) as never }),
        {
            endpoint: '/api/graphql',
            persistedOperations: { known: '{ __typename }' },
        }
    );
    const send = async (body: Record<string, unknown>) => {
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);
        const response = await yoga.fetch(
            'http://localhost/api/graphql',
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
            { routerContext }
        );
        return { status: response.status, body: (await response.json()) as unknown };
    };
    return { logger, span, tracer, send };
}

const persisted = (sha256Hash: string) => ({ extensions: { persistedQuery: { version: 1, sha256Hash } } });

describe('persisted-operation rejections', () => {
    test.each([
        ['an id that is not on the list', persisted('unknown'), 'PERSISTED_QUERY_NOT_IN_LIST'],
        ['a request with neither', {}, 'PERSISTED_QUERY_ID_REQUIRED'],
        ['a document without an id', { query: '{ __typename }' }, 'CANNOT_SEND_PQ_ID_AND_BODY'],
        [
            'an id together with a document',
            { query: '{ __typename }', ...persisted('known') },
            'CANNOT_SEND_PQ_ID_AND_BODY',
        ],
    ])('logs a warning with the code for %s', async (_title, body, code) => {
        const { logger, send } = setup();

        await send(body);

        expect(logger.warn).toHaveBeenCalledWith('[GraphQL] request rejected', {
            category: 'graphql-audit',
            action: 'submit-operation',
            target: 'graphql-endpoint',
            outcome: 'denied',
            timestamp: expect.any(String),
            actor: 'client',
            code,
        });
    });

    test('leaves an accepted persisted operation unlogged', async () => {
        const { logger, send } = setup();

        const response = await send(persisted('known'));

        expect(response.body).toMatchObject({ data: { __typename: 'Query' } });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('records a span with the code while tracing is on', async () => {
        const { span, tracer, send } = setup();
        slot[TRACER_KEY] = tracer;

        await send(persisted('unknown'));

        expect(tracer.startSpan).toHaveBeenCalledWith('sfnext.graphql.rejection');
        expect(span.setAttributes).toHaveBeenCalledWith({
            'sfnext.graphql.outcome': 'rejected',
            'sfnext.graphql.error_codes': ['PERSISTED_QUERY_NOT_IN_LIST'],
        });
        expect(span.end).toHaveBeenCalledTimes(1);
    });

    test('records no span while tracing is off', async () => {
        const { tracer, send } = setup();

        await send(persisted('unknown'));

        expect(tracer.startSpan).not.toHaveBeenCalled();
    });
});
