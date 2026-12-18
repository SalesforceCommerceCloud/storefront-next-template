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
/** The content-type guard: a request to the endpoint that carries a body must carry one of the allowed types. */
import type { GraphQLError } from 'graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createContentTypeGuard } from './content-type-guard.server';

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

beforeEach(() => vi.clearAllMocks());

const run = (method: string, contentType?: string, allowed?: readonly string[]) => {
    const setResultAndStopExecution = vi.fn();
    const request = new Request('http://localhost/api/graphql', {
        method,
        headers: contentType === undefined ? {} : { 'content-type': contentType },
        ...(method !== 'GET' && contentType !== undefined && { body: '{}' }),
    });
    void createContentTypeGuard(allowed).onExecute?.({
        args: { contextValue: { request, logger, authentication: { type: 'session' } } },
        setResultAndStopExecution,
    } as never);
    return setResultAndStopExecution;
};

describe('createContentTypeGuard with the default list', () => {
    test.each([
        'application/json',
        'application/json; charset=utf-8',
        'APPLICATION/JSON',
        'application/graphql+json',
        'application/json, text/plain',
    ])('lets a POST with %s through', (contentType) => {
        expect(run('POST', contentType)).not.toHaveBeenCalled();
    });

    test.each([
        [
            'a form-encoded body, which a cross-site form can send without a preflight',
            'application/x-www-form-urlencoded',
        ],
        ['a raw GraphQL body', 'application/graphql'],
        ['a plain text body', 'text/plain'],
        ['a multipart body', 'multipart/form-data; boundary=x'],
        ['a lookalike media type', 'application/jsonp'],
        ['a response media type', 'application/graphql-response+json'],
        ['a list that starts with another type', 'text/plain, application/json'],
        ['no content type', undefined],
    ])('refuses a POST with %s with 415', (_name, contentType) => {
        const stop = run('POST', contentType);

        expect(stop).toHaveBeenCalledTimes(1);
        const [{ errors }] = stop.mock.calls[0] as [{ errors: GraphQLError[] }];
        expect(errors).toHaveLength(1);
        expect(errors[0].message).toBe('The content type of the request body is not supported.');
        expect(errors[0].extensions).toEqual({ code: 'CONTENT_TYPE_UNSUPPORTED', http: { status: 415 } });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('request rejected', {
            category: 'graphql-audit',
            action: 'submit-operation',
            target: 'graphql-endpoint',
            outcome: 'denied',
            timestamp: expect.any(String),
            actor: 'session',
            code: 'CONTENT_TYPE_UNSUPPORTED',
            status: 415,
        });
    });

    test('writes no warning for a request it lets through', () => {
        run('POST', 'application/json');

        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('refuses a QUERY request, which Yoga reads the body of like a POST, with a form-encoded body', () => {
        expect(run('QUERY', 'application/x-www-form-urlencoded')).toHaveBeenCalledTimes(1);
        expect(run('QUERY', 'application/json')).not.toHaveBeenCalled();
    });

    test('leaves a GET, which carries no body, to the rest of the server', () => {
        expect(run('GET', 'application/x-www-form-urlencoded')).not.toHaveBeenCalled();
    });
});

describe('createContentTypeGuard with a configured list', () => {
    test('lets exactly the listed types through', () => {
        const allowed = ['application/graphql', 'application/json'];

        expect(run('POST', 'application/graphql', allowed)).not.toHaveBeenCalled();
        expect(run('POST', 'application/json', allowed)).not.toHaveBeenCalled();
        expect(run('POST', 'application/graphql+json', allowed)).toHaveBeenCalledTimes(1);
        expect(run('POST', 'application/x-www-form-urlencoded', allowed)).toHaveBeenCalledTimes(1);
    });

    test('rejects a list that is empty or holds a pattern, when the guard is created', () => {
        expect(() => createContentTypeGuard([])).toThrow(
            'createContentTypeGuard: allowedContentTypes must list at least'
        );
        expect(() => createContentTypeGuard(['application/*'])).toThrow(
            'createContentTypeGuard: allowedContentTypes must list bare media types'
        );
    });
});
