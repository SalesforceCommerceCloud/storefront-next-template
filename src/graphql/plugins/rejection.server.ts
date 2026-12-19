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

/** The result a Yoga guard plugin stops an operation with, and the audit record of the stop. */
import { GraphQLError } from 'graphql';
import type { GraphqlContext } from '@/graphql/context/types';
import type { Logger } from '@/lib/logger';

/**
 * Records a refused request in the repo's audit format (see `auditTransfer` in `schema/extensions/cart.server.ts`) as a
 * `warn` line, so it is visible at the production default log level. `actor` is a role (how the request
 * authenticates, or `client` when it is refused before that is known), never an identifier or a value the client sent:
 * the correlation ID and client IP come from the request logger's bindings.
 */
export function auditRejection(logger: Logger, entry: { actor: string; code: string; status?: number }): void {
    logger.warn('request rejected', {
        category: 'graphql-audit',
        action: 'submit-operation',
        target: 'graphql-endpoint',
        outcome: 'denied',
        timestamp: new Date().toISOString(),
        ...entry,
    });
}

/**
 * Builds the result a guard hands to `setResultAndStopExecution`: one `GraphQLError` with `code` in its extensions and
 * `status` as the HTTP status of the response, and writes the audit record of the rejection (see {@link auditRejection}).
 * Nothing from the request is logged: the origin and content type a guard refuses come from the client.
 */
export function rejectOperation(
    { logger, authentication }: Pick<GraphqlContext, 'logger' | 'authentication'>,
    code: string,
    message: string,
    status: number
) {
    auditRejection(logger, { actor: authentication.type, code, status });
    return { errors: [new GraphQLError(message, { extensions: { code, http: { status } } })] };
}
