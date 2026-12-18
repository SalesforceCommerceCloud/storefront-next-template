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
import { describe, expect, it } from 'vitest';

const { FAULT_CODES, isFaultCode } = await import('@/graphql/fault-codes.server');

describe('fault codes', () => {
    it('names the codes by their wire values', () => {
        expect(FAULT_CODES).toEqual({
            DEADLINE_EXCEEDED: 'DEADLINE_EXCEEDED',
            TOO_MANY_UPSTREAM_CALLS: 'TOO_MANY_UPSTREAM_CALLS',
            INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
            NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
            RATE_LIMITED: 'RATE_LIMITED',
            PASSWORD_UPDATED_LOGIN_FAILED: 'PASSWORD_UPDATED_LOGIN_FAILED',
            BASKET_QUALIFICATION_UNAVAILABLE: 'BASKET_QUALIFICATION_UNAVAILABLE',
        });
    });

    it.each(Object.values(FAULT_CODES))('recognizes %s as a fault', (code) => {
        expect(isFaultCode(code)).toBe(true);
    });

    it.each(['BAD_USER_INPUT', 'NOT_FOUND', '', 'deadline_exceeded'])('does not treat %j as a fault', (code) => {
        expect(isFaultCode(code)).toBe(false);
    });
});
