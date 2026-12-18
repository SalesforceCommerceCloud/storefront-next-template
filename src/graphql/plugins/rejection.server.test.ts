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

/** `rejectOperation`: the result a guard stops an operation with, and the warning that records it. */
import { GraphQLError } from 'graphql';
import { describe, expect, test, vi } from 'vitest';
import type { Logger } from '@/lib/logger';
import { rejectOperation } from './rejection.server';

const loggerOf = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) satisfies Logger;

describe('rejectOperation', () => {
    test('returns a result with one error that carries the code and the HTTP status', () => {
        const result = rejectOperation(
            { logger: loggerOf(), authentication: { type: 'session' } },
            'SOME_CODE',
            'Not allowed.',
            403
        );

        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toBeInstanceOf(GraphQLError);
        expect(result.errors[0]?.message).toBe('Not allowed.');
        expect(result.errors[0]?.extensions).toEqual({ code: 'SOME_CODE', http: { status: 403 } });
    });

    test('stamps the record with the time of the rejection', () => {
        vi.useFakeTimers({ now: new Date('2026-12-18T15:00:00.000Z') });
        const logger = loggerOf();

        rejectOperation({ logger, authentication: { type: 'session' } }, 'SOME_CODE', 'Not allowed.', 403);
        vi.useRealTimers();

        expect(logger.warn).toHaveBeenCalledWith(
            'request rejected',
            expect.objectContaining({ timestamp: '2026-12-18T15:00:00.000Z' })
        );
    });

    test('writes one warning with the code and the status, so a rejection is visible at the production default level', () => {
        const logger = loggerOf();

        rejectOperation(
            { logger, authentication: { type: 'bearer', token: 'secret' } },
            'SOME_CODE',
            'Not allowed.',
            415
        );

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('request rejected', {
            category: 'graphql-audit',
            action: 'submit-operation',
            target: 'graphql-endpoint',
            outcome: 'denied',
            timestamp: expect.any(String),
            actor: 'bearer',
            code: 'SOME_CODE',
            status: 415,
        });
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalled();
    });
});
