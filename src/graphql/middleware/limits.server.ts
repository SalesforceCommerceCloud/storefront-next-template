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
 * Operation middleware for the limits that apply while an operation runs.
 *
 * - `createUpstreamCallLimit(max, { scope })`: at most `max` upstream calls per request (or per operation).
 * - `createOperationDeadline(ms)`: the operation ends with `DEADLINE_EXCEEDED` (HTTP 504) after `ms` milliseconds.
 *
 * Register them under `middleware.operation`. The body size limit is not one of them: it applies before a document
 * exists (Yoga's `maxRequestBodySize`).
 */
import { GraphQLError } from 'graphql';
import type { UpstreamScope } from '@/graphql/context/types';
import { FAULT_CODES } from '@/graphql/fault-codes.server';
import type { GraphqlOperationEvent, GraphqlOperationMiddleware, PerOperation } from './types';

const resolve = (value: PerOperation, event: GraphqlOperationEvent) =>
    typeof value === 'function' ? value(event) : value;

/** Returns a check that passes a valid number through and throws the `RangeError` of the factory otherwise. */
const checkedAs = (factory: string, param: string, kind: string, isValid: (value: number) => boolean) => {
    const message = `${factory}: ${param} must be a ${kind}`;
    return (value: number) => {
        if (!isValid(value)) throw new RangeError(message);
        return value;
    };
};

/**
 * Limits the upstream calls to `max`, a non-negative integer. With the default `scope: 'request'`, every call of the
 * request's SCAPI clients that reaches the network counts, from where the operation began: those of the operation
 * (resolvers, loaders and extensions alike) and those of the loader or action that runs it in-process (see
 * `context.upstream`). With `scope: 'operation'`, only the calls of the operation's own clients count. Identical
 * concurrent reads that the clients' dedupe collapses count once. Only a call of the operation's own clients is
 * refused: it fails before it leaves the process with `TOO_MANY_UPSTREAM_CALLS`. A read of the request's own clients
 * that the dedupe has collapsed into a refused one shares its refusal. Where several limits are registered, the
 * strictest applies.
 *
 * @param max - a fixed non-negative integer, or a function that returns one for each operation from its event
 * @param options.scope - `'request'` (default) or `'operation'`
 * @throws {RangeError} when `max` is not a non-negative integer: at creation for a fixed value, when the operation runs
 * for a function's result (which fails that operation)
 */
export function createUpstreamCallLimit(
    max: PerOperation,
    { scope = 'request' }: { scope?: UpstreamScope } = {}
): GraphqlOperationMiddleware {
    const check = checkedAs(
        'createUpstreamCallLimit',
        'max',
        'non-negative integer',
        (value) => Number.isInteger(value) && value >= 0
    );
    if (typeof max !== 'function') check(max);
    return (event, next) => {
        event.context.upstream.limit(check(resolve(max, event)), scope);
        return next();
    };
}

/** The error an operation ends with when its deadline passed. */
export function deadlineExceededError(): GraphQLError {
    return new GraphQLError('The request deadline was exceeded.', {
        extensions: { code: FAULT_CODES.DEADLINE_EXCEEDED, http: { status: 504 } },
    });
}

/** Whether `reason` is the error of a passed deadline. */
export const isDeadlineExceeded = (reason: unknown): reason is GraphQLError =>
    reason instanceof GraphQLError && reason.extensions.code === FAULT_CODES.DEADLINE_EXCEEDED;

/**
 * Ends an operation that has not finished `ms` milliseconds after it started executing: the request's signal aborts, so
 * pending upstream calls are cancelled, and the operation ends with `DEADLINE_EXCEEDED` (HTTP 504), even when a resolver
 * ignores the signal. Deferred and streamed parts count towards the deadline. The timer ends with the operation.
 *
 * @param ms - a fixed positive integer, or a function that returns one for each operation from its event
 * @throws {RangeError} when `ms` is not a positive integer: at creation for a fixed value, when the operation runs for
 * a function's result (which fails that operation)
 */
export function createOperationDeadline(ms: PerOperation): GraphqlOperationMiddleware {
    const check = checkedAs(
        'createOperationDeadline',
        'ms',
        'positive integer',
        (value) => Number.isInteger(value) && value > 0
    );
    if (typeof ms !== 'function') check(ms);
    return (event, next) => {
        const { operation } = event;
        const timer = setTimeout(() => operation.abort(deadlineExceededError()), check(resolve(ms, event)));
        void operation.done.then(() => clearTimeout(timer));
        return next();
    };
}
