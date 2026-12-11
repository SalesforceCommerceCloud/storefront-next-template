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

const mocks = vi.hoisted(() => ({
    fetch: vi.fn(),
    engine: { engine: 'engine', createContext: 'createContext' },
    createGraphqlServer: vi.fn(),
}));
const fetchMock = mocks.fetch;

vi.mock('@/graphql/engine.server', () => ({ getGraphqlEngine: () => mocks.engine }));
vi.mock('@/graphql/graphql.server', () => ({ createGraphqlServer: mocks.createGraphqlServer }));

describe('api.graphql route', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        mocks.createGraphqlServer.mockClear();
        mocks.createGraphqlServer.mockReturnValue({ fetch: fetchMock });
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

    test('serves the storefront engine at the GraphQL route path, creating the server once', async () => {
        vi.resetModules();
        const fresh = await import('./api.graphql');
        const args = { request: new Request('http://localhost/api/graphql'), context: new RouterContextProvider() };

        await fresh.loader(args as never);
        await fresh.action(args as never);

        expect(mocks.createGraphqlServer).toHaveBeenCalledTimes(1);
        expect(mocks.createGraphqlServer).toHaveBeenCalledWith(mocks.engine, { endpoint: '/api/graphql' });
    });

    test('answers with Cache-Control: no-store', async () => {
        const response = await loader({
            request: new Request('http://localhost/api/graphql'),
            context: new RouterContextProvider(),
        } as never);

        expect(response.headers.get('Cache-Control')).toBe('no-store');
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
