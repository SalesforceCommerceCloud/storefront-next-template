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
/**
 * Operation state tests: handle fields, live values, abort bookkeeping, state per context and the lazy start.
 */
import { getEventListeners } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { beginOperation, operationOf } from './operation';

const contextWith = () => {
    const controller = new AbortController();
    return { signal: controller.signal, abort: vi.fn((reason?: unknown) => controller.abort(reason)) };
};

afterEach(() => vi.useRealTimers());

describe('beginOperation', () => {
    test('exposes name and type and starts with zero counters', () => {
        const { handle, fieldCount, aborted } = beginOperation(contextWith(), 'Cart', 'mutation');

        expect(handle).toMatchObject({ name: 'Cart', type: 'mutation', fieldCount: 0, errors: [] });
        expect([fieldCount, aborted]).toEqual([0, false]);
    });

    test('allows an anonymous operation', () => {
        expect(beginOperation(contextWith(), undefined, 'query').handle.name).toBeUndefined();
    });

    test('reads the counters live from the state', () => {
        const state = beginOperation(contextWith(), 'Q', 'query');

        state.fieldCount = 3;

        expect(state.handle.fieldCount).toBe(3);
    });

    test('records the baseline timestamp when the operation begins', () => {
        const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(100);
        const { handle } = beginOperation(contextWith(), 'Q', 'query');

        expect(handle.startedAt).toBe(100);
        clock.mockRestore();
    });

    test('done settles on finish, idempotently', async () => {
        const state = beginOperation(contextWith(), 'Q', 'query');

        state.finish();
        state.finish();

        await expect(state.handle.done).resolves.toBeUndefined();
    });

    test('releases its abort listener from the signal once the operation finished', () => {
        const context = contextWith();
        const state = beginOperation(context, 'Q', 'query');

        expect(getEventListeners(context.signal, 'abort')).toHaveLength(1);

        state.finish();

        expect(getEventListeners(context.signal, 'abort')).toHaveLength(0);
    });

    test('settles done and releases its listener when the signal aborts', async () => {
        const context = contextWith();
        const state = beginOperation(context, 'Q', 'query');

        context.signal.dispatchEvent(new Event('abort'));

        await expect(state.handle.done).resolves.toBeUndefined();
        expect(getEventListeners(context.signal, 'abort')).toHaveLength(0);
    });

    test('hands out the context signal', () => {
        const context = contextWith();

        expect(beginOperation(context, 'Q', 'query').handle.signal).toBe(context.signal);
    });

    test('abort marks the state and aborts the context with the reason', () => {
        const context = contextWith();
        const state = beginOperation(context, 'Q', 'query');
        const reason = new Error('stop');

        state.handle.abort(reason);

        expect(state.aborted).toBe(true);
        expect(context.abort).toHaveBeenCalledWith(reason);
        expect(context.signal.reason).toBe(reason);
    });

    test('keeps one state per context', () => {
        const first = contextWith();
        const second = contextWith();
        const a = beginOperation(first, 'A', 'query');
        const b = beginOperation(second, 'B', 'query');

        a.handle.abort();

        expect(a.handle).not.toBe(b.handle);
        expect(b.aborted).toBe(false);
    });
});

describe('operationOf', () => {
    const info = (name: string | undefined, operation: string) =>
        ({ operation: { name: name ? { value: name } : undefined, operation } }) as never;

    test('returns the state the engine began for the context', () => {
        const context = contextWith();
        const state = beginOperation(context, 'Q', 'query');

        expect(operationOf(context, info('Other', 'mutation'))).toBe(state);
    });

    test('begins a state from the resolve info when the schema runs without the engine', () => {
        const context = contextWith();

        const state = operationOf(context, info('Save', 'mutation'));

        expect(state.handle).toMatchObject({ name: 'Save', type: 'mutation' });
        expect(operationOf(context, info('Save', 'mutation'))).toBe(state);
    });

    test('begins an anonymous state', () => {
        expect(operationOf(contextWith(), info(undefined, 'query')).handle.name).toBeUndefined();
    });
});
