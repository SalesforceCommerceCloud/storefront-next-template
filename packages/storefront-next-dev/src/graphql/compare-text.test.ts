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
import { compareText } from './compare-text';

describe('compareText', () => {
    it('orders by code unit: upper case before lower case, a prefix before its extension', () => {
        expect(['b', 'a', 'B', 'ab', 'A'].sort(compareText)).toEqual(['A', 'B', 'a', 'ab', 'b']);
    });

    it('is zero for equal text', () => {
        expect(compareText('x', 'x')).toBe(0);
    });
});
