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
 * Where the GraphQL BFF is configured. Every storefront default lives here; edit the values below.
 *
 * - Validation rules and operation middleware: `DEFAULT_GRAPHQL_RULES`, `DEFAULT_OPERATION_MIDDLEWARE`.
 * - Allowed request and response headers: `DEFAULT_ALLOWED_REQUEST_HEADERS`, `DEFAULT_ALLOWED_RESPONSE_HEADERS`.
 * - Origins: `DEFAULT_MUTATION_ALLOWED_ORIGINS`, `DEFAULT_CORS_ALLOWED_ORIGINS`.
 *
 * Three more places are not here: the options passed to `createGraphqlEngine` in `getGraphqlEngine()`
 * (`engine.server.ts`: clients, session, rules, middleware), the options passed to `createGraphqlServer` in the route
 * (`persistedOperations`), and Yoga's own settings in `createSharedYogaOptions` (`graphql.server.ts`).
 */
import type { ValidationRule } from 'graphql';
import { BEARER_CONTEXT_HEADERS } from '@/lib/api-clients.server';
import { createUpstreamCallLimit } from './middleware/limits.server';
import { createOperationLogging } from './middleware/logging.server';
import type { GraphqlOperationMiddleware } from './middleware/types';
import { createLimitsRule } from './rules/limits.server';
import { createMutationRules } from './rules/mutations.server';

/**
 * The validation rules `createGraphqlEngine` applies unless `rules` is given: queries are limited to depth 20, 100
 * aliases and 1000 fields (`createLimitsRule`), and `registerCustomer` and `updateCustomerPassword` must be the only
 * root field of their operation (`createMutationRules`).
 */
export const DEFAULT_GRAPHQL_RULES: readonly ValidationRule[] = [
    createLimitsRule({ maxDepth: 20, maxAliasCount: 100, maxFieldCount: 1000 }),
    ...createMutationRules({ exclusive: ['Mutation.registerCustomer', 'Mutation.updateCustomerPassword'] }),
];

/**
 * The operation middleware `createGraphqlEngine` applies unless `middleware.operation` is given: at most 25 upstream
 * calls per request (every call of the request's clients counts, from where the operation began) and one log line per
 * operation.
 */
export const DEFAULT_OPERATION_MIDDLEWARE: readonly GraphqlOperationMiddleware[] = [
    createUpstreamCallLimit(25),
    createOperationLogging(),
];

/** Request headers the endpoint reads itself; everything else is removed before authentication and resolvers. */
export const DEFAULT_ALLOWED_REQUEST_HEADERS: readonly string[] = [
    'accept',
    'authorization',
    'content-length',
    'content-type',
    'origin',
    'referer',
    'x-request-id',
    ...BEARER_CONTEXT_HEADERS,
];

/** Response headers that carry the body framing, the CORS decision and the request id; every other response header is removed. */
export const DEFAULT_ALLOWED_RESPONSE_HEADERS: readonly string[] = [
    'content-length',
    'content-type',
    'vary',
    'x-request-id',
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'access-control-allow-credentials',
    'access-control-max-age',
    'access-control-expose-headers',
];

/**
 * The origins that may send mutations in addition to the request URL's own, applied by `createSharedYogaOptions` through
 * `createMutationGuard`: exact origins, no wildcard. Set the public origin here when a proxy changes the origin the
 * server sees. None by default.
 */
export const DEFAULT_MUTATION_ALLOWED_ORIGINS: readonly string[] = [];

/**
 * The origins that may read responses from a browser, applied by `createSharedYogaOptions` through `createCors`: exact
 * origins, no wildcard. None by default, so no CORS headers are sent.
 */
export const DEFAULT_CORS_ALLOWED_ORIGINS: readonly string[] = [];
