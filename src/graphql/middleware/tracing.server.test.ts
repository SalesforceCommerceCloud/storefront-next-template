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
/** Operation tracing: one span per operation, ended once the operation is done, with the outcome as attributes. */
import { GraphQLError } from 'graphql';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { recordPhase, timeContext } from '@/graphql/plugins/phase-timing.server';
import { createOperationTracing } from './tracing.server';

const TRACER_KEY = Symbol.for('sfnext.otel.tracer');
const slot = globalThis as Record<symbol, unknown>;

function publishTracer() {
    const span = { setAttributes: vi.fn(), setStatus: vi.fn(), end: vi.fn() };
    const tracer = { startActiveSpan: vi.fn((_name: string, callback: (span: unknown) => unknown) => callback(span)) };
    slot[TRACER_KEY] = tracer;
    return { span, tracer };
}

afterEach(() => {
    delete slot[TRACER_KEY];
});

function eventOf(operation: Record<string, unknown> = {}, upstreamCalls = 2) {
    return {
        operation: {
            type: 'query',
            name: 'ProductPage',
            startedAt: performance.now(),
            errors: [],
            done: Promise.resolve(),
            ...operation,
        },
        context: { transport: 'http', signal: new AbortController().signal, upstream: { calls: () => upstreamCalls } },
    } as never;
}

const coded = (code: string) => new GraphQLError('coded', { extensions: { code } });

async function run(event: ReturnType<typeof eventOf>, options?: Parameters<typeof createOperationTracing>[0]) {
    const next = vi.fn(() => Promise.resolve({ data: null }));
    const result = await createOperationTracing(options)(event, next);
    await Promise.resolve();
    return { next, result };
}

describe('createOperationTracing', () => {
    test('runs the operation untraced while tracing is off', async () => {
        const { next, result } = await run(eventOf());

        expect(next).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ data: null });
    });

    test('starts a span with a fixed name, runs the operation inside it and returns its result', async () => {
        const { tracer } = publishTracer();

        const { next, result } = await run(eventOf());

        expect(tracer.startActiveSpan).toHaveBeenCalledWith('sfnext.graphql.operation', expect.any(Function));
        expect(next).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ data: null });
    });

    test('ends the span with the outcome of the operation once it is done', async () => {
        const { span } = publishTracer();
        let finish!: () => void;
        const done = new Promise<void>((resolve) => (finish = resolve));

        await run(eventOf({ done }));
        expect(span.end).not.toHaveBeenCalled();
        finish();
        await vi.waitFor(() => expect(span.end).toHaveBeenCalledTimes(1));

        expect(span.setAttributes).toHaveBeenCalledWith({
            'graphql.operation.type': 'query',
            'graphql.operation.name': 'ProductPage',
            'sfnext.graphql.transport': 'http',
            'sfnext.graphql.outcome': 'ok',
            'sfnext.graphql.errors': 0,
            'sfnext.graphql.upstream_calls': 2,
            'sfnext.graphql.duration.execute_ms': expect.any(Number),
            'sfnext.graphql.duration.total_ms': expect.any(Number),
        });
        expect(span.setStatus).not.toHaveBeenCalled();
    });

    test('ends the span and leaves no unhandled rejection when the summary throws', async () => {
        const { span } = publishTracer();
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        const event = eventOf();
        (event as { context: { upstream: { calls: () => number } } }).context.upstream.calls = () => {
            throw new Error('summary failed');
        };

        try {
            await run(event);
            await vi.waitFor(() => expect(span.end).toHaveBeenCalledTimes(1));
            await new Promise((resolve) => setImmediate(resolve));
            expect(unhandled).not.toHaveBeenCalled();
        } finally {
            process.off('unhandledRejection', unhandled);
        }
    });

    test('leaves the name off for an anonymous operation', async () => {
        const { span } = publishTracer();

        await run(eventOf({ name: undefined }));

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setAttributes.mock.calls[0]?.[0]).not.toHaveProperty('graphql.operation.name');
    });

    test('cuts the name at maxNameLength, as the log does', async () => {
        const { span } = publishTracer();

        await run(eventOf({ name: 'abcdefghij' }), { maxNameLength: 4 });

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({ 'graphql.operation.name': 'abcd...' });
    });

    test('lists the error codes, and does not fail the span for an error the client caused', async () => {
        const { span } = publishTracer();

        await run(eventOf({ errors: [coded('NOT_FOUND')] }));

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({
            'sfnext.graphql.outcome': 'error',
            'sfnext.graphql.errors': 1,
            'sfnext.graphql.error_codes': ['NOT_FOUND'],
        });
        expect(span.setStatus).not.toHaveBeenCalled();
    });

    test('fails the span with a generic message for a fault', async () => {
        const { span } = publishTracer();

        await run(eventOf({ errors: [coded('DEADLINE_EXCEEDED')] }));

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setStatus).toHaveBeenCalledWith({ code: 2, message: 'Operation failed.' });
        expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({ 'sfnext.graphql.outcome': 'fault' });
    });

    test('adds the milliseconds of the phases before the operation as attributes', async () => {
        const { span } = publishTracer();
        const event = eventOf() as { context: { signal: AbortSignal } };
        const request = new Request('http://localhost/');
        recordPhase(request, 'parse', 0.0449);
        recordPhase(request, 'validate', 2.646);
        timeContext(request, () => event.context);

        await run(event as never);

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({
            'sfnext.graphql.duration.parse_ms': 0.04,
            'sfnext.graphql.duration.validate_ms': 2.65,
            'sfnext.graphql.duration.context_ms': expect.any(Number),
        });
    });

    test('reports only execute and total when the operation has no phases', async () => {
        const { span } = publishTracer();

        await run(eventOf());

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(
            Object.keys(span.setAttributes.mock.calls[0]?.[0] as object).filter((key) => key.includes('.duration.'))
        ).toEqual(['sfnext.graphql.duration.execute_ms', 'sfnext.graphql.duration.total_ms']);
    });

    test('fails the span for a code that faultCodes names', async () => {
        const { span } = publishTracer();

        await run(eventOf({ errors: [coded('BUDGET_EXCEEDED')] }), { faultCodes: ['BUDGET_EXCEEDED'] });

        await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
        expect(span.setStatus).toHaveBeenCalledTimes(1);
    });

    describe('when the chain below fails', () => {
        const failing = async (error: unknown, thrownSynchronously = false) => {
            const { span } = publishTracer();
            let finish!: () => void;
            const done = new Promise<void>((resolve) => (finish = resolve));
            const next = vi.fn(() => {
                if (thrownSynchronously) throw error;
                return Promise.reject(error);
            });
            // The engine settles `done` after the failure has passed through every middleware.
            const outcome = Promise.resolve()
                .then(() => createOperationTracing()(eventOf({ done }), next as never))
                .finally(finish);
            await expect(outcome).rejects.toBe(error);
            await vi.waitFor(() => expect(span.end).toHaveBeenCalledTimes(1));
            return span;
        };

        test('fails the span for an exception the engine rethrows without recording', async () => {
            const span = await failing(new RangeError('createUpstreamCallLimit: max must be a non-negative integer'));

            expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({
                'sfnext.graphql.outcome': 'fault',
                'sfnext.graphql.errors': 1,
                'sfnext.graphql.error_codes': ['UNEXPECTED'],
            });
            expect(span.setStatus).toHaveBeenCalledWith({ code: 2, message: 'Operation failed.' });
        });

        test('fails the span for an exception thrown synchronously, and never reports its message', async () => {
            const span = await failing(new TypeError('secret detail'), true);

            expect(span.setStatus).toHaveBeenCalledWith({ code: 2, message: 'Operation failed.' });
            expect(JSON.stringify([span.setAttributes.mock.calls, span.setStatus.mock.calls])).not.toContain('secret');
        });

        test('counts a thrown GraphQLError once, because the engine records it', async () => {
            const error = coded('BAD_USER_INPUT');
            const { span } = publishTracer();
            const event = eventOf({ errors: [error] });

            await expect(createOperationTracing()(event, () => Promise.reject(error))).rejects.toBe(error);

            await vi.waitFor(() => expect(span.end).toHaveBeenCalled());
            expect(span.setAttributes.mock.calls[0]?.[0]).toMatchObject({
                'sfnext.graphql.outcome': 'error',
                'sfnext.graphql.errors': 1,
            });
        });
    });
});
