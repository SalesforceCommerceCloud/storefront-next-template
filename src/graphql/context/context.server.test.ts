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
/** Operation context tests: services, credential stripping and signal composition. */
import { RouterContextProvider } from 'react-router';
import { loggerContext } from '@/lib/logger.server';
import { describe, expect, test, vi } from 'vitest';
import {
    bearerRouterContext,
    createRouterContext,
    createTestGraphql,
    ENDPOINT,
    post,
} from '@/graphql/__fixtures__/harness';
import { fakeSession } from '@/graphql/__fixtures__/session';
import { createOperationContext } from './context.server';

vi.mock('@/graphql/schema/schema.server', async (importOriginal) =>
    (await import('@/graphql/__fixtures__/schema-extensions')).withInjectedExtensions(await importOriginal())
);

const CREDENTIALS = { cookie: 'sid=secret', authorization: 'Bearer secret' };
const services = { tag: 'svc' };
const build = () => services;

describe('createOperationContext', () => {
    test('merges the services with a credential-free request and a signal', () => {
        const page = new AbortController();
        const request = new Request('http://localhost/p?x=1', {
            method: 'POST',
            headers: { Cookie: 'sid=1', Authorization: 'Bearer x', 'X-Keep': 'yes' },
            body: 'payload',
            signal: page.signal,
        });

        const context = createOperationContext(request, build);

        expect(context.tag).toBe('svc');
        expect(context.request.url).toBe('http://localhost/p?x=1');
        expect(context.request.method).toBe('POST');
        expect(context.request.headers.get('cookie')).toBeNull();
        expect(context.request.headers.get('authorization')).toBeNull();
        expect(context.request.headers.get('x-keep')).toBe('yes');
        expect(context.request.body).toBeNull();
        expect(context.request.signal.aborted).toBe(false);
        page.abort();
        expect(context.signal.aborted).toBe(true);
        expect(context.request.signal.aborted).toBe(true);
    });

    test('hands the signal and the original request to createServices', () => {
        const createServices = vi.fn(build);
        const request = new Request('http://localhost/', { headers: { authorization: 'Bearer abc' } });

        const context = createOperationContext(request, createServices);

        expect(createServices).toHaveBeenCalledWith({ request, signal: context.signal });
        expect(request.headers.get('authorization')).toBe('Bearer abc');
        expect(context.request.headers.get('authorization')).toBeNull();
    });

    test('aborts the signal with the page request', () => {
        const controller = new AbortController();
        const context = createOperationContext(new Request('http://localhost/', { signal: controller.signal }), build);

        controller.abort(new Error('gone'));

        expect(context.signal.aborted).toBe(true);
        expect((context.signal.reason as Error).message).toBe('gone');
    });

    test('abort ends the signal handed to the services and the stripped request', () => {
        const createServices = vi.fn(({ signal }: { signal: AbortSignal }) => ({ servicesSignal: signal }));
        const context = createOperationContext(new Request('http://localhost/'), createServices);

        expect(context.servicesSignal.aborted).toBe(false);
        context.abort(new Error('operation over'));

        expect(context.servicesSignal.aborted).toBe(true);
        expect(context.signal.aborted).toBe(true);
        expect(context.request.signal.aborted).toBe(true);
        expect((context.servicesSignal.reason as Error).message).toBe('operation over');
    });

    test('abort does not abort the incoming request', () => {
        const request = new Request('http://localhost/');

        createOperationContext(request, build).abort();

        expect(request.signal.aborted).toBe(false);
    });
});

describe('credential stripping through the context factory', () => {
    const seen = (data: { betaRequestHeaders: string }) => JSON.parse(data.betaRequestHeaders);

    test.each([
        ['lowercase', { cookie: CREDENTIALS.cookie, authorization: CREDENTIALS.authorization }],
        ['mixed case', { Cookie: CREDENTIALS.cookie, AUTHORIZATION: CREDENTIALS.authorization }],
    ])('never reaches resolvers over HTTP (%s header names)', async (_name, headers) => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ betaRequestHeaders }', { ...headers, origin: 'http://localhost' });
        const { data } = (await response.json()) as { data: { betaRequestHeaders: string } };

        expect(seen(data)).toEqual({ cookie: null, authorization: null, origin: 'http://localhost' });
    });

    test('hands the router context and the signal to client creation', async () => {
        const { gql, createClients } = createTestGraphql();

        await post(gql, '{ betaRequestHeaders }', { cookie: CREDENTIALS.cookie });

        expect(createClients).toHaveBeenCalledWith(expect.any(RouterContextProvider), expect.any(AbortSignal));
    });

    test('keeps the token a bearer request carries out of the resolvers and the response', async () => {
        const { gql } = createTestGraphql();

        const response = await post(gql, '{ betaRequestHeaders }', CREDENTIALS, {}, bearerRouterContext());

        expect(JSON.stringify(await response.json())).not.toContain('secret');
    });

    test('takes the credential source from the router context, not from the request headers', async () => {
        const authentication = vi.fn();
        const { gql } = createTestGraphql({
            extensions: [
                {
                    name: 'authentication',
                    typeDefs: 'extend type Query { betaAuthentication: String }',
                    resolvers: {
                        Query: {
                            betaAuthentication: (
                                _source: unknown,
                                _args: unknown,
                                context: { authentication: unknown }
                            ) => authentication(context.authentication),
                        },
                    },
                },
            ],
        });

        await post(gql, '{ betaAuthentication }', CREDENTIALS);
        await post(gql, '{ betaAuthentication }', {}, {}, bearerRouterContext('from-guard', { sfdc_usid: 'usid-1' }));

        expect(authentication).toHaveBeenNthCalledWith(1, { type: 'session' });
        expect(authentication).toHaveBeenNthCalledWith(2, {
            type: 'bearer',
            token: 'from-guard',
            contextHeaders: { sfdc_usid: 'usid-1' },
        });
    });
});

describe('bearer requests through the context factory', () => {
    test('create one session per request from its router context and the signal of the operation', async () => {
        const createSession = vi.fn(() => fakeSession());
        const { gql } = createTestGraphql({ createSession });

        await post(gql, '{ betaRequestHeaders }', {}, {}, bearerRouterContext());
        await post(gql, '{ betaRequestHeaders }', { cookie: CREDENTIALS.cookie });

        expect(createSession).toHaveBeenCalledTimes(2);
        expect(createSession).toHaveBeenNthCalledWith(1, expect.any(RouterContextProvider), expect.any(AbortSignal));
        expect(createSession).toHaveBeenNthCalledWith(2, expect.any(RouterContextProvider), expect.any(AbortSignal));
    });

    test('give the session and the clients the signal of the same operation, so their calls share statistics', async () => {
        const createSession = vi.fn(() => fakeSession());
        const { gql, createClients } = createTestGraphql({ createSession });

        await post(gql, '{ betaRequestHeaders }', {}, {}, bearerRouterContext());

        const sessionSignal = (createSession.mock.calls[0] as unknown[])[1];
        expect(createClients.mock.calls[0][1]).toBe(sessionSignal);
    });
});

describe('logger', () => {
    test('gives resolvers the request logger from the router context, with the GraphQL prefix', () => {
        const { gql } = createTestGraphql();
        const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
        const routerContext = createRouterContext();
        routerContext.set(loggerContext, logger);

        gql.createContext(routerContext, new Request(ENDPOINT), 'http').logger.warn('slow', { durationMs: 2000 });

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] slow', { durationMs: 2000 });
    });
});
