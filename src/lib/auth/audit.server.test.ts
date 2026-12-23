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
import { describe, expect, test, vi } from 'vitest';
import { logAuthAudit } from './audit.server';

describe('logAuthAudit', () => {
    test.each([
        { action: 'guest-session', target: 'guest-session', actor: 'guest', outcome: 'success' },
        { action: 'login', target: 'authenticated-session', actor: 'anonymous', outcome: 'failure', status: 401 },
        {
            action: 'graphql-request',
            target: '/api/graphql',
            actor: 'anonymous',
            outcome: 'denied',
            reason: 'invalid-token',
        },
    ] as const)('logs only audit fields at warn for $outcome', (event) => {
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
        const input = { ...event, access_token: 'secret', password: 'secret' };

        logAuthAudit(logger, input);

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Auth audit', {
            ...event,
            category: 'auth-audit',
            timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        });
    });
});
