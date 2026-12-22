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
/** `summarizeOperation`: what an operation's log line and span report about it. */
import { buildSchema, execute, GraphQLError, parse } from 'graphql';
import { describe, expect, test } from 'vitest';
import { recordPhase, timeContext } from '@/graphql/plugins/phase-timing.server';
import { observeChain, summarizeOperation } from './operation-summary.server';

function eventOf(
    options: {
        errors?: GraphQLError[];
        name?: string | undefined;
        type?: string;
        startedAt?: number;
        upstreamCalls?: number;
        transport?: string;
        signal?: AbortSignal;
    } = {}
) {
    const {
        errors = [],
        type = 'query',
        startedAt = performance.now(),
        upstreamCalls = 3,
        transport = 'http',
        signal = new AbortController().signal,
    } = options;
    const name = 'name' in options ? options.name : 'ProductPage';
    return {
        operation: { type, name, startedAt, errors, done: Promise.resolve() },
        context: { transport, signal, upstream: { calls: () => upstreamCalls } },
    } as never;
}

const failure = (code?: string, cause?: Error) =>
    new GraphQLError('failed', { ...(cause && { cause }), extensions: code ? { code } : undefined });

describe('summarizeOperation', () => {
    test('reports type, name, errors, upstream calls and transport', () => {
        const summary = summarizeOperation(eventOf({ transport: 'in-process' }), { maxNameLength: 64 });

        expect(summary).toEqual({
            type: 'query',
            name: 'ProductPage',
            duration: { execute: expect.any(Number), total: expect.any(Number) },
            errors: 0,
            errorCodes: [],
            fault: false,
            upstreamCalls: 3,
            transport: 'in-process',
        });
    });

    test('measures the duration from the operation start', () => {
        const { duration } = summarizeOperation(eventOf({ startedAt: performance.now() - 250 }), {
            maxNameLength: 64,
        });

        expect(duration.execute).toBeGreaterThanOrEqual(250);
        expect(duration.total).toBe(duration.execute);
    });

    test('reports the phases with two decimals and adds them to the total', () => {
        const request = new Request('http://localhost/');
        recordPhase(request, 'parse', 0.0449);
        recordPhase(request, 'validate', 2.646);
        const event = eventOf({ startedAt: performance.now() });
        timeContext(request, () => (event as { context: { signal: AbortSignal } }).context);

        const { duration } = summarizeOperation(event, { maxNameLength: 64 });

        expect(duration).toMatchObject({ parse: 0.04, validate: 2.65, context: expect.any(Number) });
        const parts = (duration.parse ?? 0) + (duration.validate ?? 0) + (duration.context ?? 0) + duration.execute;
        expect(duration.total).toBeCloseTo(parts, 1);
    });

    test('has no name for an anonymous operation', () => {
        expect(summarizeOperation(eventOf({ name: undefined }), { maxNameLength: 64 }).name).toBeUndefined();
    });

    test('replaces characters outside letters, digits and underscore and cuts a long name', () => {
        expect(summarizeOperation(eventOf({ name: 'a\nb c' }), { maxNameLength: 64 }).name).toBe('a?b?c');
        expect(summarizeOperation(eventOf({ name: 'abcdefghij' }), { maxNameLength: 4 }).name).toBe('abcd...');
    });

    test('lists each error code once, in order of appearance', () => {
        const errors = [failure('BAD_USER_INPUT'), failure('NOT_FOUND'), failure('BAD_USER_INPUT')];

        const summary = summarizeOperation(eventOf({ errors }), { maxNameLength: 64 });

        expect(summary.errors).toBe(3);
        expect(summary.errorCodes).toEqual(['BAD_USER_INPUT', 'NOT_FOUND']);
        expect(summary.fault).toBe(false);
    });

    test('lists at most ten codes', () => {
        const errors = Array.from({ length: 15 }, (_, index) => failure(`CODE_${index}`));

        const summary = summarizeOperation(eventOf({ errors }), { maxNameLength: 64 });

        expect(summary.errors).toBe(15);
        expect(summary.errorCodes).toHaveLength(10);
    });

    test.each([
        'DEADLINE_EXCEEDED',
        'TOO_MANY_UPSTREAM_CALLS',
        'INTERNAL_SERVER_ERROR',
        'NOT_IMPLEMENTED',
        'RATE_LIMITED',
    ])('counts %s as a fault', (code) => {
        expect(summarizeOperation(eventOf({ errors: [failure(code)] }), { maxNameLength: 64 }).fault).toBe(true);
    });

    test.each([
        'BAD_USER_INPUT',
        'NOT_FOUND',
        'UNAUTHORIZED',
        'COUPON_NOT_VALID',
    ])('counts %s as the client’s', (code) => {
        expect(summarizeOperation(eventOf({ errors: [failure(code)] }), { maxNameLength: 64 }).fault).toBe(false);
    });

    test('counts a failure nobody mapped as the server’s and lists it as UNEXPECTED', () => {
        const summary = summarizeOperation(eventOf({ errors: [failure(undefined, new TypeError('bug'))] }), {
            maxNameLength: 64,
        });

        expect(summary.fault).toBe(true);
        expect(summary.errorCodes).toEqual(['UNEXPECTED']);
    });

    test('counts a GraphQLError a resolver threw as the client’s, whatever it wraps', () => {
        const thrown = failure(undefined, new GraphQLError('mapped', { extensions: { code: 'NOT_FOUND' } }));

        const summary = summarizeOperation(eventOf({ errors: [thrown] }), { maxNameLength: 64 });

        expect(summary.fault).toBe(false);
        expect(summary.errorCodes).toEqual(['NOT_FOUND']);
    });

    test('does not list a code for an error graphql-js raised without one', () => {
        const summary = summarizeOperation(eventOf({ errors: [failure()] }), { maxNameLength: 64 });

        expect(summary.errorCodes).toEqual([]);
        expect(summary.fault).toBe(false);
    });

    describe('an error graphql-js raised while executing a field', () => {
        const run = (source: string, rootValue: Record<string, unknown>) =>
            execute({
                schema: buildSchema('type Query { price: Int, label: String, flag: Int }'),
                document: parse(source),
                rootValue,
            });

        test.each([
            ['an Int field resolved to a fraction', '{ price }', { price: 1.5 }],
            ['a String field resolved to an object', '{ label }', { label: {} }],
        ])('counts a failure to coerce the output (%s) as the server’s', async (_, source, rootValue) => {
            const { errors = [] } = await run(source, rootValue);

            const summary = summarizeOperation(eventOf({ errors: [...errors] }), { maxNameLength: 64 });

            expect(errors).toHaveLength(1);
            expect(summary.fault).toBe(true);
            expect(summary.errorCodes).toEqual(['UNEXPECTED']);
        });

        test('counts a coded GraphQLError a resolver threw as the client’s', async () => {
            const { errors = [] } = await run('{ flag }', {
                flag: () => {
                    throw new GraphQLError('mapped', { extensions: { code: 'NOT_FOUND' } });
                },
            });

            const summary = summarizeOperation(eventOf({ errors: [...errors] }), { maxNameLength: 64 });

            expect(summary).toMatchObject({ fault: false, errorCodes: ['NOT_FOUND'] });
        });
    });

    test('counts the codes the caller names as the server’s too', () => {
        const summary = summarizeOperation(eventOf({ errors: [failure('BUDGET_EXCEEDED')] }), {
            maxNameLength: 64,
            faultCodes: ['BUDGET_EXCEEDED'],
        });

        expect(summary.fault).toBe(true);
    });
    describe('an operation that ended with the reason of its aborted signal', () => {
        const deadline = () => new GraphQLError('deadline', { extensions: { code: 'DEADLINE_EXCEEDED' } });
        const abortedWith = (reason: unknown) => {
            const controller = new AbortController();
            controller.abort(reason);
            return controller.signal;
        };

        test('counts the GraphQLError the engine has not recorded yet', () => {
            const summary = summarizeOperation(eventOf({ signal: abortedWith(deadline()) }), { maxNameLength: 64 });

            expect(summary).toMatchObject({ errors: 1, errorCodes: ['DEADLINE_EXCEEDED'], fault: true });
        });

        test('counts it once when the engine has recorded it', () => {
            const reason = deadline();

            const summary = summarizeOperation(eventOf({ errors: [reason], signal: abortedWith(reason) }), {
                maxNameLength: 64,
            });

            expect(summary).toMatchObject({ errors: 1, errorCodes: ['DEADLINE_EXCEEDED'] });
        });

        test('does not count the request’s own abort, which is not an error of the operation', () => {
            const summary = summarizeOperation(
                eventOf({ signal: abortedWith(new DOMException('aborted', 'AbortError')) }),
                { maxNameLength: 64 }
            );

            expect(summary).toMatchObject({ errors: 0, errorCodes: [], fault: false });
        });
    });
});

describe('observeChain', () => {
    const exception = new RangeError('boom');

    test('returns the result of the chain unchanged', async () => {
        await expect(observeChain(eventOf(), () => Promise.resolve('result'))).resolves.toBe('result');
    });

    test.each([
        ['rejects', () => Promise.reject(exception)],
        [
            'throws',
            (): Promise<never> => {
                throw exception;
            },
        ],
    ])('counts an exception the chain %s as one fault and passes it on unchanged', async (_how, next) => {
        const event = eventOf();

        await expect(Promise.resolve().then(() => observeChain(event, next))).rejects.toBe(exception);

        expect(summarizeOperation(event, { maxNameLength: 64 })).toMatchObject({
            errors: 1,
            errorCodes: ['UNEXPECTED'],
            fault: true,
        });
    });

    test('leaves a GraphQLError to the engine, which records it', async () => {
        const event = eventOf();
        const error = failure('NOT_FOUND');

        await expect(observeChain(event, () => Promise.reject(error))).rejects.toBe(error);

        expect(summarizeOperation(event, { maxNameLength: 64 })).toMatchObject({ errors: 0, fault: false });
    });

    test('does not count it twice when the operation was aborted, as the engine records the reason then', async () => {
        const controller = new AbortController();
        const reason = failure('DEADLINE_EXCEEDED');
        const event = eventOf({ signal: controller.signal, errors: [reason] });
        controller.abort(reason);

        await expect(observeChain(event, () => Promise.reject(exception))).rejects.toBe(exception);

        expect(summarizeOperation(event, { maxNameLength: 64 })).toMatchObject({ errors: 1 });
    });

    test('does not count it when the client closed the request', async () => {
        const controller = new AbortController();
        const event = eventOf({ signal: controller.signal });
        controller.abort(new DOMException('aborted', 'AbortError'));

        await expect(observeChain(event, () => Promise.reject(exception))).rejects.toBe(exception);

        expect(summarizeOperation(event, { maxNameLength: 64 })).toMatchObject({ errors: 0, fault: false });
    });
});
