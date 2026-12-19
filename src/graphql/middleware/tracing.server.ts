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
import { getPlatformTracer } from '@salesforce/storefront-next-runtime/otel';
import { observeChain, summarizeOperation, type OperationSummary } from './operation-summary.server';
import type { GraphqlOperationMiddleware, OperationTracingOptions } from './types';

/** `SpanStatusCode.ERROR` of OpenTelemetry's API, which the template does not depend on. */
const SPAN_STATUS_ERROR = 2;

/** The name of every operation span; the operation itself is an attribute, so span names stay few. */
const SPAN_NAME = 'sfnext.graphql.operation';

/** How the operation ended: without errors, with errors the client caused, or with a fault. */
const outcomeOf = ({ fault, errors }: OperationSummary) => (fault ? 'fault' : errors > 0 ? 'error' : 'ok');

/**
 * Operation middleware that records one span per operation, from where the middleware runs until the operation is done
 * (deferred and streamed parts included). The span is the active span while the rest of the chain runs, so spans
 * started there nest under it.
 *
 * Attributes: `graphql.operation.type`, `graphql.operation.name` (cut at `maxNameLength`, sanitized like the log
 * line; absent for an anonymous operation), `sfnext.graphql.transport` (`http` or `in-process`), `sfnext.graphql.errors`,
 * `sfnext.graphql.outcome` (`ok`, `error` for errors the client caused, `fault` for a failure it cannot fix),
 * `sfnext.graphql.error_codes` (when there are errors with codes), `sfnext.graphql.upstream_calls` and
 * `sfnext.graphql.duration.<phase>_ms`: `execute` and `total` always, `parse`, `validate` and `context` when the
 * operation came over HTTP. The span is marked failed, with a fixed message, when the operation ends with a fault (the same test as the log
 * line's warning). Variables, the document and error messages never reach a span.
 *
 * It does nothing while tracing is off (`SFNEXT_OTEL_ENABLED` or `MRT_DISTRIBUTED_TRACING_ENABLED` not set). Managed
 * Runtime may keep only the attributes on its allow-list.
 *
 * It is part of `DEFAULT_OPERATION_MIDDLEWARE`, listed first so that the other middleware runs inside the span; list it
 * in `middleware.operation` when you replace that default.
 */
export function createOperationTracing({
    maxNameLength = 64,
    faultCodes,
}: OperationTracingOptions = {}): GraphqlOperationMiddleware {
    return (event, next) => {
        // Read per request: the platform publishes its tracer at bootstrap, and only when tracing is on.
        const tracer = getPlatformTracer();
        if (!tracer) return next();
        return tracer.startActiveSpan(SPAN_NAME, (span) => {
            void event.operation.done
                .then(() => {
                    try {
                        const summary = summarizeOperation(event, { maxNameLength, faultCodes });
                        span.setAttributes({
                            'graphql.operation.type': summary.type,
                            ...(summary.name !== undefined && { 'graphql.operation.name': summary.name }),
                            'sfnext.graphql.transport': summary.transport,
                            'sfnext.graphql.outcome': outcomeOf(summary),
                            'sfnext.graphql.errors': summary.errors,
                            ...(summary.errorCodes.length > 0 && { 'sfnext.graphql.error_codes': summary.errorCodes }),
                            'sfnext.graphql.upstream_calls': summary.upstreamCalls,
                            ...Object.fromEntries(
                                Object.entries(summary.duration).map(([phase, ms]) => [
                                    `sfnext.graphql.duration.${phase}_ms`,
                                    ms,
                                ])
                            ),
                        });
                        if (summary.fault) span.setStatus({ code: SPAN_STATUS_ERROR, message: 'Operation failed.' });
                    } finally {
                        span.end();
                    }
                })
                // Observability must not take a request down: a summary that throws loses the span's attributes, not the process.
                .catch(() => undefined);
            return observeChain(event, next);
        });
    };
}
