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
 * The execution engine shared by the HTTP and the in-process adapters: validation with optional extra rules, operation
 * and field middleware, and incremental execution with `@defer` / `@stream` on graphql-js `experimentalExecuteIncrementally`.
 * The caller builds the operation context; the engine reads only its `signal` and `abort`.
 */
import {
    experimentalExecuteIncrementally,
    getOperationAST,
    GraphQLError,
    specifiedRules,
    validate,
    type SubsequentIncrementalExecutionResult,
} from 'graphql';
import { compose, instrumentSchema } from './instrument';
import { assertNoSubscriptions } from './assert';
import { beginOperation } from './operation';
import type { Engine, EngineOptions, ExecuteArgs, IncrementalResults, OperationEvent } from './types';

/** One stream of all parts. Closing it after the initial part also closes the later parts, which stops their work. */
async function* asStream(results: IncrementalResults) {
    try {
        yield results.initialResult;
        yield* results.subsequentResults;
    } finally {
        await results.subsequentResults.return();
    }
}

/**
 * Passes the parts through and finishes the operation when the stream ends, fails or is closed. `observe` sees every part,
 * `fail` the error of a stream that fails. Written out instead of as a generator because closing a generator that never
 * started would skip its `finally`.
 */
function finishing<T>(
    parts: AsyncGenerator<T, void, void>,
    { finish, observe, fail }: { finish: () => void; observe: (part: T) => void; fail: (error: unknown) => void }
): AsyncGenerator<T, void, void> {
    const ended = (step: IteratorResult<T, void>) => step.done === true;
    const settle = (step: Promise<IteratorResult<T, void>>, ends: (value: IteratorResult<T, void>) => boolean) =>
        step.then(
            (value) => {
                if (!value.done) observe(value.value);
                if (ends(value)) finish();
                return value;
            },
            (error: unknown) => {
                fail(error);
                finish();
                throw error;
            }
        );
    return {
        next: () => settle(parts.next(), ended),
        return: (value) => settle(parts.return(value), () => true),
        throw: (error) => settle(parts.throw(error), ended),
        [Symbol.asyncIterator]() {
            return this;
        },
        [Symbol.asyncDispose]: () => settle(parts.return(undefined), () => true).then(() => undefined),
    };
}

/** The errors a later part carries: those of its deferred fragments and streamed items, and of its completed groups. */
function errorsOfPart(part: SubsequentIncrementalExecutionResult): readonly GraphQLError[] {
    return [...(part.incremental ?? []), ...(part.completed ?? [])].flatMap((entry) => entry.errors ?? []);
}

/**
 * The result a failed execution stands for. A `GraphQLError` (thrown by a middleware or used as an abort reason) is the
 * result's error. Any other error is the result's error only when the operation ended itself; otherwise (the request's
 * own abort or deadline, a bug) it is rethrown unchanged. When the operation ended itself, the reason is read from the
 * signal: graphql-js rejects an aborted execution with a wrapper error that carries the reason as its cause.
 */
function toResult(error: unknown, aborted: boolean, signal: AbortSignal): { errors: GraphQLError[] } {
    const cause = aborted ? signal.reason : error;
    if (cause instanceof GraphQLError) return { errors: [cause] };
    if (!aborted) throw error;
    const original = cause instanceof Error ? cause : new Error(String(cause), { cause });
    return { errors: [new GraphQLError(original.message, { originalError: original })] };
}

/**
 * Creates the engine both adapters run operations through.
 * @throws when the schema has a subscription root type without declaring subscriptions allowed (`composeSchema`'s
 * `subscriptions` option), wherever the schema was built
 */
export function createEngine<TServices>({
    schema: baseSchema,
    rules = [],
    middleware = {},
}: EngineOptions<TServices>): Engine<TServices> {
    assertNoSubscriptions(baseSchema);
    const { operation: operationMiddleware = [], field: fieldMiddleware = [] } = middleware;
    const schema = fieldMiddleware.length ? instrumentSchema(baseSchema, fieldMiddleware) : baseSchema;
    const allRules = [...specifiedRules, ...rules];

    async function executeIncrementally(args: ExecuteArgs<TServices>) {
        const { contextValue: context, document } = args;
        const definition = getOperationAST(document, args.operationName);
        const state = beginOperation(context, definition?.name?.value, definition?.operation ?? 'query');
        const event: OperationEvent<typeof context> = {
            operation: state.handle,
            document,
            variables: args.variableValues ?? undefined,
            context,
        };
        try {
            // Errors are recorded before the middleware chain sees the result, so `operation.errors` is current after `next()`.
            const result = await compose(operationMiddleware, event, async () => {
                const executed = await experimentalExecuteIncrementally({ ...args, abortSignal: context.signal });
                state.errors.push(...(('initialResult' in executed ? executed.initialResult : executed).errors ?? []));
                return executed;
            });
            if (!('initialResult' in result)) {
                state.finish();
                return result;
            }
            return {
                initialResult: result.initialResult,
                subsequentResults: finishing(result.subsequentResults, {
                    finish: () => state.finish(),
                    observe: (part) => state.errors.push(...errorsOfPart(part)),
                    // The request's own abort or a bug is not the result's error, so it is not recorded (see `toResult`).
                    fail: (error) => {
                        try {
                            state.errors.push(...toResult(error, state.aborted, context.signal).errors);
                        } catch {
                            // Not the result's error: the stream rejects with it unchanged.
                        }
                    },
                }),
            };
        } catch (error) {
            try {
                const result = toResult(error, state.aborted, context.signal);
                state.errors.push(...result.errors);
                return result;
            } finally {
                state.finish();
            }
        }
    }

    return {
        schema,
        rules,
        validate: (document) => validate(schema, document, allRules),
        executeIncrementally,
        async execute(args) {
            const result = await executeIncrementally(args);
            return 'initialResult' in result ? asStream(result) : result;
        },
    };
}
