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
/** Routes Yoga's own log lines (masked errors, internal warnings) through the request logger. */
import { type Attributes, Logger as HiveLogger, type LogLevel, type LogWriter } from '@graphql-hive/logger';
import type { Plugin } from 'graphql-yoga';
import { getGraphqlLogger, withGraphqlPrefix } from '@/graphql/logger.server';
import type { GraphqlServerContext } from '@/graphql/types';
import { createLogger, type Logger, resolveLevel } from '@/lib/logger';

/**
 * The level Yoga logs at, read on every line so a change of the application's level applies at once: `debug` while the
 * application logs at `debug`, `warn` otherwise. Yoga's `info` line per request ("Request processed") is left out
 * because the operation's own line (see `createOperationLogging`) carries the same facts and more.
 */
export const yogaLevel = (): LogLevel => (resolveLevel() === 'debug' ? 'debug' : 'warn');

const asMetadata = (attrs: Attributes | null | undefined): Record<string, unknown> =>
    Array.isArray(attrs) ? { values: attrs } : { ...attrs };

/**
 * A Hive log writer that hands each line of Yoga to the application logger returned by `getTarget`: `trace` becomes
 * `debug`, a line without a message is called `yoga <level>`, and the attributes become
 * the metadata, so the logger serializes an `Error` among them like any other. `getTarget` returns the GraphQL logger,
 * which gives the message its layout.
 */
export function createYogaWriter(getTarget: () => Logger): LogWriter {
    return {
        write(level, attrs, message) {
            getTarget()[level === 'trace' ? 'debug' : level](message ?? `yoga ${level}`, asMetadata(attrs));
        },
    };
}

/**
 * The `logging` option and the plugin that put Yoga's log lines on the application's logger. `logging` serves the lines
 * written outside a request, through `createLogger()`. `plugin` binds the logger of each request (with the bindings
 * the request logger carries, such as the correlation ID, plus the `requestId` Yoga adds) from the start of the
 * request on, so a masked resolver error reaches the log with them.
 */
export function createYogaLogging(): {
    logging: HiveLogger;
    plugin: Plugin<Record<string, unknown>, GraphqlServerContext>;
} {
    return {
        logging: new HiveLogger({
            level: yogaLevel,
            writers: [createYogaWriter(() => withGraphqlPrefix(createLogger()))],
        }),
        plugin: {
            onRequest({ serverContext }) {
                const requestLogger = getGraphqlLogger(serverContext.routerContext);
                serverContext.log = new HiveLogger({
                    level: yogaLevel,
                    writers: [createYogaWriter(() => requestLogger)],
                    attrs: serverContext.log.attrs,
                });
            },
        },
    };
}
