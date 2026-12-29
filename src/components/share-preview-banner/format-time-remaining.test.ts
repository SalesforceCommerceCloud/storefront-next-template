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
import { describe, expect, test, vi, afterEach } from 'vitest';
import { formatTimeRemaining } from './format-time-remaining';

const NOW_SECONDS = 1700000000;

describe('formatTimeRemaining', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW_SECONDS * 1000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('returns days and hours', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 5 * 86400 + 3 * 3600)).toBe('5 days and 3 hours');
    });

    test('returns days only when hours are 0', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 5 * 86400)).toBe('5 days');
    });

    test('returns "1 day" singular', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 86400)).toBe('1 day');
    });

    test('returns "1 day and 1 hour" singular', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 86400 + 3600)).toBe('1 day and 1 hour');
    });

    test('returns "2 days and 1 hour" with singular hour', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 2 * 86400 + 3600)).toBe('2 days and 1 hour');
    });

    test('returns hours and minutes', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 3600 + 1800)).toBe('1 hour and 30 minutes');
    });

    test('returns hours only when minutes are 0', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 7200)).toBe('2 hours');
    });

    test('returns "3 hours and 1 minute" with singular minute', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 3 * 3600 + 60)).toBe('3 hours and 1 minute');
    });

    test('returns "23 hours and 45 minutes"', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 23 * 3600 + 45 * 60)).toBe('23 hours and 45 minutes');
    });

    test('returns minutes only', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 300)).toBe('5 minutes');
        expect(formatTimeRemaining(NOW_SECONDS + 60)).toBe('1 minute');
    });

    test('returns "less than a minute" for < 60 seconds', () => {
        expect(formatTimeRemaining(NOW_SECONDS + 30)).toBe('less than a minute');
        expect(formatTimeRemaining(NOW_SECONDS + 1)).toBe('less than a minute');
    });

    test('returns "less than a minute" for already expired', () => {
        expect(formatTimeRemaining(NOW_SECONDS - 100)).toBe('less than a minute');
    });
});
