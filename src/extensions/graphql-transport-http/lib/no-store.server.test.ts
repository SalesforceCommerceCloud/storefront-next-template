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
import { noStore } from './no-store.server';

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
