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
/** Argument caps: the defaults and the checks that turn a value over its cap into a `BAD_USER_INPUT` error. */
import { describe, expect, test } from 'vitest';
import { GraphQLError } from 'graphql';
import config from '@/config/server';
import { ARGUMENT_LIMITS, checkMaxItems, checkMaxLength, checkRange } from './argument-limits.server';

function rejection(run: () => void): GraphQLError {
    try {
        run();
    } catch (error) {
        return error as GraphQLError;
    }
    throw new Error('expected the check to throw');
}

describe('ARGUMENT_LIMITS', () => {
    test('stays within what SCAPI documents for each argument it caps', () => {
        expect(ARGUMENT_LIMITS.productIds).toBeLessThanOrEqual(24);
        expect(ARGUMENT_LIMITS.categoryIds).toBeLessThanOrEqual(50);
        expect(ARGUMENT_LIMITS.inventoryIds).toBeLessThanOrEqual(5);
        expect(ARGUMENT_LIMITS.imgTypesLength).toBeLessThanOrEqual(50);
        expect(ARGUMENT_LIMITS.searchLimit.max).toBeLessThanOrEqual(200);
        expect(ARGUMENT_LIMITS.searchLimit.min).toBeGreaterThanOrEqual(1);
        expect(ARGUMENT_LIMITS.searchText).toBeLessThanOrEqual(500);
        expect(ARGUMENT_LIMITS.sortLength).toBeLessThanOrEqual(256);
        expect(ARGUMENT_LIMITS.refinements).toBeLessThanOrEqual(9);
        expect(ARGUMENT_LIMITS.refinementLength).toBeLessThanOrEqual(4000);
    });

    test('lets the storefront page through search results at its configured page size', () => {
        expect(ARGUMENT_LIMITS.searchLimit.max).toBeGreaterThanOrEqual(config.app.search.products.hits.limit);
    });

    test('puts no maximum on the search offset, so any result can be paged to', () => {
        expect(ARGUMENT_LIMITS.searchOffset).toEqual({ min: 0 });
    });
});

describe('checkMaxItems', () => {
    test.each([
        ['an absent list', undefined],
        ['a null list', null],
        ['an empty list', []],
        ['a list at the cap', ['a', 'b', 'c']],
    ])('accepts %s', (_name, items) => {
        expect(() => checkMaxItems('ids', items, 3)).not.toThrow();
    });

    test('rejects a list over the cap without echoing its content', () => {
        const error = rejection(() => checkMaxItems('ids', ['secret-1', 'secret-2', 'secret-3', 'secret-4'], 3));
        expect(error.message).toBe('ids must contain at most 3 items');
        expect(error.extensions.code).toBe('BAD_USER_INPUT');
    });

    test('accepts entries at the item length cap', () => {
        expect(() => checkMaxItems('ids', ['abcd', 'a', ''], 3, 4)).not.toThrow();
    });

    test('rejects an entry over the item length cap without echoing it', () => {
        const error = rejection(() => checkMaxItems('ids', ['ok', 'abcde'], 3, 4));
        expect(error.message).toBe('ids must be at most 4 characters each');
        expect(error.extensions.code).toBe('BAD_USER_INPUT');
    });

    test('checks the count before the entries', () => {
        const error = rejection(() => checkMaxItems('ids', ['abcde', 'abcde'], 1, 4));
        expect(error.message).toBe('ids must contain at most 1 items');
    });

    test('ignores entry length when no item length cap is given', () => {
        expect(() => checkMaxItems('ids', ['a'.repeat(1000)], 3)).not.toThrow();
    });
});

describe('checkMaxLength', () => {
    test.each([
        ['an absent value', undefined],
        ['a null value', null],
        ['an empty value', ''],
        ['a value at the cap', 'abcd'],
    ])('accepts %s', (_name, value) => {
        expect(() => checkMaxLength('q', value, 4)).not.toThrow();
    });

    test('rejects a value over the cap without echoing it', () => {
        const error = rejection(() => checkMaxLength('q', 'abcde', 4));
        expect(error.message).toBe('q must be at most 4 characters');
        expect(error.extensions.code).toBe('BAD_USER_INPUT');
    });
});

describe('checkRange', () => {
    test.each([
        ['an absent value', undefined],
        ['a null value', null],
        ['the minimum', 1],
        ['the maximum', 5],
    ])('accepts %s', (_name, value) => {
        expect(() => checkRange('limit', value, { min: 1, max: 5 })).not.toThrow();
    });

    test.each([
        ['below the minimum', 0],
        ['above the maximum', 6],
    ])('rejects a value %s', (_name, value) => {
        const error = rejection(() => checkRange('limit', value, { min: 1, max: 5 }));
        expect(error.message).toBe('limit must be between 1 and 5');
        expect(error.extensions.code).toBe('BAD_USER_INPUT');
    });

    test('puts no upper bound on a range without a maximum', () => {
        expect(() => checkRange('offset', 0, { min: 0 })).not.toThrow();
        expect(() => checkRange('offset', 2_147_483_647, { min: 0 })).not.toThrow();
        expect(() => checkRange('offset', null, { min: 0 })).not.toThrow();
    });

    test('rejects a value below the minimum of a range without a maximum', () => {
        const error = rejection(() => checkRange('offset', -1, { min: 0 }));
        expect(error.message).toBe('offset must be at least 0');
        expect(error.extensions.code).toBe('BAD_USER_INPUT');
    });
});
