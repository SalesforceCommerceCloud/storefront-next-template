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
 * The Yoga plugin that runs the engine: applies its validation rules (plus a rejection of schema introspection
 * unless it is turned on), executes through `engine.execute` and ends the operation when its signal aborts. Errors that travel in
 * the later parts of a `@defer` / `@stream` response are masked here, since Yoga masks only the first result.
 */
import type { Engine } from '@salesforce/storefront-next-runtime/graphql';
import {
    NoSchemaIntrospectionCustomRule,
    type ExecutionResult,
    type GraphQLError,
    type SubsequentIncrementalExecutionResult,
} from 'graphql';
import { maskError, type Plugin } from 'graphql-yoga';
import type { GraphqlContext, GraphqlServices } from '@/graphql/context/types';
import { isDeadlineExceeded } from '@/graphql/middleware/limits.server';

const MASKED_MESSAGE = 'Unexpected error.';

/** The result that stands for an operation whose deadline passed (see `createOperationDeadline`); null for any other abort. */
const deadlineResult = (signal: AbortSignal) =>
    signal.aborted && isDeadlineExceeded(signal.reason) ? { errors: [signal.reason] } : null;

const closeStream = (stream: AsyncIterator<unknown>) => {
    void Promise.resolve(stream.return?.()).catch(() => undefined);
};

/**
 * Settles with `work`, or as soon as `signal` aborts, even if the work ignores the signal: the deadline's result, or
 * the abort reason for any other abort. A stream that arrives after the abort is closed.
 */
function untilAborted<T extends object>(
    work: Promise<T>,
    signal: AbortSignal
): Promise<T | NonNullable<ReturnType<typeof deadlineResult>>> {
    return new Promise((resolve, reject) => {
        let aborted = false;
        const onAbort = () => {
            aborted = true;
            const deadline = deadlineResult(signal);
            if (deadline) resolve(deadline);
            else reject(signal.reason);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
        work.then(
            (value) => {
                if (!aborted) resolve(value);
                else if (Symbol.asyncIterator in value) closeStream(value as unknown as AsyncIterator<unknown>);
            },
            (error: unknown) => {
                if (!aborted) reject(error);
            }
        ).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

/**
 * Yoga masks the `errors` of each delivered result; errors that travel inside `incremental` and `completed` entries of
 * later parts are masked here. A later part that fails because the request deadline passed ends the stream with a
 * `DEADLINE_EXCEEDED` error part.
 */
async function* maskLaterParts(
    parts: AsyncIterable<ExecutionResult | SubsequentIncrementalExecutionResult>,
    signal: AbortSignal
) {
    const mask = (errors: ReadonlyArray<GraphQLError> | undefined) =>
        errors && { errors: errors.map((error) => maskError(error, MASKED_MESSAGE)) };
    try {
        for await (const part of parts) {
            yield {
                ...part,
                ...('incremental' in part &&
                    part.incremental && {
                        incremental: part.incremental.map((entry) => ({ ...entry, ...mask(entry.errors) })),
                    }),
                ...('completed' in part &&
                    part.completed && {
                        completed: part.completed.map((entry) => ({ ...entry, ...mask(entry.errors) })),
                    }),
            };
        }
    } catch (error) {
        const deadline = deadlineResult(signal);
        if (!deadline) throw error;
        yield { ...deadline, hasNext: false };
    }
}

/** Options of `createEnginePlugin`. */
interface EnginePluginOptions {
    /** Allow `__schema` and `__type`; when false, validation rejects them (`__typename` stays allowed). */
    introspection: boolean;
    /** The most tokens the parser reads from one document; a larger document fails with a syntax error before validation. */
    maxLexicalTokens: number;
    /** The most characters (UTF-16 code units) the parser reads from one document; a longer document fails with a syntax error before validation. */
    maxSourceLength: number;
}

/**
 * @param engine - the engine whose rules and `execute` the plugin applies
 * @param options - introspection and the parser limits
 */
export function createEnginePlugin(engine: Engine<GraphqlServices>, options: EnginePluginOptions): Plugin {
    const { introspection, maxLexicalTokens, maxSourceLength } = options;
    return {
        onParse: ({ parseFn, setParseFn }) =>
            setParseFn((source, parseOptions) =>
                parseFn(source, { ...parseOptions, maxLexicalTokens, maxSourceLength })
            ),
        onValidate: ({ addValidationRule }) => {
            engine.rules.forEach(addValidationRule);
            if (!introspection) addValidationRule(NoSchemaIntrospectionCustomRule);
        },
        onExecute: ({ setExecuteFn }) =>
            setExecuteFn((async (args: Parameters<typeof engine.execute>[0]) => {
                const { signal } = args.contextValue as unknown as GraphqlContext;
                const delivery = await untilAborted(engine.execute(args), signal);
                return Symbol.asyncIterator in delivery ? maskLaterParts(delivery, signal) : delivery;
            }) as never),
    };
}
