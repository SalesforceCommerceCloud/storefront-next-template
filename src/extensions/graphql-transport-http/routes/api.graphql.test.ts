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
import { RouterContextProvider } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { action, loader } from './api.graphql';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/graphql/graphql.server', () => ({ getGraphqlServer: () => ({ fetch: fetchMock }) }));

describe('api.graphql route', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockResolvedValue(new Response('{}'));
    });

    test.each([
        ['loader', loader, 'GET'],
        ['action', action, 'POST'],
    ])('the %s hands the request and router context to the GraphQL', async (_name, handler, method) => {
        const request = new Request('http://localhost/api/graphql', { method });
        const context = new RouterContextProvider();

        const response = await handler({ request, context } as never);

        expect(fetchMock).toHaveBeenCalledWith(request, { routerContext: context });
        expect(await response.text()).toBe('{}');
    });

    test.each([
        ['a success', () => new Response('{}', { status: 200 }), 200],
        ['an error', () => new Response('{"errors":[]}', { status: 500 }), 500],
        ['no cache header', () => new Response('{}', { headers: { 'Cache-Control': 'public, max-age=60' } }), 200],
    ])('answers %s with Cache-Control: no-store', async (_name, makeResponse, status) => {
        fetchMock.mockResolvedValue(makeResponse());

        const response = await loader({
            request: new Request('http://localhost/api/graphql'),
            context: new RouterContextProvider(),
        } as never);

        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('keeps a stricter Cache-Control already set', async () => {
        fetchMock.mockResolvedValue(new Response('{}', { headers: { 'Cache-Control': 'no-store, private' } }));

        const response = await loader({
            request: new Request('http://localhost/api/graphql'),
            context: new RouterContextProvider(),
        } as never);

        expect(response.headers.get('Cache-Control')).toBe('no-store, private');
    });

    test('streams an event-stream body with no-store and keeps its content type', async () => {
        fetchMock.mockResolvedValue(
            new Response('event: next\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
        );

        const response = await action({
            request: new Request('http://localhost/api/graphql', { method: 'POST' }),
            context: new RouterContextProvider(),
        } as never);

        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(response.headers.get('Content-Type')).toBe('text/event-stream');
        expect(await response.text()).toBe('event: next\ndata: {}\n\n');
    });
});
