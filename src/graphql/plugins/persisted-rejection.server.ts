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
 * Makes the rejections of the persisted-operations plugin visible. It refuses a request before any operation exists, so
 * neither the operation log line nor the operation span can report it: a client that sends an id the server does not
 * know, no id, or an id together with a document gets an error and nobody sees it.
 */
import { getPlatformTracer } from '@salesforce/storefront-next-runtime/otel';
import type { Plugin } from 'graphql-yoga';
import { getGraphqlLogger } from '@/graphql/logger.server';
import type { GraphqlServerContext } from '@/graphql/types';
import { auditRejection } from './rejection.server';

/** The `extensions.code` values the persisted-operations plugin answers with. */
const REJECTION_CODES: ReadonlySet<string> = new Set([
    'PERSISTED_QUERY_NOT_IN_LIST',
    'PERSISTED_QUERY_ID_REQUIRED',
    'CANNOT_SEND_PQ_ID_AND_BODY',
]);

const SPAN_NAME = 'sfnext.graphql.rejection';

/** The rejection code in `result`, if it is the answer to a refused persisted operation. */
function rejectionCode(result: unknown): string | undefined {
    if (typeof result !== 'object' || result === null || !('errors' in result) || !Array.isArray(result.errors)) {
        return undefined;
    }
    for (const error of result.errors as { extensions?: { code?: unknown } }[]) {
        const code = error.extensions?.code;
        if (typeof code === 'string' && REJECTION_CODES.has(code)) return code;
    }
    return undefined;
}

/**
 * A Yoga plugin that writes the audit record (a `request rejected` `warn` line, see `auditRejection`, with `code`) for each persisted-operation
 * rejection and, while tracing is on, a short `sfnext.graphql.rejection` span carrying the code. List it after the
 * persisted-operations plugin; it reads the result the plugin produced, so it needs no knowledge of the plugin's inner
 * checks.
 */
export function createPersistedRejectionLogging(): Plugin<Record<string, unknown>, GraphqlServerContext> {
    return {
        onResultProcess({ result, serverContext }) {
            const code = rejectionCode(result);
            if (code === undefined) return;
            // The request is refused before it is authenticated, so the actor is the bare client.
            auditRejection(getGraphqlLogger(serverContext.routerContext), { actor: 'client', code });
            const span = getPlatformTracer()?.startSpan(SPAN_NAME);
            span?.setAttributes({ 'sfnext.graphql.outcome': 'rejected', 'sfnext.graphql.error_codes': [code] });
            span?.end();
        },
    };
}
