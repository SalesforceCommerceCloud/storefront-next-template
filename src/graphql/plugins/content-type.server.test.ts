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
/** The content-type allow-list helpers: how a header value is reduced to a media type, and which lists are accepted. */
import { describe, expect, test } from 'vitest';
import { isAllowedContentType, parseAllowedContentTypes } from './content-type.server';

describe('isAllowedContentType', () => {
    const allowed = parseAllowedContentTypes('test', ['application/json', 'application/graphql+json']);

    test.each([
        'application/json',
        'application/graphql+json',
        'application/json; charset=utf-8',
        'APPLICATION/JSON',
        ' application/json ',
        'application/json, text/plain',
    ])('accepts %s', (contentType) => {
        expect(isAllowedContentType(contentType, allowed)).toBe(true);
    });

    test.each([
        null,
        '',
        'text/plain',
        'application/jsonp',
        'application/graphql',
        'application/graphql-response+json',
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=x',
        'text/plain, application/json',
    ])('refuses %s', (contentType) => {
        expect(isAllowedContentType(contentType, allowed)).toBe(false);
    });

    test('matches whatever the list holds, whatever its case', () => {
        const custom = parseAllowedContentTypes('test', ['Application/GraphQL']);

        expect(isAllowedContentType('application/graphql', custom)).toBe(true);
        expect(isAllowedContentType('application/json', custom)).toBe(false);
    });
});

describe('parseAllowedContentTypes', () => {
    test('throws for an empty list, which would refuse every body', () => {
        expect(() => parseAllowedContentTypes('createX', [])).toThrow(
            'createX: allowedContentTypes must list at least one media type.'
        );
    });

    test.each([
        '*',
        '*/*',
        'application/*',
        'application/json; charset=utf-8',
        'application/json, text/plain',
        'json',
        '',
    ])('throws for %j, which is not a bare media type', (entry) => {
        expect(() => parseAllowedContentTypes('createX', ['application/json', entry])).toThrow(
            `createX: allowedContentTypes must list bare media types such as "application/json", not "${entry}".`
        );
    });
});
