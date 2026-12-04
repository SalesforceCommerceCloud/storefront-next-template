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

/** Every method of the logger; typed as a record so a new method must be listed here. */
const LEVELS: Record<keyof Logger, true> = { error: true, warn: true, info: true, debug: true };

/**
 * Operation middleware that logs one line per operation once it is done (deferred and streamed parts included), also
 * when the operation fails before its first part: `[GraphQL] query ProductPage 84ms`, with the number of errors the
 * operation produced (those of `@defer` and `@stream` parts and of an abort or deadline included) and the number of
 * upstream calls (`upstreamCalls`).
 *
 * Variables and the document are never logged. `level` picks the logger method, for example `{ level: 'debug' }` to keep
 * the line out of production logs. It is part of `DEFAULT_OPERATION_MIDDLEWARE`; list it in `middleware.operation` when
 * you replace that default.
 *
 * @throws {RangeError} when `level` is not a method of the logger
 */
export function createOperationLogging({ level = 'info' }: OperationLoggingOptions = {}): GraphqlOperationMiddleware {
    if (!Object.hasOwn(LEVELS, level)) {
        throw new RangeError(`createOperationLogging: level must be one of ${Object.keys(LEVELS).join(', ')}`);
    }
    return (event, next) => {
        const { operation, context } = event;
        void operation.done.then(() => {
            const ms = Math.round(performance.now() - operation.startedAt);
            context.logger[level](`[GraphQL] ${operation.type} ${operation.name ?? '(anonymous)'} ${ms}ms`, {
                errors: operation.errors.length,
                upstreamCalls: context.upstream.calls(),
            });
        });
        return next();
    };
}
