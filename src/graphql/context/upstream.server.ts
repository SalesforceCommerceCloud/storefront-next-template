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
 * The upstream calls of one operation: what `context.upstream` offers resolvers and operation middleware.
 *
 * The clients' `stats` count every SCAPI call that reaches the network and let guards refuse one first. This module
 * makes that the operation's view: `calls(scope)` counts from where the operation began, and `limit(max, scope)` is
 * the policy: which calls to refuse. A refused call fails with `TOO_MANY_UPSTREAM_CALLS`. The `request` scope covers
 * every call of the request's clients, the `operation` scope only those of the operation's own.
 */
import { GraphQLError } from 'graphql';
import type { ApiClientStats } from '@/lib/api-clients.stats.server';
import { FAULT_CODES } from '@/graphql/fault-codes.server';
import type { GraphqlServices, UpstreamScope } from './types';

const isApiClientStats = (value: unknown): value is ApiClientStats =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<ApiClientStats>).calls === 'function' &&
    typeof (value as Partial<ApiClientStats>).guard === 'function' &&
    typeof (value as Partial<ApiClientStats>).request === 'object' &&
    (value as Partial<ApiClientStats>).request !== null &&
    typeof (value as Partial<ApiClientStats>).request?.calls === 'function';

/** The error of a call refused by the limit: it fails before it leaves the process with `TOO_MANY_UPSTREAM_CALLS`. */
const tooManyUpstreamCalls = () =>
    new GraphQLError('Too many upstream calls in one request.', {
        extensions: { code: FAULT_CODES.TOO_MANY_UPSTREAM_CALLS },
    });

/**
 * Creates the upstream view of one operation over the `stats` of its clients.
 *
 * @param stats - the `stats` of the clients `createClients` returned. They count every call these clients and the
 *   session's sign-in clients send, which are bound to the same request signal; `stats.request` counts the calls of
 *   the whole request.
 * @throws {TypeError} when `stats` are missing: the clients are not from `createApiClients`, and no limit would apply
 */
export function createUpstream(stats: ApiClientStats): GraphqlServices['upstream'] {
    if (!isApiClientStats(stats)) {
        throw new TypeError(
            'createClients must return clients from createApiClients: their stats count and limit the upstream calls.'
        );
    }
    const sources: Record<UpstreamScope, ApiClientStats> = { operation: stats, request: stats.request };
    const baselines = { operation: stats.calls(), request: stats.request.calls() };
    const maxima = { operation: Number.POSITIVE_INFINITY, request: Number.POSITIVE_INFINITY };
    const calls = (scope: UpstreamScope) => sources[scope].calls() - baselines[scope];
    const refuseOverMax = () => {
        if (calls('operation') >= maxima.operation || calls('request') >= maxima.request) throw tooManyUpstreamCalls();
    };

    return {
        calls: (scope = 'request') => calls(scope),
        limit: (limit, scope = 'request') => {
            if (!Number.isInteger(limit) || limit < 0) {
                throw new RangeError('limit: max must be a non-negative integer');
            }
            maxima[scope] = Math.min(maxima[scope], limit);
            stats.guard(refuseOverMax);
        },
    };
}
