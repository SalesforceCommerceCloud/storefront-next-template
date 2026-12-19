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
import { createActiveEntry } from './active-entry';

describe('createActiveEntry', () => {
    it('knows which history entry has its page on screen', () => {
        const activeEntry = createActiveEntry();
        expect(activeEntry.is('k1')).toBe(false);
        activeEntry.set('k1');
        expect(activeEntry.is('k1')).toBe(true);
        expect(activeEntry.is('k2')).toBe(false);
        activeEntry.set(null);
        expect(activeEntry.is('k1')).toBe(false);
    });

    it('keeps instances independent of each other', () => {
        const first = createActiveEntry();
        const second = createActiveEntry();
        first.set('k1');
        expect(second.is('k1')).toBe(false);
    });
});
