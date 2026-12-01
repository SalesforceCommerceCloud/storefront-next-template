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
import { describe, it, expect, afterEach } from 'vitest';
import {
    EXIT_SUCCESS,
    EXIT_FAILURE,
    EXIT_USAGE,
    EXIT_AUTH,
    EXIT_NOT_FOUND,
    EXIT_TRANSPORT,
    resolveJsonMode,
    buildJsonError,
} from './exit-codes';

/**
 * Helper to overwrite `process.stdout.isTTY` for the lifetime of a single
 * test. Restores prior descriptor on cleanup so neighbouring tests in the
 * same worker don't get a leaky TTY flag.
 */
const originalIsTTY = process.stdout.isTTY;
function setIsTTY(value: boolean | undefined) {
    Object.defineProperty(process.stdout, 'isTTY', {
        value,
        configurable: true,
        writable: true,
    });
}

afterEach(() => {
    setIsTTY(originalIsTTY);
});

describe('exit code constants', () => {
    it('reserves the documented numeric values', () => {
        expect(EXIT_SUCCESS).toBe(0);
        expect(EXIT_FAILURE).toBe(1);
        expect(EXIT_USAGE).toBe(2);
        expect(EXIT_AUTH).toBe(3);
        expect(EXIT_NOT_FOUND).toBe(4);
        expect(EXIT_TRANSPORT).toBe(5);
    });
});

describe('resolveJsonMode', () => {
    it('returns false when --plain is set, even with --json', () => {
        setIsTTY(false);
        expect(resolveJsonMode({ plain: true, json: true })).toBe(false);
    });

    it('returns false when --plain is set on a TTY', () => {
        setIsTTY(true);
        expect(resolveJsonMode({ plain: true })).toBe(false);
    });

    it('returns true when --json is set', () => {
        setIsTTY(true);
        expect(resolveJsonMode({ json: true })).toBe(true);
    });

    it('returns true when stdout is not a TTY (piped output)', () => {
        setIsTTY(false);
        expect(resolveJsonMode({})).toBe(true);
    });

    it('returns true when isTTY is undefined (treated as not-a-TTY)', () => {
        setIsTTY(undefined);
        expect(resolveJsonMode({})).toBe(true);
    });

    it('returns false when stdout is a TTY and no flags set', () => {
        setIsTTY(true);
        expect(resolveJsonMode({})).toBe(false);
    });
});

describe('buildJsonError', () => {
    it('omits `detail` when not provided', () => {
        const payload = buildJsonError('boom', EXIT_FAILURE);
        expect(payload).toEqual({ ok: false, error: 'boom', code: EXIT_FAILURE });
        expect('detail' in payload).toBe(false);
    });

    it('includes `detail` when provided', () => {
        const payload = buildJsonError('boom', EXIT_AUTH, { httpStatus: 401, body: 'no go' });
        expect(payload).toEqual({
            ok: false,
            error: 'boom',
            code: EXIT_AUTH,
            detail: { httpStatus: 401, body: 'no go' },
        });
    });

    it('preserves an empty-object detail (intentional include)', () => {
        const payload = buildJsonError('boom', EXIT_USAGE, {});
        expect(payload).toHaveProperty('detail');
        expect(payload.detail).toEqual({});
    });
});
