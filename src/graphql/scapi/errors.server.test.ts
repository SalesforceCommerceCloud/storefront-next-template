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
/** SCAPI 4xx errors become GraphQL errors with stable codes; everything else is left to the masking. */
import { GraphQLError, GraphQLScalarType } from 'graphql';
import { describe, expect, test } from 'vitest';
import { ApiError } from '@/scapi';
import {
    asMissingBasket,
    badInput,
    isBasketGone,
    isScapiClientError,
    mapResolverErrors,
    mapScapiError,
    orNullIfBasketGone,
    scapiErrorCode,
    withScapiErrors,
} from './errors.server';

function apiError(status: number, body: Record<string, unknown> = {}, statusText = 'Status') {
    return new ApiError({
        status,
        statusText,
        headers: new Headers(),
        body: body as never,
        rawBody: '',
        url: 'https://scapi.example/x',
        method: 'GET',
    });
}

describe('scapiErrorCode', () => {
    test.each([
        [400, 'BAD_REQUEST'],
        [401, 'UNAUTHORIZED'],
        [403, 'FORBIDDEN'],
        [404, 'NOT_FOUND'],
        [409, 'CONFLICT'],
        [422, 'UNPROCESSABLE'],
        [429, 'RATE_LIMITED'],
        [418, 'BAD_REQUEST'],
    ])('maps %i to %s', (status, code) => {
        expect(scapiErrorCode(status)).toBe(code);
    });
});

describe('mapScapiError', () => {
    test('maps a 4xx to a GraphQLError with a fixed message and only the status', () => {
        const mapped = mapScapiError(
            apiError(409, { type: 'https://x/ProductItemNotAvailable', title: 'Not available', detail: 'Out of stock' })
        );

        expect(mapped).toBeInstanceOf(GraphQLError);
        const error = mapped as GraphQLError;
        expect(error.message).toBe('Conflict.');
        expect(error.originalError).toBeUndefined();
        expect(error.extensions).toEqual({ code: 'CONFLICT', scapi: { status: 409 } });
    });

    test.each([
        [400, 'BAD_REQUEST', 'Bad request.'],
        [401, 'UNAUTHORIZED', 'Unauthorized.'],
        [403, 'FORBIDDEN', 'Forbidden.'],
        [404, 'NOT_FOUND', 'Not found.'],
        [409, 'CONFLICT', 'Conflict.'],
        [422, 'UNPROCESSABLE', 'Unprocessable request.'],
        [429, 'RATE_LIMITED', 'Too many requests.'],
        [418, 'BAD_REQUEST', 'Bad request.'],
    ])('uses one message per code for %i, never SCAPI detail, title or status text', (status, code, message) => {
        const mapped = mapScapiError(
            apiError(status, { detail: 'basket abc-123 belongs to customer c9', title: 'Secret title' }, 'Secret text')
        ) as GraphQLError;

        expect(mapped.message).toBe(message);
        expect(mapped.extensions).toEqual({ code, scapi: { status } });
        expect(JSON.stringify(mapped.toJSON())).not.toMatch(/abc-123|Secret/);
    });

    test.each([
        ['a 5xx ApiError', apiError(503)],
        ['a plain Error', new Error('boom')],
        ['a non-error', 'text'],
    ])('returns %s unchanged', (_name, error) => {
        expect(mapScapiError(error)).toBe(error);
    });
});

describe('badInput', () => {
    test('throws a BAD_USER_INPUT GraphQLError', () => {
        expect(() => badInput('Nope')).toThrow(
            expect.objectContaining({ message: 'Nope', extensions: { code: 'BAD_USER_INPUT' } })
        );
    });
});

describe('isScapiClientError', () => {
    test('is true only for 4xx ApiErrors', () => {
        expect(isScapiClientError(apiError(404))).toBe(true);
        expect(isScapiClientError(apiError(500))).toBe(false);
        expect(isScapiClientError(new Error('x'))).toBe(false);
    });
});

describe('withScapiErrors', () => {
    test('maps a synchronous throw, a rejection and passes results through', async () => {
        const sync = withScapiErrors(() => {
            throw apiError(403, { detail: 'No' });
        });
        const rejecting = withScapiErrors(() => Promise.reject(apiError(404, { detail: 'Gone' })));
        const ok = withScapiErrors((value: number) => value + 1);
        const okAsync = withScapiErrors(() => Promise.resolve('fine'));

        expect(() => sync()).toThrow(
            expect.objectContaining({ extensions: expect.objectContaining({ code: 'FORBIDDEN' }) })
        );
        await expect(rejecting()).rejects.toMatchObject({ extensions: { code: 'NOT_FOUND' } });
        expect(ok(1)).toBe(2);
        await expect(okAsync()).resolves.toBe('fine');
    });

    test('leaves non-4xx failures as they are', async () => {
        const failure = new Error('db down');

        await expect(withScapiErrors(() => Promise.reject(failure))()).rejects.toBe(failure);
    });
});

describe('mapResolverErrors', () => {
    test('wraps function and { resolve } fields and leaves other entries alone', async () => {
        const enumMap = { RED: 'red' };
        const resolvers = mapResolverErrors({
            Query: {
                a: () => Promise.reject(apiError(400, { detail: 'bad' })),
                b: { resolve: () => Promise.reject(apiError(401)) },
                c: 'not a function' as never,
            },
            Color: enumMap,
        }) as Record<string, Record<string, unknown>>;

        const query = resolvers.Query as Record<string, never>;
        await expect((query.a as () => Promise<unknown>)()).rejects.toMatchObject({
            extensions: { code: 'BAD_REQUEST' },
        });
        await expect((query.b as unknown as { resolve: () => Promise<unknown> }).resolve()).rejects.toMatchObject({
            extensions: { code: 'UNAUTHORIZED' },
        });
        expect(query.c).toBe('not a function');
        expect(resolvers.Color).toEqual(enumMap);
    });

    test('keeps scalar instances as they are', () => {
        const scalar = new GraphQLScalarType({ name: 'Date' });

        const resolvers = mapResolverErrors({ Date: scalar }) as Record<string, unknown>;

        expect(resolvers.Date).toBe(scalar);
    });

    test('passes undefined through', () => {
        expect(mapResolverErrors(undefined)).toBeUndefined();
    });
});

describe('basket access', () => {
    test.each([
        [403, true],
        [404, true],
        [400, false],
        [500, false],
    ])('isBasketGone(%i) is %s', (status, expected) => {
        expect(isBasketGone(apiError(status))).toBe(expected);
    });

    test('isBasketGone is false for a plain error', () => {
        expect(isBasketGone(new Error('x'))).toBe(false);
    });

    test('orNullIfBasketGone passes a value through, maps a gone basket to null and rethrows the rest', async () => {
        await expect(orNullIfBasketGone(Promise.resolve(7))).resolves.toBe(7);
        await expect(orNullIfBasketGone(Promise.reject(apiError(404)))).resolves.toBeNull();
        await expect(orNullIfBasketGone(Promise.reject(apiError(500)))).rejects.toBeInstanceOf(ApiError);
    });

    test('asMissingBasket returns the result', async () => {
        await expect(asMissingBasket(() => Promise.resolve(7))).resolves.toBe(7);
    });

    test('asMissingBasket turns a 403 into NOT_FOUND without the real status', async () => {
        await expect(asMissingBasket(() => Promise.reject(apiError(403)))).rejects.toMatchObject({
            message: 'Not found.',
            extensions: { code: 'NOT_FOUND', scapi: { status: 404 } },
        });
    });

    test.each([404, 409, 500])('asMissingBasket passes a %i through', async (status) => {
        const error = apiError(status);
        await expect(asMissingBasket(() => Promise.reject(error))).rejects.toBe(error);
    });
});
