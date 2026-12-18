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
import type { Logger } from '@/lib/logger';
import { observeChain, summarizeOperation } from './operation-summary.server';
import type { GraphqlOperationMiddleware, OperationLoggingOptions } from './types';

/** Every method of the logger, most severe first; typed as a record so a new method must be listed here. */
const LEVELS: Record<keyof Logger, true> = { error: true, warn: true, info: true, debug: true };
const BY_SEVERITY = Object.keys(LEVELS) as (keyof Logger)[];

/** The line of a slow or failing operation goes to this level, or to a stricter one the caller chose. */
const ESCALATED: keyof Logger = 'warn';

const moreSevere = (a: keyof Logger, b: keyof Logger): keyof Logger =>
    BY_SEVERITY.indexOf(a) <= BY_SEVERITY.indexOf(b) ? a : b;

const isPositiveInteger = (value: number) => Number.isInteger(value) && value > 0;

/**
 * Operation middleware that logs one line per operation once it is done (deferred and streamed parts included), also
 * when the operation fails before its first part: `[GraphQL] query ProductPage`. The line carries `type` and `name`
 * (absent for an anonymous operation) as fields, so a log query can filter on them, `errors` (the
 * number the operation produced, those of `@defer` and `@stream` parts and of an abort or deadline included),
 * `errorCodes` (their distinct `extensions.code` values, `UNEXPECTED` for a failure nobody mapped; absent when there
 * are none), `upstreamCalls`, `transport` (`http` or `in-process`) and `duration`: whole milliseconds with `execute` (the operation itself),
 * `total` (the sum of all) and, for an operation over HTTP, `parse`, `validate` and `context`, which run before it.
 *
 * The line goes to `level` (default `info`), except that an operation whose `duration.total` is `slowMs` or longer, or ended with a
 * fault (an unmapped error or a code in `FAULT_CODES` or `faultCodes`),
 * goes to `warn` so it is visible at the production default level; a `level` of `error` or `warn` stays as it is.
 * Errors the client caused (bad input, a mapped SCAPI 4xx) do not escalate.
 *
 * The name is cut at `maxNameLength` characters (ending in `...`; the storefront sets it with
 * `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` in `config.server.ts`), and anything but letters, digits and `_` in it is
 * logged as `?`. Variables and the document are never logged. `level` picks the logger method, for example
 * `{ level: 'debug' }` to keep the line of a healthy operation out of production logs. It is part of
 * `DEFAULT_OPERATION_MIDDLEWARE`; list it in `middleware.operation` when you replace that default.
 *
 * @throws {RangeError} when `level` is not a method of the logger, or `maxNameLength` or `slowMs` is not a positive
 * integer
 */
export function createOperationLogging({
    level = 'info',
    maxNameLength = 64,
    slowMs = 1500,
    faultCodes,
}: OperationLoggingOptions = {}): GraphqlOperationMiddleware {
    if (!Object.hasOwn(LEVELS, level)) {
        throw new RangeError(`createOperationLogging: level must be one of ${Object.keys(LEVELS).join(', ')}`);
    }
    if (!isPositiveInteger(maxNameLength)) {
        throw new RangeError('createOperationLogging: maxNameLength must be a positive integer');
    }
    if (!isPositiveInteger(slowMs)) {
        throw new RangeError('createOperationLogging: slowMs must be a positive integer');
    }
    return (event, next) => {
        void event.operation.done
            .then(() => {
                const { type, name, duration, errors, errorCodes, fault, upstreamCalls, transport } =
                    summarizeOperation(event, { maxNameLength, faultCodes });
                event.context.logger[fault || duration.total >= slowMs ? moreSevere(level, ESCALATED) : level](
                    `${type} ${name ?? '(anonymous)'}`,
                    {
                        type,
                        ...(name !== undefined && { name }),
                        errors,
                        ...(errorCodes.length > 0 && { errorCodes }),
                        upstreamCalls,
                        transport,
                        duration,
                    }
                );
            })
            // Observability must not take a request down: a line that cannot be built is lost, not thrown.
            .catch(() => undefined);
        return observeChain(event, next);
    };
}
