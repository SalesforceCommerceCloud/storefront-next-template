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
import { action, loader } from './api.graphiql';

const fetchMock = vi.hoisted(() => vi.fn());
const allowed = vi.hoisted(() => vi.fn());

vi.mock('@/extensions/graphql-transport-http/lib/graphiql.server', () => ({
    getGraphiqlServer: () => ({ fetch: fetchMock }),
}));
vi.mock('@/extensions/graphql-transport-http/lib/graphql-guard.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/graphql-guard.server')>()),
    isGraphiqlAllowed: allowed,
}));

describe('api.graphiql route', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockResolvedValue(new Response('{}'));
        allowed.mockReset();
    });

    describe('while GraphiQL is allowed', () => {
        beforeEach(() => allowed.mockReturnValue(true));

        test.each([
            ['loader', loader, 'GET', 'http://localhost/api/graphiql?query=%7B__typename%7D'],
            ['action', action, 'POST', 'http://localhost/api/graphiql'],
        ])('the %s hands the request and router context to the explorer', async (_name, handler, method, url) => {
            const request = new Request(url, { method });
            const context = new RouterContextProvider();

            const response = await handler({ request, context } as never);

            expect(fetchMock).toHaveBeenCalledWith(request, { routerContext: context });
            expect(await response.text()).toBe('{}');
            expect(response.headers.get('Cache-Control')).toBe('no-store');
        });

        test.each([
            ['no Accept header', 'http://localhost/api/graphiql', {}],
            ['Accept: */*', 'http://localhost/api/graphiql', { accept: '*/*' }],
            ['a base path and a site/locale prefix', 'http://localhost/base/us/en/api/graphiql', {}],
            ['a trailing slash', 'http://localhost/api/graphiql/', {}],
        ])('the loader serves the GraphiQL page for a GET with %s', async (_name, url, headers) => {
            const response = await loader({
                request: new Request(url, { headers }),
                context: new RouterContextProvider(),
            } as never);

            expect(response.status).toBe(200);
            expect(response.headers.get('Content-Type')).toMatch(/^text\/html/);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(await response.text()).toContain('renderYogaGraphiQL');
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('while GraphiQL is not allowed', () => {
        beforeEach(() => allowed.mockReturnValue(false));

        test.each([
            ['loader', loader, 'GET'],
            ['action', action, 'POST'],
        ])('the %s answers 404 with no-store and does not reach the explorer', async (_name, handler, method) => {
            const context = new RouterContextProvider();

            const response = await handler({
                request: new Request('http://localhost/api/graphiql', { method }),
                context,
            } as never);

            expect(response.status).toBe(404);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(await response.json()).toEqual({ error: 'not_found' });
            expect(allowed).toHaveBeenCalledWith(context);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });
});
