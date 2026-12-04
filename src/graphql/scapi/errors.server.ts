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
/**
 * Maps SCAPI client errors to GraphQL errors. A 4xx `ApiError` becomes a `GraphQLError` whose `extensions.code` is
 * stable and whose message is a fixed text per code, never SCAPI's `detail`, `title` or status text, so upstream
 * wording cannot reach clients; `extensions.scapi` carries only the HTTP `status`. Every other failure (5xx, network,
 * aborts, bugs) is returned unchanged, so Yoga masks it as an unexpected error.
 *
 * | HTTP status | `extensions.code` |
 * | ----------- | ------------------ |
 * | 400         | `BAD_REQUEST`      |
 * | 401         | `UNAUTHORIZED`     |
 * | 403         | `FORBIDDEN`        |
 * | 404         | `NOT_FOUND`        |
 * | 409         | `CONFLICT`         |
 * | 422         | `UNPROCESSABLE`    |
 * | 429         | `RATE_LIMITED`     |
 * | other 4xx   | `BAD_REQUEST`      |
 *
 * Resolvers registered through `createGraphqlSchema` are wrapped with {@link withScapiErrors} automatically, so a SCAPI
 * 4xx thrown from a resolver needs no handling; call {@link mapScapiError} directly only for errors that do not
 * propagate out of a resolver (for example inside a loader's batch function).
 */
import { GraphQLError } from 'graphql';
import type { IResolvers } from '@graphql-tools/utils';
import { ApiError } from '@/scapi';
import type { ScapiErrorCode } from './types';

const CODES: Readonly<Record<number, ScapiErrorCode>> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'CONFLICT',
    422: 'UNPROCESSABLE',
    429: 'RATE_LIMITED',
};

/** The stable GraphQL error code for an HTTP status in the 4xx range. */
export function scapiErrorCode(status: number): ScapiErrorCode {
    return CODES[status] ?? 'BAD_REQUEST';
}

/** True for an `ApiError` whose status is in 400..499. */
export function isScapiClientError(error: unknown): error is ApiError {
    return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

const MESSAGES: Readonly<Record<ScapiErrorCode, string>> = {
    BAD_REQUEST: 'Bad request.',
    UNAUTHORIZED: 'Unauthorized.',
    FORBIDDEN: 'Forbidden.',
    NOT_FOUND: 'Not found.',
    CONFLICT: 'Conflict.',
    UNPROCESSABLE: 'Unprocessable request.',
    RATE_LIMITED: 'Too many requests.',
};

/** Throws a `BAD_USER_INPUT` error: the client's input is invalid, whatever SCAPI would say. */
export function badInput(message: string): never {
    throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

/**
 * Returns a client-safe `GraphQLError` for a SCAPI 4xx and `error` itself for anything else.
 * @example
 * try { await scapi.shopperBasketsV2.getBasket(...) } catch (error) { throw mapScapiError(error) }
 */
export function mapScapiError(error: unknown): unknown {
    if (!isScapiClientError(error)) return error;
    const code = scapiErrorCode(error.status);
    return new GraphQLError(MESSAGES[code], { extensions: { code, scapi: { status: error.status } } });
}

/**
 * True for a SCAPI 404 or 403. A basket the caller cannot read is reported like a missing one, so a bearer client
 * cannot tell another shopper's basket id from an unused one.
 */
export const isBasketGone = (error: unknown): boolean =>
    error instanceof ApiError && (error.status === 404 || error.status === 403);

/** Resolves to null when the basket is gone (see {@link isBasketGone}); every other failure passes through. */
export async function orNullIfBasketGone<T>(promise: Promise<T>): Promise<T | null> {
    try {
        return await promise;
    } catch (error) {
        if (isBasketGone(error)) return null;
        throw error;
    }
}

/**
 * Runs a basket mutation. A SCAPI 403 surfaces as the `NOT_FOUND` error a 404 would, for the reason given at
 * {@link isBasketGone}; every other failure passes through unchanged.
 */
export async function asMissingBasket<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof ApiError && error.status === 403) {
            throw new GraphQLError(MESSAGES.NOT_FOUND, { extensions: { code: 'NOT_FOUND', scapi: { status: 404 } } });
        }
        throw error;
    }
}

const rethrow = (error: unknown): never => {
    throw mapScapiError(error);
};

type Resolver = (...args: never[]) => unknown;

/** Wraps a resolver so a SCAPI 4xx thrown or rejected from it surfaces as the mapped GraphQL error. */
export function withScapiErrors<T extends Resolver>(resolver: T): T {
    return ((...args: Parameters<T>) => {
        try {
            const result = resolver(...args);
            return result instanceof Promise ? result.catch(rethrow) : result;
        } catch (error) {
            return rethrow(error);
        }
    }) as T;
}

/** Applies {@link withScapiErrors} to every field resolver (plain functions and `resolve` members) in `resolvers`. */
export function mapResolverErrors<TContext>(
    resolvers: IResolvers<unknown, TContext> | undefined
): IResolvers<unknown, TContext> | undefined {
    if (!resolvers) return resolvers;
    const wrapField = (field: unknown) => {
        if (typeof field === 'function') return withScapiErrors(field as Resolver);
        if (field && typeof field === 'object' && typeof (field as { resolve?: unknown }).resolve === 'function') {
            const { resolve } = field as { resolve: Resolver };
            return { ...field, resolve: withScapiErrors(resolve) };
        }
        return field;
    };
    return Object.fromEntries(
        Object.entries(resolvers).map(([typeName, fields]) => {
            // Scalars, enums and other class instances keep their own behaviour.
            const plain = fields && Object.getPrototypeOf(fields) === Object.prototype;
            return [
                typeName,
                plain
                    ? Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, wrapField(field)]))
                    : fields,
            ];
        })
    ) as IResolvers<unknown, TContext>;
}
