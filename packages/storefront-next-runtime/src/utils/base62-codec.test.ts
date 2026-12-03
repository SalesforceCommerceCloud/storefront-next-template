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
import { decodeBase62, encodeBase62 } from './base62-codec';
import { normalizeUUID } from './uuid';

describe('ECOM Base62 codec', () => {
    it.each([
        ['1d6be09e-aaa0-4e2a-9ce9-f26d69051db5', 'abkuo0wKsUmusRwudFkaYYxrhF'],
        ['00000000-0000-0000-0000-000000000000', 'bekcaUkcaUkcaRkcaUkbYUkcaU'],
        ['ffffffff-ffff-ffff-ffff-ffffffffffff', 'abxKxKxKxKxKwRxKxKxGZKxKxK'],
    ])('matches the ECOM Java codec for %s', (uuid, encoded) => {
        const prefix = new TextEncoder().encode(uuid.slice(0, 18));
        expect(encodeBase62(prefix)).toBe(encoded);
        expect(decodeBase62(encoded)).toEqual(prefix);
        expect(normalizeUUID(uuid)).toBe(encoded);
    });

    it('rejects invalid input lengths', () => {
        expect(() => encodeBase62(new Uint8Array())).toThrow();
        expect(() => encodeBase62(new Uint8Array(46))).toThrow();
        expect(() => normalizeUUID('short')).toThrow();
    });
});
