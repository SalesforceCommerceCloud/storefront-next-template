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
import { GraphQLError } from 'graphql';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    createOperationDeadline,
    createUpstreamCallLimit,
    deadlineExceededError,
    isDeadlineExceeded,
} from './limits.server';

type Event = Parameters<ReturnType<typeof createUpstreamCallLimit>>[0];

describe('createUpstreamCallLimit', () => {
    const eventWith = (limit: (max: number, scope?: string) => unknown, context: Record<string, unknown> = {}) => {
        const event = { context: { ...context, upstream: { calls: () => 0, limit } } };
        return { event: event as unknown as Event };
    };

    test('sets the limit on the request before the operation runs', async () => {
        const order: string[] = [];
        const { event } = eventWith((max, scope) => order.push(`limit ${max} ${scope}`));

        const result = await createUpstreamCallLimit(25)(event, () => {
            order.push('next');
            return Promise.resolve({ data: null });
        });

        expect(order).toEqual(['limit 25 request', 'next']);
        expect(result).toEqual({ data: null });
    });

    test.each(['request', 'operation'] as const)('passes the scope %s on to the limit', async (scope) => {
        const limit = vi.fn();
        const { event } = eventWith(limit);

        await createUpstreamCallLimit(7, { scope })(event, () => Promise.resolve({ data: null }));

        expect(limit).toHaveBeenCalledWith(7, scope);
    });

    test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects a max of %s', (max) => {
        expect(() => createUpstreamCallLimit(max)).toThrow(RangeError);
    });

    test('accepts a max of 0', () => {
        expect(() => createUpstreamCallLimit(0)).not.toThrow();
    });

    test('asks a function for the max of each operation, with its event', async () => {
        const limit = vi.fn();
        const { event } = eventWith(limit, { transport: 'in-process' });
        const max = vi.fn((e: Event) => (e.context.transport === 'http' ? 10 : 40));

        await createUpstreamCallLimit(max)(event, () => Promise.resolve({ data: null }));

        expect(max).toHaveBeenCalledWith(event);
        expect(limit).toHaveBeenCalledWith(40, 'request');
    });

    test.each([-1, 1.5, Number.NaN])('rejects a function result of %s when the operation runs', (value) => {
        const limit = vi.fn();
        const next = vi.fn(() => Promise.resolve({ data: null }));
        const { event } = eventWith(limit);

        expect(() => createUpstreamCallLimit(() => value)(event, next)).toThrow(RangeError);
        expect(limit).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    test('asks a function again for every operation', async () => {
        const limit = vi.fn();
        const max = vi.fn((e: Event) => (e.context.transport === 'http' ? 10 : 40));
        const middleware = createUpstreamCallLimit(max);
        const eventFor = (transport: string) => eventWith(limit, { transport }).event;

        await middleware(eventFor('http'), () => Promise.resolve({ data: null }));
        await middleware(eventFor('in-process'), () => Promise.resolve({ data: null }));

        expect(limit.mock.calls).toEqual([
            [10, 'request'],
            [40, 'request'],
        ]);
    });
});

describe('createOperationDeadline', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function setup(ms: number) {
        let finish!: () => void;
        const operation = {
            done: new Promise<void>((resolve) => {
                finish = resolve;
            }),
            abort: vi.fn(),
        };
        const next = vi.fn(() => Promise.resolve({ data: null }));
        const run = () => createOperationDeadline(ms)({ operation } as unknown as Event, next);
        return { operation, next, run, finish };
    }

    test('runs the operation and aborts it with the deadline error once the time is up', async () => {
        const { operation, next, run } = setup(1000);

        await expect(run()).resolves.toEqual({ data: null });
        expect(next).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(999);
        expect(operation.abort).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(operation.abort).toHaveBeenCalledTimes(1);
        expect(isDeadlineExceeded(operation.abort.mock.calls[0]?.[0])).toBe(true);
    });

    test('does not abort an operation that is done in time', async () => {
        const { operation, run, finish } = setup(1000);
        await run();

        finish();
        await vi.advanceTimersByTimeAsync(5000);

        expect(operation.abort).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects a deadline of %s', (ms) => {
        expect(() => createOperationDeadline(ms)).toThrow(RangeError);
    });

    test('asks a function for the deadline of each operation, with its event', async () => {
        const { operation, next } = setup(1000);
        const event = { operation, context: { transport: 'in-process' } } as unknown as Event;
        const ms = vi.fn(() => 5000);

        await createOperationDeadline(ms)(event, next);
        vi.advanceTimersByTime(4999);
        expect(operation.abort).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(ms).toHaveBeenCalledWith(event);
        expect(operation.abort).toHaveBeenCalledTimes(1);
    });

    test.each([0, -1, 1.5, Number.NaN])('rejects a function result of %s when the operation runs', (value) => {
        const { operation, next } = setup(1000);

        expect(() => createOperationDeadline(() => value)({ operation } as unknown as Event, next)).toThrow(RangeError);
        expect(vi.getTimerCount()).toBe(0);
        expect(next).not.toHaveBeenCalled();
    });
});

describe('deadlineExceededError', () => {
    test('is a GraphQL error with the code and the HTTP status of a passed deadline', () => {
        const error = deadlineExceededError();

        expect(error).toBeInstanceOf(GraphQLError);
        expect(error.message).toBe('The request deadline was exceeded.');
        expect(error.extensions).toEqual({ code: 'DEADLINE_EXCEEDED', http: { status: 504 } });
    });

    test('is the only error isDeadlineExceeded accepts', () => {
        expect(isDeadlineExceeded(deadlineExceededError())).toBe(true);
        expect(isDeadlineExceeded(new GraphQLError('x', { extensions: { code: 'OTHER' } }))).toBe(false);
        expect(isDeadlineExceeded(new Error('DEADLINE_EXCEEDED'))).toBe(false);
        expect(isDeadlineExceeded(undefined)).toBe(false);
    });
});
