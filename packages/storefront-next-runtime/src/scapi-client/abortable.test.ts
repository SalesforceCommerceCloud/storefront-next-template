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

import { describe, expect, it, vi } from 'vitest';
import { abortable } from './abortable';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('abortable', () => {
    it('settles exactly as the promise does when there is no signal', async () => {
        const resolving = deferred<string>();
        const resolved = abortable(resolving.promise, undefined);
        resolving.resolve('ok');
        await expect(resolved).resolves.toBe('ok');

        const rejecting = deferred<string>();
        const rejected = abortable(rejecting.promise, null);
        const failure = new Error('boom');
        rejecting.reject(failure);
        await expect(rejected).rejects.toBe(failure);
    });

    it('rejects with the signal reason when the signal is already aborted', async () => {
        const reason = new Error('already gone');
        const signal = AbortSignal.abort(reason);
        await expect(abortable(new Promise(() => {}), signal)).rejects.toBe(reason);
    });

    it('leaves the promise to settle without an unhandled rejection when the signal is already aborted', async () => {
        const { promise, reject } = deferred<string>();
        const result = abortable(promise, AbortSignal.abort(new Error('already gone')));
        await expect(result).rejects.toThrow('already gone');
        reject(new Error('late failure'));
        await new Promise((r) => setTimeout(r, 0));
    });

    it('rejects with an AbortError when an already-aborted signal carries no reason', async () => {
        const signal = { aborted: true, reason: undefined } as unknown as AbortSignal;
        await expect(abortable(new Promise(() => {}), signal)).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects with the signal reason when the signal aborts while the promise is pending', async () => {
        const controller = new AbortController();
        const reason = new DOMException('fetch timed out after 5ms', 'TimeoutError');
        const result = abortable(new Promise<string>(() => {}), controller.signal);
        controller.abort(reason);
        await expect(result).rejects.toBe(reason);
    });

    it('rejects with an AbortError when the signal aborts while pending without carrying a reason', async () => {
        const signal = Object.assign(new EventTarget(), {
            aborted: false,
            reason: undefined,
        }) as unknown as AbortSignal;
        const result = abortable(new Promise<string>(() => {}), signal);
        signal.dispatchEvent(new Event('abort'));
        await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('leaves the abandoned promise to settle without raising an unhandled rejection', async () => {
        const controller = new AbortController();
        const { promise, reject } = deferred<string>();
        const result = abortable(promise, controller.signal);
        controller.abort(new Error('stop'));
        await expect(result).rejects.toThrow('stop');
        reject(new Error('late failure'));
        await new Promise((r) => setTimeout(r, 0));
    });

    it('resolves with the value and removes the abort listener when the promise resolves first', async () => {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        const { promise, resolve } = deferred<string>();
        const result = abortable(promise, controller.signal);
        resolve('done');
        await expect(result).resolves.toBe('done');
        expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('rejects with the original error and removes the abort listener when the promise rejects first', async () => {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        const { promise, reject } = deferred<string>();
        const result = abortable(promise, controller.signal);
        const failure = new Error('upstream failed');
        reject(failure);
        await expect(result).rejects.toBe(failure);
        expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('does not change a settled result when the signal aborts afterwards', async () => {
        const controller = new AbortController();
        const { promise, resolve } = deferred<string>();
        const result = abortable(promise, controller.signal);
        resolve('done');
        await expect(result).resolves.toBe('done');
        controller.abort(new Error('too late'));
        await expect(result).resolves.toBe('done');
    });
});
