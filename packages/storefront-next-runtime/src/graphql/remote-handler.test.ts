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
// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { createRemoteHandler, REMOTE_CONTENT_TYPE } from './remote-handler';

const frames = async (response: Response) =>
    (await response.text())
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));

const request = () => new Request('http://bff/api/graphql-remote', { method: 'POST' });

describe('createRemoteHandler', () => {
    test('answers a single result as one result frame with the NDJSON content type', async () => {
        const handler = createRemoteHandler();
        const response = handler.respond(request(), { data: { a: 1 } });

        expect(response.headers.get('content-type')).toBe(REMOTE_CONTENT_TYPE);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await frames(response)).toEqual([{ t: 'result', r: { data: { a: 1 } } }]);
    });

    test('writes the effects emitted before a result ahead of it, in emission order', async () => {
        const handler = createRemoteHandler<{ one: { k: string }; two: number; done: void }>();
        const req = request();
        const emit = handler.emitterFor(req);
        emit('one', { k: 'a' });
        emit('two', 2);
        emit('done');

        expect(await frames(handler.respond(req, { data: null }))).toEqual([
            { t: 'effect', n: 'one', p: { k: 'a' } },
            { t: 'effect', n: 'two', p: 2 },
            { t: 'effect', n: 'done' },
            { t: 'result', r: { data: null } },
        ]);
    });

    test('keeps effects of one request away from the response of another', async () => {
        const handler = createRemoteHandler<{ mine: void }>();
        const first = request();
        const second = request();
        handler.emitterFor(first)('mine');
        handler.emitterFor(second);

        expect(await frames(handler.respond(second, { data: null }))).toEqual([{ t: 'result', r: { data: null } }]);
    });

    test('frames incremental parts as result then next, placing each part effects before that part', async () => {
        const handler = createRemoteHandler<{ late: void }>();
        const req = request();
        const emit = handler.emitterFor(req);
        async function* incremental() {
            await Promise.resolve();
            yield { data: { a: 1 }, hasNext: true };
            emit('late');
            yield { incremental: [{ data: { b: 2 }, path: [] }], hasNext: false };
        }

        expect(await frames(handler.respond(req, incremental()))).toEqual([
            { t: 'result', r: { data: { a: 1 }, hasNext: true } },
            { t: 'effect', n: 'late' },
            { t: 'next', r: { incremental: [{ data: { b: 2 }, path: [] }], hasNext: false } },
        ]);
    });

    test('ends the stream after a part without hasNext and closes the source', async () => {
        const handler = createRemoteHandler();
        const close = vi.fn();
        const source = {
            [Symbol.asyncIterator]: () => ({
                next: () => Promise.resolve({ done: false as const, value: { data: 1, hasNext: false } }),
                return: () => Promise.resolve((close(), { done: true as const, value: undefined })),
            }),
        };

        expect(await frames(handler.respond(request(), source as never))).toHaveLength(1);
        expect(close).toHaveBeenCalledOnce();
    });

    test('writes the effects that closing the source makes before the last part', async () => {
        const handler = createRemoteHandler<{ cleanup: undefined }>();
        const req = request();
        const emit = handler.emitterFor(req);
        const source = {
            [Symbol.asyncIterator]: () => ({
                next: () => Promise.resolve({ done: false as const, value: { data: 1, hasNext: false } }),
                return: () => Promise.resolve((emit('cleanup'), { done: true as const, value: undefined })),
            }),
        };

        expect(await frames(handler.respond(req, source as never))).toEqual([
            { t: 'effect', n: 'cleanup' },
            { t: 'result', r: { data: 1, hasNext: false } },
        ]);
    });

    test('ends with a masked fail frame when the stream breaks, after the effects it made', async () => {
        const handler = createRemoteHandler<{ 'before-break': void }>();
        const req = request();
        const emit = handler.emitterFor(req);
        async function* broken() {
            await Promise.resolve();
            yield { data: { a: 1 }, hasNext: true };
            emit('before-break');
            throw new Error('secret detail');
        }

        const out = await frames(handler.respond(req, broken()));

        expect(out).toEqual([
            { t: 'result', r: { data: { a: 1 }, hasNext: true } },
            { t: 'effect', n: 'before-break' },
            { t: 'fail', m: 'Unexpected error.' },
        ]);
    });

    test('reports the error behind a fail frame to onError and closes the source', async () => {
        const onError = vi.fn();
        const handler = createRemoteHandler({ onError });
        const close = vi.fn();
        const failure = new Error('secret detail');
        const source = {
            [Symbol.asyncIterator]: () => ({
                next: () => Promise.reject(failure),
                return: () => Promise.resolve((close(), { done: true as const, value: undefined })),
            }),
        };

        const out = await frames(handler.respond(request(), source as never));

        expect(out).toEqual([{ t: 'fail', m: 'Unexpected error.' }]);
        expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(close).toHaveBeenCalledTimes(1);
    });

    test('still answers with a fail frame when onError throws', async () => {
        const handler = createRemoteHandler({
            onError: () => {
                throw new Error('logger down');
            },
        });
        const source = {
            [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('x')) }),
        };

        expect(await frames(handler.respond(request(), source as never))).toEqual([
            { t: 'fail', m: 'Unexpected error.' },
        ]);
    });

    test('closes the source when the consumer cancels the response', async () => {
        const handler = createRemoteHandler();
        const close = vi.fn();
        const source = {
            [Symbol.asyncIterator]: () => ({
                next: () => Promise.resolve({ done: false as const, value: { data: 1, hasNext: true } }),
                return: () => Promise.resolve((close(), { done: true as const, value: undefined })),
            }),
        };
        const reader = handler.respond(request(), source as never).body?.getReader();
        if (!reader) throw new Error('no body');
        await reader.read();
        await reader.cancel();

        expect(close).toHaveBeenCalled();
    });

    test('closes the response when the source ends without a part that says it is the last', async () => {
        const handler = createRemoteHandler();
        async function* ends() {
            await Promise.resolve();
            yield { data: { a: 1 }, hasNext: true };
        }

        expect(await frames(handler.respond(request(), ends() as never))).toEqual([
            { t: 'result', r: { data: { a: 1 }, hasNext: true } },
        ]);
    });

    test('still answers with a fail frame when closing the broken source fails too', async () => {
        const onError = vi.fn();
        const handler = createRemoteHandler({ onError });
        const source = {
            [Symbol.asyncIterator]: () => ({
                next: () => Promise.reject(new Error('secret detail')),
                return: () => Promise.reject(new Error('cannot close')),
            }),
        };

        expect(await frames(handler.respond(request(), source as never))).toEqual([
            { t: 'fail', m: 'Unexpected error.' },
        ]);
        expect(onError.mock.calls.flat()).toEqual([new Error('secret detail'), new Error('cannot close')]);
    });
});
