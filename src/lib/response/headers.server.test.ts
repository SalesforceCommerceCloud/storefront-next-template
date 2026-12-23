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
import { describe, expect, test } from 'vitest';
import { nextWithoutSetCookie, noStore } from './headers.server';

describe('noStore', () => {
    test.each([
        ['a success', () => new Response('{}', { status: 200 }), 200],
        ['an error', () => new Response('{"errors":[]}', { status: 500 }), 500],
        ['a cacheable response', () => new Response('{}', { headers: { 'Cache-Control': 'public, max-age=60' } }), 200],
    ])('answers %s with Cache-Control: no-store', (_name, makeResponse, status) => {
        const response = noStore(makeResponse());

        expect(response.status).toBe(status);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('keeps a stricter Cache-Control already set, as the same response', () => {
        const original = new Response('{}', { headers: { 'Cache-Control': 'no-store, private' } });

        const response = noStore(original);

        expect(response).toBe(original);
        expect(response.headers.get('Cache-Control')).toBe('no-store, private');
    });

    test('streams an event-stream body and keeps its content type and status text', async () => {
        const response = noStore(
            new Response('event: next\ndata: {}\n\n', {
                statusText: 'Fine',
                headers: { 'Content-Type': 'text/event-stream' },
            })
        );

        expect(response.headers.get('Content-Type')).toBe('text/event-stream');
        expect(response.statusText).toBe('Fine');
        expect(await response.text()).toBe('event: next\ndata: {}\n\n');
    });
});

describe('nextWithoutSetCookie', () => {
    test('removes Set-Cookie from the response', async () => {
        const response = await nextWithoutSetCookie(() =>
            Promise.resolve(new Response('body', { headers: { 'Set-Cookie': 'a=b', 'X-Keep': '1' } }))
        );

        expect(response.headers.has('Set-Cookie')).toBe(false);
        expect(response.headers.get('X-Keep')).toBe('1');
        expect(await response.text()).toBe('body');
    });

    test('rebuilds a response whose headers are immutable', async () => {
        const immutable = Response.redirect('https://x.test/next', 302);
        Object.defineProperty(immutable.headers, 'delete', {
            value: () => {
                throw new TypeError('immutable');
            },
        });
        Object.defineProperty(immutable.headers, 'has', { value: () => true });

        const response = await nextWithoutSetCookie(() => Promise.resolve(immutable));

        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('https://x.test/next');
    });

    test('removes Set-Cookie from a thrown response and rethrows it', async () => {
        const thrown = new Response(null, { status: 302, headers: { 'Set-Cookie': 'a=b', Location: '/x' } });

        // React Router middleware rejects with a Response to redirect.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        const error = await nextWithoutSetCookie(() => Promise.reject(thrown)).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(Response);
        expect((error as Response).headers.has('Set-Cookie')).toBe(false);
    });

    test('rethrows other errors untouched', async () => {
        const boom = new Error('boom');

        await expect(nextWithoutSetCookie(() => Promise.reject(boom))).rejects.toBe(boom);
    });
});
