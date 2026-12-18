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
 * - Request size: `DEFAULT_MAX_REQUEST_BODY_BYTES`, `DEFAULT_MAX_PARSE_TOKENS`, `DEFAULT_MAX_SOURCE_LENGTH`.
 * - Errors reported per request: `DEFAULT_MAX_VALIDATION_ERRORS`, `DEFAULT_MAX_COERCION_ERRORS`.
 * - Operation name length in the log: `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH`; slow-operation threshold:
 *   `DEFAULT_SLOW_OPERATION_MS`.
 * - Allowed request and response headers: `DEFAULT_ALLOWED_REQUEST_HEADERS`, `DEFAULT_ALLOWED_RESPONSE_HEADERS`.
 * - Origins: `DEFAULT_MUTATION_ALLOWED_ORIGINS`, `DEFAULT_CORS_ALLOWED_ORIGINS`.
 * - Request body content types: `DEFAULT_ALLOWED_CONTENT_TYPES`.
 *
 * Three more places are not here: the options passed to `createGraphqlEngine` in `getGraphqlEngine()`
 * (`engine.server.ts`: clients, session, rules, middleware), the options passed to `createGraphqlServer` in the route
 * (`persistedOperations`), and Yoga's own settings in `createSharedYogaOptions` (`graphql.server.ts`).
 */
import type { ValidationRule } from 'graphql';
import { BEARER_CONTEXT_HEADERS } from '@/lib/api-clients.server';
import { createUpstreamCallLimit } from './middleware/limits.server';
import { createOperationLogging } from './middleware/logging.server';
import { createOperationTracing } from './middleware/tracing.server';
import type { GraphqlOperationMiddleware } from './middleware/types';
import { createLimitsRule } from './rules/limits.server';
import { createMutationRules } from './rules/mutations.server';

/**
 * The validation rules `createGraphqlEngine` applies unless `rules` is given: queries are limited to depth 20, 100
 * aliases and 1000 fields, and schema introspection to one `__schema` or `__type` root of depth 16 and 250 fields
 * (`createLimitsRule`; the standard introspection query has depth 15 and 220 fields, 232 with every optional flag, which
 * is the most the GraphiQL page sends), and `registerCustomer` and
 * `updateCustomerPassword` must be the only root field of their operation (`createMutationRules`). Only the GraphiQL
 * endpoint allows introspection; the `/api/graphql` endpoint rejects it in the same validation pass.
 */
export const DEFAULT_GRAPHQL_RULES: readonly ValidationRule[] = [
    createLimitsRule({
        operation: { maxDepth: 20, maxFieldCount: 1000, maxAliasCount: 100 },
        introspection: { maxDepth: 16, maxFieldCount: 250, maxRootCount: 1 },
    }),
    ...createMutationRules({ exclusive: ['Mutation.registerCustomer', 'Mutation.updateCustomerPassword'] }),
];

/**
 * The largest HTTP request body, in bytes, that the endpoints read (applied by `createSharedYogaOptions`); a larger
 * request is answered with 413: up front when its `Content-Length` says so, otherwise once the body passes the bound.
 * Validation limits run after parsing, so this bound and `DEFAULT_MAX_PARSE_TOKENS` are what keep an oversized
 * document from exhausting memory.
 *
 * The body, token and field limits are sized together: the token limit is what the body holds at the density of
 * typical operations (about 5 bytes per token), and the field limit backstops documents of bare fields, which 2,000
 * tokens hold up to 2,000 of; typical operations (3 to 7 tokens per field) reach the token limit first. Raise or
 * lower them in the same proportion. The body is several times the size of a typical operation with
 * its variables, which leaves room for your own fields.
 */
export const DEFAULT_MAX_REQUEST_BODY_BYTES = 10_000;

/**
 * The most tokens the parser reads from one document (applied by `createEnginePlugin`); a document with more is
 * answered with a syntax error before validation.
 */
export const DEFAULT_MAX_PARSE_TOKENS = 2_000;

/**
 * The most characters (UTF-16 code units) the parser reads from one document (applied by `createEnginePlugin`); a
 * longer document is answered with a syntax error before validation. Comments and whitespace cost no tokens, so this
 * is what bounds a document padded with them. A `POST` document cannot outgrow `DEFAULT_MAX_REQUEST_BODY_BYTES`; the
 * limit matters for a `GET`, which has no body, and for a body limit you raise. A URL of a `GET` is also bounded by
 * the limit of your server or CDN, and percent-encoding makes it longer than the document it carries.
 */
export const DEFAULT_MAX_SOURCE_LENGTH = 10_000;

/**
 * The most errors validation reports for one document (applied by `createEnginePlugin` on `/api/graphql`); a second
 * error stops validation and adds one "Too many validation errors" error, so a response holds at most this many plus
 * one. Every error is a log entry and a response entry that echoes names from the document, and a client that sends
 * deliberately broken documents chooses how many it earns per request, so the cap bounds that volume and the
 * validation work behind it. A client shows the first error and the generated operations are valid, so one error
 * serves them. The `/api/graphiql` explorer, which only runs in development, applies no cap of its own (graphql-js
 * stops at 100) and shows every error of a document. Raise the cap if your tooling needs more from `/api/graphql`.
 */
export const DEFAULT_MAX_VALIDATION_ERRORS = 1;

/**
 * The most errors the coercion of one operation's variables reports (applied by `createEnginePlugin` on
 * `/api/graphql`); a further error stops coercion with an "error limit reached" error. The same reasoning as
 * `DEFAULT_MAX_VALIDATION_ERRORS` applies, and so does the explorer's exemption (graphql-js stops at 50). graphql-js
 * marks the option it is passed through, `ExecutionArgs.options.maxCoercionErrors`, as internal.
 */
export const DEFAULT_MAX_COERCION_ERRORS = 1;

/**
 * The most characters of an operation name that reach the log line `createOperationLogging` writes; a longer name is
 * cut and ends with `...`. A client chooses the name, so the bound keeps one request from filling the log with it.
 */
export const DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH = 64;

/**
 * The duration, in milliseconds, from which `createOperationLogging` writes an operation's line as a warning, so a slow
 * operation shows at the production default log level.
 */
export const DEFAULT_SLOW_OPERATION_MS = 1500;

/**
 * The operation middleware `createGraphqlEngine` applies unless `middleware.operation` is given: a trace span per
 * operation while tracing is on (`createOperationTracing`), at most 25 upstream
 * calls per request (every call of the request's clients counts, from where the operation began) and one log line per
 * operation, with its name cut at `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` characters and a warning for an
 * operation that is slow (`DEFAULT_SLOW_OPERATION_MS`) or ends with a fault.
 */
export const DEFAULT_OPERATION_MIDDLEWARE: readonly GraphqlOperationMiddleware[] = [
    createOperationTracing({ maxNameLength: DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH }),
    createUpstreamCallLimit(25),
    createOperationLogging({
        maxNameLength: DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH,
        slowMs: DEFAULT_SLOW_OPERATION_MS,
    }),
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
 * The media types a request body may have, applied by `createSharedYogaOptions` through `createContentTypeGuard` (every
 * operation with a body) and `createMutationGuard` (mutations): exact types, no wildcard, no parameters. JSON only by
 * default: a form-encoded body is a request a page on any origin can make a browser send without a preflight, a JSON
 * body needs one. Yoga reads `application/json`, `application/graphql+json`, `application/graphql` and
 * `application/x-www-form-urlencoded` bodies and answers any other type itself with an empty 415, so this list can
 * narrow that set or restore a type you need, such as `application/graphql`, but it cannot add a type Yoga has no
 * parser for. Requests without a body (`GET`) are not checked.
 */
export const DEFAULT_ALLOWED_CONTENT_TYPES: readonly string[] = ['application/json', 'application/graphql+json'];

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
