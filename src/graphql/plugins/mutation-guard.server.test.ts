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
/**
 * `createMutationGuard`: the Origin and content-type checks for mutations, directly and through the HTTP endpoint, and
 * the exemption of bearer and executor requests from the Origin check.
 */
import { GraphQLError, parse } from 'graphql';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
    bearerRouterContext,
    codeOf,
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    JSON_HEADERS,
    post,
} from '@/graphql/__fixtures__/harness';
import { createMutationGuard } from './mutation-guard.server';

vi.mock('graphql-yoga', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/yoga-options')).withInjectedYogaOptions(await importOriginal())
);
vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

beforeEach(() => vi.clearAllMocks());

const CREDENTIALS = { cookie: 'sid=secret' };
const mutation = 'mutation { betaTouch }';

describe('mutation origin and content-type checks', () => {
    test('runs a same-origin JSON mutation', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, { origin: 'http://localhost' });

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test.each([
        ['a foreign Origin', { origin: 'https://evil.example' }],
        ['a null Origin', { origin: 'null' }],
        ['no Origin', {}],
        ['only a cross-origin Referer', { referer: 'https://evil.example/en-US/cart' }],
        ['only an unparsable Referer', { referer: 'not a url' }],
        ['a null Origin and a same-origin Referer', { origin: 'null', referer: 'http://localhost/en-US/cart' }],
        [
            'a foreign Origin and a same-origin Referer',
            { origin: 'https://evil.example', referer: 'http://localhost/' },
        ],
        ['only Sec-Fetch-Site same-origin', { 'sec-fetch-site': 'same-origin' }],
    ])('rejects a mutation with %s', async (_name, headers) => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, headers);

        expect(response.status).toBe(403);
        expect(await codeOf(response)).toBe('MUTATION_ORIGIN_FORBIDDEN');
    });

    test('falls back to the Referer origin when Origin is absent', async () => {
        const { gql } = createTestGraphql();

        const same = await post(gql, mutation, { referer: 'http://localhost/en-US/cart?x=1' });
        const other = await post(gql, mutation, { referer: 'https://shop.example.com/en-US/cart' });

        expect(await same.json()).toEqual({ data: { betaTouch: true } });
        expect(other.status).toBe(403);
    });

    test('does not execute the mutation resolver when rejected', async () => {
        const probe = vi.fn(() => true);
        const { gql } = createTestGraphql({
            extensions: [
                {
                    name: 'probe',
                    typeDefs: 'extend type Query { _unused: Int } extend type Mutation { probe: Boolean! }',
                    resolvers: { Mutation: { probe } },
                },
            ],
        });

        await post(gql, 'mutation { probe }', { origin: 'https://evil.example' });
        expect(probe).not.toHaveBeenCalled();
        await post(gql, 'mutation { probe }', { origin: 'http://localhost' });
        expect(probe).toHaveBeenCalledTimes(1);
    });

    test('leaves queries open to any origin and to requests without Origin', async () => {
        const { gql } = createTestGraphql();

        for (const headers of [{}, { origin: 'https://evil.example' }] as Record<string, string>[]) {
            expect((await post(gql, '{ betaRequestHeaders }', headers)).status).toBe(200);
        }
    });

    test('rejects a form-encoded mutation, even from the same origin', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            ENDPOINT,
            {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost' },
                body: new URLSearchParams({ query: mutation }).toString(),
            },
            { routerContext: createRouterContext() }
        );

        expect(await codeOf(response)).toBe('MUTATION_CONTENT_TYPE_UNSUPPORTED');
    });

    test('accepts a JSON content-type with parameters', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, {
            origin: 'http://localhost',
            'content-type': 'application/json; charset=utf-8',
        });

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test('accepts application/graphql+json, which Yoga reads as JSON', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, {
            origin: 'http://localhost',
            'content-type': 'application/graphql+json',
        });

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test('rejects a bearer mutation that arrives without any content-type', async () => {
        const { gql } = createTestGraphql({
            plugins: [
                {
                    onRequestParse({ setRequestParser }) {
                        setRequestParser(() => Promise.resolve({ query: mutation }));
                    },
                },
            ],
        });

        const response = await gql.fetch(ENDPOINT, { method: 'POST' }, { routerContext: bearerRouterContext('token') });

        expect(response.status).toBe(415);
        expect(await codeOf(response)).toBe('MUTATION_CONTENT_TYPE_UNSUPPORTED');
    });

    test('rejects a mutation sent with GET', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            `${ENDPOINT}?query=${encodeURIComponent(mutation)}`,
            { method: 'GET', headers: { origin: 'http://localhost' } },
            { routerContext: createRouterContext() }
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(await response.json())).not.toContain('"betaTouch":true');
    });

    test('judges a multi-operation document by the selected operation', async () => {
        const { gql } = createTestGraphql();
        const document = 'query Read { betaRequestHeaders } mutation Write { betaTouch }';

        const read = await post(gql, document, { origin: 'https://evil.example' }, { operationName: 'Read' });
        const write = await post(gql, document, { origin: 'https://evil.example' }, { operationName: 'Write' });

        expect(read.status).toBe(200);
        expect(await codeOf(write)).toBe('MUTATION_ORIGIN_FORBIDDEN');
    });

    test('is not confused by the word mutation in a comment', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '# mutation { betaTouch }\n{ betaRequestHeaders }');

        expect(response.status).toBe(200);
    });
});

describe('createMutationGuard allowedOrigins', () => {
    /** Runs the guard on a JSON mutation to `http://localhost/api/graphql`; returns the result it stopped with, if any. */
    function runGuard(
        allowedOrigins: readonly string[] | undefined,
        headers: Record<string, string>,
        authentication: { type: 'session' } | { type: 'bearer'; token: string } = { type: 'session' }
    ) {
        const setResultAndStopExecution = vi.fn();
        const request = new Request('http://localhost/api/graphql', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
        });
        void createMutationGuard(allowedOrigins).onExecute?.({
            args: { document: parse(mutation), contextValue: { request, authentication, logger } },
            setResultAndStopExecution,
        } as never);
        return setResultAndStopExecution;
    }

    const codeOfResult = (stop: ReturnType<typeof vi.fn>) =>
        (stop.mock.calls[0]?.[0] as { errors: GraphQLError[] } | undefined)?.errors[0]?.extensions.code;

    test('allows nothing beyond the request origin by default', () => {
        expect(runGuard(undefined, { origin: 'https://shop.example.com' })).toHaveBeenCalledOnce();
        expect(runGuard(undefined, { origin: 'http://localhost' })).not.toHaveBeenCalled();
    });

    test('lets a listed origin send a mutation', () => {
        const allowed = ['https://shop.example.com'];

        expect(runGuard(allowed, { origin: 'https://shop.example.com' })).not.toHaveBeenCalled();
        expect(runGuard(allowed, { referer: 'https://shop.example.com/en-US/cart' })).not.toHaveBeenCalled();
    });

    test.each([
        ['an unlisted origin', { origin: 'https://evil.example' }],
        ['a listed origin with another scheme', { origin: 'http://shop.example.com' }],
        ['a listed origin with another port', { origin: 'https://shop.example.com:8443' }],
        ['a null Origin', { origin: 'null' }],
        ['no Origin', {}],
    ])('still rejects %s', (_name, headers) => {
        const stop = runGuard(['https://shop.example.com'], headers);

        expect(codeOfResult(stop)).toBe('MUTATION_ORIGIN_FORBIDDEN');
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('request rejected', {
            category: 'graphql-audit',
            action: 'submit-operation',
            target: 'graphql-endpoint',
            outcome: 'denied',
            timestamp: expect.any(String),
            actor: 'session',
            code: 'MUTATION_ORIGIN_FORBIDDEN',
            status: 403,
        });
    });

    test('still requires a JSON body from a listed origin', () => {
        const stop = runGuard(['https://shop.example.com'], {
            origin: 'https://shop.example.com',
            'content-type': 'text/plain',
        });

        expect(codeOfResult(stop)).toBe('MUTATION_CONTENT_TYPE_UNSUPPORTED');
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('request rejected', {
            category: 'graphql-audit',
            action: 'submit-operation',
            target: 'graphql-endpoint',
            outcome: 'denied',
            timestamp: expect.any(String),
            actor: 'session',
            code: 'MUTATION_CONTENT_TYPE_UNSUPPORTED',
            status: 415,
        });
    });

    test('writes no warning for a mutation it lets through', () => {
        runGuard(undefined, { origin: 'http://localhost' });

        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('lets a bearer request through without a listed origin', () => {
        expect(runGuard([], { origin: 'https://evil.example' }, { type: 'bearer', token: 't' })).not.toHaveBeenCalled();
    });

    test('throws on a wildcard', () => {
        expect(() => createMutationGuard(['*'])).toThrow(
            'createMutationGuard: allowedOrigins must list exact origins, not "*".'
        );
    });
});

describe('createMutationGuard allowedContentTypes', () => {
    const runWith = (contentType: string, allowedContentTypes?: readonly string[]) => {
        const setResultAndStopExecution = vi.fn();
        const request = new Request('http://localhost/api/graphql', {
            method: 'POST',
            headers: { 'content-type': contentType, origin: 'http://localhost' },
            body: '{}',
        });
        void createMutationGuard([], allowedContentTypes).onExecute?.({
            args: { document: parse(mutation), contextValue: { request, authentication: { type: 'session' }, logger } },
            setResultAndStopExecution,
        } as never);
        return setResultAndStopExecution;
    };

    test('lets exactly the listed types through', () => {
        expect(runWith('application/graphql', ['application/graphql'])).not.toHaveBeenCalled();
        expect(runWith('application/json', ['application/graphql'])).toHaveBeenCalledTimes(1);
    });

    test('allows JSON when no list is given', () => {
        expect(runWith('application/json')).not.toHaveBeenCalled();
        expect(runWith('application/x-www-form-urlencoded')).toHaveBeenCalledTimes(1);
    });

    test('throws on an empty list and on a pattern', () => {
        expect(() => createMutationGuard([], [])).toThrow(
            'createMutationGuard: allowedContentTypes must list at least'
        );
        expect(() => createMutationGuard([], ['*/*'])).toThrow(
            'createMutationGuard: allowedContentTypes must list bare media types'
        );
    });
});

describe('bearer requests', () => {
    test('run a mutation without Origin, Referer or Sec-Fetch-Site', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, {}, {}, bearerRouterContext());

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test('run a mutation from a foreign Origin', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, mutation, { origin: 'https://evil.example' }, {}, bearerRouterContext());

        expect(await response.json()).toEqual({ data: { betaTouch: true } });
    });

    test('still need a JSON content type for a mutation', async () => {
        const { gql } = createTestGraphql();

        const response = await gql.fetch(
            ENDPOINT,
            {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ query: mutation }).toString(),
            },
            { routerContext: bearerRouterContext() }
        );

        expect(await codeOf(response)).toBe('MUTATION_CONTENT_TYPE_UNSUPPORTED');
    });

    test('do not exempt a following cookie request from the Origin check', async () => {
        const { gql } = createTestGraphql();

        await post(gql, mutation, {}, {}, bearerRouterContext());
        const response = await post(gql, mutation, { cookie: CREDENTIALS.cookie });

        expect(response.status).toBe(403);
        expect(await codeOf(response)).toBe('MUTATION_ORIGIN_FORBIDDEN');
    });
});

describe('executor requests', () => {
    /** Runs the guard's `onExecute` for a mutation that arrived over `transport` as a session (cookie-less) request. */
    function runGuard(transport: 'http' | 'executor', headers: Record<string, string> = {}) {
        const setResultAndStopExecution = vi.fn();
        const request = new Request(ENDPOINT, { method: 'POST', headers: { ...JSON_HEADERS, ...headers } });
        const plugin = createMutationGuard();
        (plugin.onExecute as (payload: unknown) => void)({
            args: {
                document: parse(mutation),
                operationName: undefined,
                contextValue: { request, transport, authentication: { type: 'session' }, logger },
            },
            setResultAndStopExecution,
        });
        return setResultAndStopExecution;
    }

    test('run a session mutation without Origin or Referer', () => {
        expect(runGuard('executor')).not.toHaveBeenCalled();
    });

    test('still need a JSON content type for a mutation', () => {
        const stop = runGuard('executor', { 'content-type': 'text/plain' });

        expect(stop).toHaveBeenCalledOnce();
    });

    test('are the only session requests exempt from the Origin check', () => {
        expect(runGuard('http')).toHaveBeenCalledOnce();
    });
});
