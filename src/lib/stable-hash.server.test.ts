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
// @vitest-environment node
import { expect, it } from 'vitest';
import { stableHash } from './stable-hash.server';
it('ignores object key order at every nesting depth', () => {
    expect(stableHash({ b: [{ y: 2, x: 1 }], a: true })).toBe(stableHash({ a: true, b: [{ x: 1, y: 2 }] }));
});
it('preserves array order and distinguishes objects from entry arrays', () => {
    expect(stableHash({ a: 1 })).not.toBe(stableHash([['a', 1]]));
    expect(stableHash([1, 2])).not.toBe(stableHash([2, 1]));
});
it('omits undefined object fields but preserves explicit nulls', () => {
    expect(stableHash({ a: undefined })).toBe(stableHash({}));
    expect(stableHash({ a: null })).not.toBe(stableHash({}));
});
