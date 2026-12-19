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
/** The statistics of a request's SCAPI clients: how many calls reached the network, and the checks that may refuse one. */
import { describe, expect, test, vi } from 'vitest';
import { createApiClientStats, getApiClientStats } from './api-clients.stats.server';

const okResponse = () => new Response('ok');

function counting() {
    const base = vi.fn<typeof fetch>(() => Promise.resolve(okResponse()));
    const { stats, count } = createApiClientStats();
    return { base, stats, fetch: count(base) };
}

describe('calls', () => {
    test('start at zero and count each call that reaches the base fetch', async () => {
        const { stats, fetch, base } = counting();

        expect(stats.calls()).toBe(0);
        await fetch('https://scapi.test/a');
        await fetch('https://scapi.test/b', { method: 'POST' });

        expect(stats.calls()).toBe(2);
        expect(base).toHaveBeenCalledTimes(2);
        expect(base).toHaveBeenLastCalledWith('https://scapi.test/b', { method: 'POST' });
    });

    test('count a call that the base fetch rejects', async () => {
        const base = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
        const { stats, count } = createApiClientStats();

        await expect(count(base)('https://scapi.test/a')).rejects.toThrow('offline');

        expect(stats.calls()).toBe(1);
    });

    test('are separate for each statistics instance', async () => {
        const first = counting();
        const second = counting();

        await first.fetch('https://scapi.test/a');

        expect([first.stats.calls(), second.stats.calls()]).toEqual([1, 0]);
    });

    test('are shared by every fetch layer of one instance', async () => {
        const { stats, count } = createApiClientStats();
        const first = count(vi.fn<typeof fetch>(() => Promise.resolve(okResponse())));
        const second = count(vi.fn<typeof fetch>(() => Promise.resolve(okResponse())));

        await first('https://scapi.test/a');
        await second('https://scapi.test/b');

        expect(stats.calls()).toBe(2);
    });
});

describe('guard', () => {
    test('runs before each call with the number of calls made so far', async () => {
        const { stats, fetch } = counting();
        const check = vi.fn();
        stats.guard(check);

        await fetch('https://scapi.test/a');
        await fetch('https://scapi.test/b');

        expect(check.mock.calls).toEqual([[0], [1]]);
    });

    test('refuses the call by throwing: it rejects with that error, never reaches the base fetch and is not counted', async () => {
        const { stats, fetch, base } = counting();
        const error = new Error('refused');
        stats.guard((calls) => {
            if (calls >= 1) throw error;
        });

        await fetch('https://scapi.test/a');
        await expect(fetch('https://scapi.test/b')).rejects.toBe(error);

        expect(base).toHaveBeenCalledTimes(1);
        expect(stats.calls()).toBe(1);
    });

    test('refuses with a rejected promise, not a synchronous throw', async () => {
        const { stats, fetch } = counting();
        stats.guard(() => {
            throw new Error('refused');
        });

        const result = fetch('https://scapi.test/a');

        await expect(result).rejects.toThrow('refused');
    });

    test('runs every guard until one refuses', async () => {
        const { stats, fetch } = counting();
        const first = vi.fn();
        const second = vi.fn(() => {
            throw new Error('second');
        });
        const third = vi.fn();
        [first, second, third].forEach((check) => stats.guard(check));

        await expect(fetch('https://scapi.test/a')).rejects.toThrow('second');

        expect([first, second, third].map((check) => check.mock.calls.length)).toEqual([1, 1, 0]);
    });
});

describe('getApiClientStats', () => {
    test('returns the same statistics and fetch layer for the same scope', async () => {
        const scope = {};
        const first = getApiClientStats(scope);
        const second = getApiClientStats(scope);

        await first.count(vi.fn<typeof fetch>(() => Promise.resolve(okResponse())))('https://scapi.test/a');

        expect(second.stats).toBe(first.stats);
        expect(second.stats.calls()).toBe(1);
    });

    test('keeps the statistics of different scopes apart', async () => {
        const first = getApiClientStats({});
        const second = getApiClientStats({});

        await first.count(vi.fn<typeof fetch>(() => Promise.resolve(okResponse())))('https://scapi.test/a');

        expect([first.stats.calls(), second.stats.calls()]).toEqual([1, 0]);
    });
});

describe('request', () => {
    const chained = () => {
        const request = createApiClientStats();
        const operation = createApiClientStats(request);
        const ok = () => Promise.resolve(okResponse());
        return { request, operation, sendRequest: request.count(ok), sendOperation: operation.count(ok) };
    };

    test('is the statistics itself for the request own clients', () => {
        const { stats } = createApiClientStats();

        expect(stats.request).toBe(stats);
    });

    test('is the request statistics for the clients of an operation', () => {
        const { request, operation } = chained();

        expect(operation.stats.request).toBe(request.stats);
    });

    test('counts the calls of the operation as well as those of the request own clients', async () => {
        const { request, operation, sendRequest, sendOperation } = chained();

        await sendRequest('https://scapi.test/a');
        await sendOperation('https://scapi.test/b');

        expect([request.stats.calls(), operation.stats.calls()]).toEqual([2, 1]);
    });

    test('does not count a call that a guard of the operation refuses', async () => {
        const { request, operation, sendOperation } = chained();
        operation.stats.guard(() => {
            throw new Error('refused');
        });

        await expect(sendOperation('https://scapi.test/a')).rejects.toThrow('refused');

        expect([request.stats.calls(), operation.stats.calls()]).toEqual([0, 0]);
    });

    test('keeps the guards of the operation off the request own clients', async () => {
        const { operation, sendRequest } = chained();
        operation.stats.guard(() => {
            throw new Error('refused');
        });

        await expect(sendRequest('https://scapi.test/a')).resolves.toBeInstanceOf(Response);
    });
});

describe('getApiClientStats with a request scope', () => {
    test('chains the statistics of the scope to those of the request scope', async () => {
        const context = {};
        const signal = {};
        const operation = getApiClientStats(signal, context);

        await operation.count(vi.fn<typeof fetch>(() => Promise.resolve(okResponse())))('https://scapi.test/a');

        expect(operation.stats.request).toBe(getApiClientStats(context).stats);
        expect(getApiClientStats(context).stats.calls()).toBe(1);
    });

    test('does not chain a scope to itself', () => {
        const context = {};

        const layer = getApiClientStats(context, context);

        expect(layer.stats.request).toBe(layer.stats);
    });
});
