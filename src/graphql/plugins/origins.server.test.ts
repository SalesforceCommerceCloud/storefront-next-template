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
/** `requestOrigin` and `assertExactOrigins`: what the mutation guard and CORS share. */
import { describe, expect, test } from 'vitest';
import { assertExactOrigins, requestOrigin } from './origins.server';

const requestWith = (headers: Record<string, string>) => new Request('http://localhost/api/graphql', { headers });

describe('requestOrigin', () => {
    test('returns the Origin header', () => {
        expect(requestOrigin(requestWith({ origin: 'https://shop.example' }))).toBe('https://shop.example');
    });

    test('prefers the Origin header over the Referer', () => {
        expect(requestOrigin(requestWith({ origin: 'https://a.example', referer: 'https://b.example/page' }))).toBe(
            'https://a.example'
        );
    });

    test('falls back to the origin of the Referer', () => {
        expect(requestOrigin(requestWith({ referer: 'https://shop.example/cart?x=1' }))).toBe('https://shop.example');
    });

    test('is null for a Referer that is not a URL', () => {
        expect(requestOrigin(requestWith({ referer: 'not a url' }))).toBeNull();
    });

    test('is null without Origin and Referer', () => {
        expect(requestOrigin(requestWith({}))).toBeNull();
    });
});

describe('assertExactOrigins', () => {
    test('accepts exact origins and an empty list', () => {
        expect(() => assertExactOrigins('createCors', ['https://shop.example'])).not.toThrow();
        expect(() => assertExactOrigins('createCors', [])).not.toThrow();
    });

    test('refuses the wildcard and names the factory', () => {
        expect(() => assertExactOrigins('createMutationGuard', ['https://shop.example', '*'])).toThrow(
            'createMutationGuard: allowedOrigins must list exact origins, not "*".'
        );
    });
});
