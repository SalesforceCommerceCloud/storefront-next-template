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
/** `getGraphqlLogger`: the one place the layout of a GraphQL log message is decided. */
import { RouterContextProvider } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { getGraphqlLogger, withGraphqlPrefix } from '@/graphql/logger.server';
import { loggerContext } from '@/lib/logger.server';

const levels = ['error', 'warn', 'info', 'debug'] as const;
const mockLogger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() });

describe('withGraphqlPrefix', () => {
    test.each(levels)('prefixes the message of %s and passes the metadata on', (level) => {
        const base = mockLogger();
        withGraphqlPrefix(base)[level]('query ProductPage 84ms', { durationMs: 84 });
        expect(base[level]).toHaveBeenCalledExactlyOnceWith('[GraphQL] query ProductPage 84ms', { durationMs: 84 });
    });

    test('passes no metadata argument on when there is none', () => {
        const base = mockLogger();
        withGraphqlPrefix(base).info('ready');
        expect(base.info).toHaveBeenCalledExactlyOnceWith('[GraphQL] ready');
    });

    test('leaves the other levels untouched', () => {
        const base = mockLogger();
        withGraphqlPrefix(base).warn('slow');
        expect(base.error).not.toHaveBeenCalled();
        expect(base.info).not.toHaveBeenCalled();
        expect(base.debug).not.toHaveBeenCalled();
    });
});

describe('getGraphqlLogger', () => {
    test('prefixes the lines of the request logger', () => {
        const base = mockLogger();
        const routerContext = new RouterContextProvider();
        routerContext.set(loggerContext, base);
        getGraphqlLogger(routerContext).warn('request rejected', { code: 'X' });
        expect(base.warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] request rejected', { code: 'X' });
    });
});
