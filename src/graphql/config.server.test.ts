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
/** The storefront defaults of `config.server.ts`. */
import { parse, validate } from 'graphql';
import { describe, expect, test } from 'vitest';
import { BEARER_CONTEXT_HEADERS } from '@/lib/api-clients.server';
import {
    DEFAULT_ALLOWED_REQUEST_HEADERS,
    DEFAULT_ALLOWED_RESPONSE_HEADERS,
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_MUTATION_ALLOWED_ORIGINS,
} from './config.server';
import schemaModule from './schema/schema-module.server';

const nested = (depth: number) => `{ ${'a { '.repeat(depth)}x${' }'.repeat(depth)} }`;

describe('config.server', () => {
    test('limits query depth to 20 by default', () => {
        const messages = (depth: number) =>
            validate(schemaModule, parse(nested(depth)), [...DEFAULT_GRAPHQL_RULES]).map((error) => error.message);

        expect(messages(19)).toEqual([]);
        expect(messages(21).join()).toMatch(/depth/i);
    });

    test('lets requests send the bearer context headers', () => {
        expect(DEFAULT_ALLOWED_REQUEST_HEADERS).toEqual(expect.arrayContaining([...BEARER_CONTEXT_HEADERS]));
        expect(DEFAULT_ALLOWED_REQUEST_HEADERS).toContain('authorization');
    });

    test('lets responses carry the body framing, the request id and the CORS decision', () => {
        expect(DEFAULT_ALLOWED_RESPONSE_HEADERS).toEqual(
            expect.arrayContaining(['content-type', 'x-request-id', 'vary', 'access-control-allow-origin'])
        );
        expect(DEFAULT_ALLOWED_RESPONSE_HEADERS).not.toContain('set-cookie');
    });

    test('allows no extra origins by default', () => {
        expect(DEFAULT_MUTATION_ALLOWED_ORIGINS).toEqual([]);
        expect(DEFAULT_CORS_ALLOWED_ORIGINS).toEqual([]);
    });
});
