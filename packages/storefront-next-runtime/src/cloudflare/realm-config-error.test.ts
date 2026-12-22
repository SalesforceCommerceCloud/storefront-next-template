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
import { describe, it, expect } from 'vitest';
import { isRealmConfigError } from './realm-config-error';

describe('isRealmConfigError', () => {
    it('is true for phase: "config"', () => {
        expect(isRealmConfigError({ phase: 'config' })).toBe(true);
    });

    it('is true for phase: "config_unavailable"', () => {
        expect(isRealmConfigError({ phase: 'config_unavailable' })).toBe(true);
    });

    it('is true when optional missing/realmId are present alongside a valid phase', () => {
        const error = { phase: 'config', missing: ['orgId'], realmId: 'realm-1' };
        expect(isRealmConfigError(error)).toBe(true);
    });

    it('is false for a plain Error with no phase property', () => {
        expect(isRealmConfigError(new Error('rpc down'))).toBe(false);
    });

    it('is false for an object with an unrecognized phase value', () => {
        expect(isRealmConfigError({ phase: 'something_else' })).toBe(false);
    });

    it.each([null, undefined, 'string', 42, true])('is false for primitive %s', (value) => {
        expect(isRealmConfigError(value)).toBe(false);
    });

    it('is false for an object with no own phase property', () => {
        expect(isRealmConfigError({ message: 'rpc down' })).toBe(false);
    });

    it('is false when phase is only inherited, not an own property', () => {
        expect(isRealmConfigError(Object.create({ phase: 'config' }))).toBe(false);
    });
});
