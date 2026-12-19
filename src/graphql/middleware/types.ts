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
/** The middleware over the resolver context, and the options of the middleware in this folder. */
import type { FieldMiddleware, OperationMiddleware } from '@salesforce/storefront-next-runtime/graphql';
import type { Logger } from '@/lib/logger';
import type { GraphqlContext } from '@/graphql/context/types';

/** Operation middleware over the resolver context (see `middleware` in `GraphqlServerOptions`). */
export type GraphqlOperationMiddleware = OperationMiddleware<GraphqlContext>;

/** Field middleware over the resolver context (see `middleware` in `GraphqlServerOptions`). */
export type GraphqlFieldMiddleware = FieldMiddleware<GraphqlContext>;

/** The event an operation middleware receives. */
export type GraphqlOperationEvent = Parameters<GraphqlOperationMiddleware>[0];

/** A fixed number, or a function that picks the number of each operation from its event (transport, session, context). */
export type PerOperation = number | ((event: GraphqlOperationEvent) => number);

export interface OperationLoggingOptions {
    /**
     * The logger method the line of a healthy operation goes to, so it follows the logger's levels. A slow operation or
     * one that ends with a fault goes to `'warn'` instead, unless this is stricter. Default: `'info'`.
     */
    level?: keyof Logger;
    /** The duration in milliseconds from which an operation counts as slow; a positive integer. Default: 1500. */
    slowMs?: number;
    /** The most characters of an operation name that reach the log; a longer name is cut and ends with `...`. Default: 64. */
    maxNameLength?: number;
    /** Codes of your own errors that count as faults and escalate the line, in addition to `FAULT_CODES`. */
    faultCodes?: readonly string[];
}

export interface OperationTracingOptions {
    /** The most characters of an operation name that reach a span; a longer name is cut and ends with `...`. Default: 64. */
    maxNameLength?: number;
    /** Codes of your own errors that count as faults and fail the span, in addition to `FAULT_CODES`. */
    faultCodes?: readonly string[];
}
