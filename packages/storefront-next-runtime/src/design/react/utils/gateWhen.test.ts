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
import { gateWhen } from './gateWhen';

describe('gateWhen', () => {
    it.each([false, null, undefined])('does not invoke the function when the gate is %s', (gate) => {
        const fn = vi.fn((..._args: any[]) => 'called');
        const gated = gateWhen(gate, fn);

        expect(gated('value', 2)).toBeUndefined();
        expect(fn).not.toHaveBeenCalled();
    });

    it('forwards the receiver, arguments, and synchronous return value when enabled', () => {
        const receiver = { label: 'receiver' };
        const fn = vi.fn(function (this: { label: string }, first: string, second: number) {
            return `${this.label}:${first}:${second}`;
        });
        const gated = gateWhen(true, fn);

        expect(gated.call(receiver, 'value', 2)).toBe('receiver:value:2');
        expect(fn.mock.instances[0]).toBe(receiver);
        expect(fn).toHaveBeenCalledWith('value', 2);
    });

    it('forwards an async return value and its argument when enabled', async () => {
        const fn = vi.fn((value: number) => Promise.resolve(value + 1));
        const gated = gateWhen(true, fn);

        await expect(gated(4)).resolves.toBe(5);
        expect(fn).toHaveBeenCalledWith(4);
    });
});
