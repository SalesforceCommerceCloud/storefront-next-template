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
    DEFAULT_ALLOWED_CONTENT_TYPES,
    DEFAULT_ALLOWED_REQUEST_HEADERS,
    DEFAULT_ALLOWED_RESPONSE_HEADERS,
    DEFAULT_CORS_ALLOWED_ORIGINS,
    DEFAULT_GRAPHQL_RULES,
    DEFAULT_MAX_COERCION_ERRORS,
    DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH,
    DEFAULT_MAX_VALIDATION_ERRORS,
    DEFAULT_MUTATION_ALLOWED_ORIGINS,
} from './config.server';
import schemaModule from './schema/schema-module.server';

const nested = (depth: number) => `{ ${'a { '.repeat(depth)}x${' }'.repeat(depth)} }`;

describe('config.server', () => {
    test('allows four deferrals and one stream together and limits each independently', () => {
        const errors = (defers: number, streams: number) => {
            const source = `{ ${'... @defer { __typename } '.repeat(defers)} ${'items @stream '.repeat(streams)} }`;
            return validate(schemaModule, parse(source), [...DEFAULT_GRAPHQL_RULES]).map((error) => error.message);
        };
        expect(errors(4, 1)).toEqual([]);
        expect(errors(5, 1)).toEqual(['@defer count is 5, the limit is 4.']);
        expect(errors(4, 2)).toEqual(['@stream count is 2, the limit is 1.']);
    });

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

    test('accepts JSON request bodies only by default', () => {
        expect(DEFAULT_ALLOWED_CONTENT_TYPES).toEqual(['application/json', 'application/graphql+json']);
    });

    test('reports one validation error and one variable error per request by default', () => {
        expect([DEFAULT_MAX_VALIDATION_ERRORS, DEFAULT_MAX_COERCION_ERRORS]).toEqual([1, 1]);
    });

    test('logs operation names up to 64 characters by default', () => {
        expect(DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH).toBe(64);
    });

    test('allows no extra origins by default', () => {
        expect(DEFAULT_MUTATION_ALLOWED_ORIGINS).toEqual([]);
        expect(DEFAULT_CORS_ALLOWED_ORIGINS).toEqual([]);
    });
});
