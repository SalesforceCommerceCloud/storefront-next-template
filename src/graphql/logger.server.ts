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
import { getLogger } from '@/lib/logger.server';

/** The prefix every message of the GraphQL layer starts with, so its lines can be found and filtered by it. */
const PREFIX = '[GraphQL]';

const LEVELS = ['error', 'warn', 'info', 'debug'] as const;

/**
 * The logger of the GraphQL layer: `logger` with the GraphQL prefix in front of every message. The layout of a GraphQL
 * log message is decided here and nowhere else, so code of the layer logs the bare message and its metadata. Reach
 * for it through `context.logger` in a resolver or an operation middleware, through `getGraphqlLogger` elsewhere.
 */
export function withGraphqlPrefix(logger: Logger): Logger {
    const prefixed = (level: (typeof LEVELS)[number]): Logger[typeof level] => {
        return (message, ...rest) => logger[level](`${PREFIX} ${message}`, ...rest);
    };
    return { error: prefixed('error'), warn: prefixed('warn'), info: prefixed('info'), debug: prefixed('debug') };
}

/** The GraphQL logger of a request: the request logger (correlation ID and the other bindings included), prefixed. */
export function getGraphqlLogger(routerContext: Parameters<typeof getLogger>[0]): Logger {
    return withGraphqlPrefix(getLogger(routerContext));
}
