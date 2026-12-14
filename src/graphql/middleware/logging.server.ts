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
import type { GraphqlOperationMiddleware, OperationLoggingOptions } from './types';

/**
 * The name as it is logged: characters outside `[_0-9A-Za-z]` (which a GraphQL name cannot contain, so only a name that
 * did not come from a parsed document has them) become `?`, so a name cannot add or split log lines, and a name over
 * `maxLength` characters is cut and ends with `...`.
 */
function loggableName(name: string, maxLength: number): string {
    const safe = name.replaceAll(/\W/g, '?');
    return safe.length > maxLength ? `${safe.slice(0, maxLength)}...` : safe;
}

/** Every method of the logger; typed as a record so a new method must be listed here. */
const LEVELS: Record<keyof Logger, true> = { error: true, warn: true, info: true, debug: true };

/**
 * Operation middleware that logs one line per operation once it is done (deferred and streamed parts included), also
 * when the operation fails before its first part: `[GraphQL] query ProductPage 84ms`, with the number of errors the
 * operation produced (those of `@defer` and `@stream` parts and of an abort or deadline included) and the number of
 * upstream calls (`upstreamCalls`).
 *
 * The name is cut at `maxNameLength` characters (ending in `...`; the storefront sets it with
 * `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` in `config.server.ts`), and anything but letters, digits and `_` in it is
 * logged as `?`. Variables and the document are never logged. `level` picks the logger method, for example
 * `{ level: 'debug' }` to keep the line out of production logs. It is part of `DEFAULT_OPERATION_MIDDLEWARE`; list it
 * in `middleware.operation` when you replace that default.
 *
 * @throws {RangeError} when `level` is not a method of the logger, or `maxNameLength` is not a positive integer
 */
export function createOperationLogging({
    level = 'info',
    maxNameLength = 64,
}: OperationLoggingOptions = {}): GraphqlOperationMiddleware {
    if (!Object.hasOwn(LEVELS, level)) {
        throw new RangeError(`createOperationLogging: level must be one of ${Object.keys(LEVELS).join(', ')}`);
    }
    if (!Number.isInteger(maxNameLength) || maxNameLength < 1) {
        throw new RangeError('createOperationLogging: maxNameLength must be a positive integer');
    }
    return (event, next) => {
        const { operation, context } = event;
        void operation.done.then(() => {
            const ms = Math.round(performance.now() - operation.startedAt);
            context.logger[level](
                `[GraphQL] ${operation.type} ${operation.name === undefined ? '(anonymous)' : loggableName(operation.name, maxNameLength)} ${ms}ms`,
                {
                    errors: operation.errors.length,
                    upstreamCalls: context.upstream.calls(),
                }
            );
        });
        return next();
    };
}
