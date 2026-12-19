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
    type ExecutionArgs,
    type ExecutionResult,
    type GraphQLError,
    type SubsequentIncrementalExecutionResult,
    type ValidationOptions,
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

/**
 * Options of `createEnginePlugin`. The error settings take the types of the graphql-js options they are passed to:
 * `ValidationOptions` for validation and `ExecutionArgs` for execution.
 */
interface EnginePluginOptions {
    /** Allow `__schema` and `__type`; when false, validation rejects them (`__typename` stays allowed). */
    introspection: boolean;
    /** The most tokens the parser reads from one document; a larger document fails with a syntax error before validation. */
    maxLexicalTokens: number;
    /** The most characters (UTF-16 code units) the parser reads from one document; a longer document fails with a syntax error before validation. */
    maxSourceLength: number;
    /**
     * Omit the "Did you mean ..." suggestions from validation and variable errors, which would otherwise reveal field,
     * argument and type names the schema does not expose to the client. Defaults to true; pass false only where the
     * names help the reader, as in the GraphiQL explorer.
     */
    hideSuggestions?: ValidationOptions['hideSuggestions'];
    /**
     * The most errors one document's validation reports. Validation stops there and adds one "Too many validation
     * errors" error, so a response holds at most `maxErrors + 1`. Unset, graphql-js stops at 100.
     */
    maxErrors?: ValidationOptions['maxErrors'];
    /**
     * The most errors one operation's variable coercion reports; coercion then stops with an "error limit reached"
     * error. Unset, graphql-js stops at 50.
     */
    maxCoercionErrors?: NonNullable<ExecutionArgs['options']>['maxCoercionErrors'];
}

/**
 * @param engine - the engine whose rules and `execute` the plugin applies
 * @param options - introspection, the parser limits and the error settings
 */
export function createEnginePlugin(engine: Engine<GraphqlServices>, options: EnginePluginOptions): Plugin {
    const { introspection, maxLexicalTokens, maxSourceLength, maxErrors, maxCoercionErrors } = options;
    const hideSuggestions = options.hideSuggestions ?? true;
    const validationOptions: ValidationOptions = { hideSuggestions, maxErrors };
    const executionOptions: Pick<ExecutionArgs, 'hideSuggestions' | 'options'> = {
        ...(hideSuggestions && { hideSuggestions }),
        ...(maxCoercionErrors !== undefined && { options: { maxCoercionErrors } }),
    };
    return {
        onParse: ({ parseFn, setParseFn }) =>
            setParseFn((source, parseOptions) =>
                parseFn(source, { ...parseOptions, maxLexicalTokens, maxSourceLength })
            ),
        onValidate: ({ addValidationRule, validateFn, setValidationFn }) => {
            engine.rules.forEach(addValidationRule);
            if (!introspection) addValidationRule(NoSchemaIntrospectionCustomRule);
            if (hideSuggestions || maxErrors !== undefined) {
                setValidationFn((schema, document, rules) => validateFn(schema, document, rules, validationOptions));
            }
        },
        onExecute: ({ setExecuteFn }) =>
            setExecuteFn((async (args: Parameters<typeof engine.execute>[0]) => {
                const { signal } = args.contextValue as unknown as GraphqlContext;
                const delivery = await untilAborted(engine.execute({ ...args, ...executionOptions }), signal);
                return Symbol.asyncIterator in delivery ? maskLaterParts(delivery, signal) : delivery;
            }) as never),
    };
}
