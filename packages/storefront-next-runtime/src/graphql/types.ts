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
 * Shared types of the GraphQL kernel: the per-request operation context, the engine contract and the loader data shapes.
 */
import type {
    DocumentNode,
    ExecutionArgs,
    ExecutionResult,
    ExperimentalIncrementalExecutionResults,
    GraphQLError,
    GraphQLResolveInfo,
    GraphQLSchema,
    OperationTypeNode,
    SubsequentIncrementalExecutionResult,
    ValidationRule,
} from 'graphql';

/**
 * What every resolver receives: the caller's services plus a credential-free request and the cancellation signal. The
 * caller builds it; the engine reads only `signal` and `abort`.
 */
export type OperationContext<TServices> = TServices & {
    /** The incoming request without its `Cookie` and `Authorization` headers and without a body. */
    request: Request;
    /** Aborts when the incoming request aborts, the deadline passes or {@link OperationContext.abort} is called. */
    signal: AbortSignal;
    /** Aborts `signal` with `reason`. */
    abort: (reason?: unknown) => void;
};

/** One per executed operation, shared by every event of that operation. Values are live: they are read at access time. */
export interface OperationHandle {
    /** The operation's name, if it has one. */
    readonly name: string | undefined;
    readonly type: OperationTypeNode;
    /** `performance.now()` when the operation started: the baseline for every duration. */
    readonly startedAt: number;
    /**
     * Settles, never rejecting, once the operation is finished: right away for a plain result, after the last part for
     * `@defer` / `@stream`, and on error or abort. Await it to hold something (a lock) until all parts are delivered.
     */
    readonly done: Promise<void>;
    /**
     * The errors execution produced so far, whatever middleware is installed: those of the initial part, of every `@defer` /
     * `@stream` part delivered since, and of a failed or aborted run. Complete once {@link OperationHandle.done} settles.
     * They are the errors as they occurred, before any masking, and not what an operation middleware that rewrites the
     * result returns to the client; a request's own abort is not recorded.
     */
    readonly errors: readonly GraphQLError[];
    /** Resolver calls so far. */
    readonly fieldCount: number;
    /** The context's signal: it aborts with the request, at the deadline and on {@link OperationHandle.abort}. */
    readonly signal: AbortSignal;
    /** Ends the whole operation: aborts `signal` and stops execution. */
    abort(reason?: unknown): void;
}

/** An operation about to execute. */
export interface OperationEvent<TContext = unknown> {
    operation: OperationHandle;
    document: DocumentNode;
    /** The variable values of the request. They can carry personal data: do not log or forward them as they are. */
    variables: Readonly<Record<string, unknown>> | undefined;
    context: TContext;
}

/** A field resolver about to run. */
export interface FieldEvent<TContext = unknown> {
    operation: OperationHandle;
    /** `Type.field`. */
    coordinate: string;
    /** The response path of the field, list indexes included. */
    path: GraphQLResolveInfo['path'];
    /** Field nesting depth: 1 for a root field. List indexes do not count. */
    depth: number;
    /** Order of this resolver call within the request, starting at 1. Counts every field, not only root fields. */
    sequence: number;
    /** `performance.now()` when this resolver call started; `startedAt - operation.startedAt` is its offset. */
    startedAt: number;
    /**
     * The field's coerced arguments: variables resolved and defaults applied; `{}` for a field without arguments. They can
     * carry personal data (emails, addresses, credentials): do not log or forward them as they are.
     */
    args: Readonly<Record<string, unknown>>;
    /** The value of the parent field's resolver; `undefined` for a root field. It can carry personal data. */
    source: unknown;
    /**
     * The resolver's `GraphQLResolveInfo`: return type, field nodes and their directives, fragments, variable values. The
     * variable values are the client's input and can carry personal data: do not log or forward them as they are.
     */
    info: GraphQLResolveInfo;
    context: TContext;
}

/**
 * Wraps the execution of an operation. `next()` resolves with the initial result: for `@defer` / `@stream` the later
 * parts are still pending. A middleware may return a result without calling `next`, or throw. A thrown `GraphQLError`
 * becomes the result `{ errors: [error] }`.
 */
export type OperationMiddleware<TContext = unknown> = (
    event: OperationEvent<TContext>,
    next: () => Promise<ExecutionResult | IncrementalResults>
) => Promise<ExecutionResult | IncrementalResults>;

/**
 * Wraps one field resolver call. `next()` returns the resolver's value unchanged (a value or a Promise), and so does the
 * middleware. Throwing fails only that field.
 */
export type FieldMiddleware<TContext = unknown> = (event: FieldEvent<TContext>, next: () => unknown) => unknown;

export interface EngineOptions<TServices = unknown> {
    schema: GraphQLSchema;
    /**
     * Validation rules applied in addition to the specified rules. Every adapter applies the same rules: the
     * in-process adapter validates through `engine.validate`, the HTTP adapter passes `engine.rules` to its server's
     * own validation.
     */
    rules?: readonly ValidationRule[];
    /**
     * Middleware per level; the first of a list is the outermost. Field middleware instruments the schema, so without it
     * resolvers run untouched.
     */
    middleware?: {
        operation?: readonly OperationMiddleware<OperationContext<TServices>>[];
        field?: readonly FieldMiddleware<OperationContext<TServices>>[];
    };
}

export type IncrementalResults = ExperimentalIncrementalExecutionResults;

export type ExecuteArgs<TServices> = Omit<ExecutionArgs, 'contextValue' | 'abortSignal'> & {
    contextValue: OperationContext<TServices>;
};

export interface Engine<TServices> {
    schema: GraphQLSchema;
    /** The validation rules applied in addition to the specified rules. */
    rules: readonly ValidationRule[];
    validate(document: DocumentNode): readonly GraphQLError[];
    /** graphql-js incremental execution bound to the context's signal. */
    executeIncrementally(args: ExecuteArgs<TServices>): Promise<ExecutionResult | IncrementalResults>;
    /** Like `executeIncrementally`, with incremental results as one async iterable (the shape HTTP servers consume). */
    execute(
        args: ExecuteArgs<TServices>
    ): Promise<ExecutionResult | AsyncGenerator<ExecutionResult | SubsequentIncrementalExecutionResult, void, void>>;
}

/** One fragment payload, keyed by its @defer label in the deferred tree. */
export type Deferred<T> = Promise<T>;

/**
 * A `@stream` list: the items delivered so far and a Promise for the rest. `next` resolves with the following chunk and
 * with `null` at the end. Under the `'throw'` error policy, an error in a chunk fails the stream at that chunk: the
 * `next` that would have delivered it rejects, its items and every later chunk are dropped, and the chunks read before
 * stay valid. Under `'return'` the chunk is delivered as is and the errors are collected in `completed`.
 */
export interface Streamed<T> {
    items: T[];
    next: Promise<Streamed<T> | null>;
}

/**
 * A document carrying the initial data, variables and separate asynchronous result tree. The required brand
 * keeps HTTP client documents and untyped documents out of the in-process executor.
 */
export interface InProcessDocument<TData, TVariables, TDeferred = Record<string, never>> extends DocumentNode {
    __inProcessType: (variables: TVariables) => TData;
    __deferredType: TDeferred;
}

/** The result type of an `InProcessDocument`. */
export type InProcessResultOf<T> = T extends InProcessDocument<infer TData, never, unknown> ? TData : never;

/** The separate fragment and stream tree of a generated document. */
export type InProcessDeferredOf<T> = T extends InProcessDocument<unknown, never, infer D> ? D : never;

/** The variables type of an `InProcessDocument`. */
export type InProcessVariablesOf<T> =
    T extends InProcessDocument<unknown, infer TVariables, unknown> ? TVariables : never;

/** How an in-process operation treats GraphQL errors. */
export type ErrorPolicy = 'throw' | 'return';

export type InProcessOperation<
    TData,
    TVariables,
    TPolicy extends ErrorPolicy = 'throw',
    TDeferred = Record<string, never>,
> = {
    query: InProcessDocument<TData, TVariables, TDeferred>;
    operationName?: string;
    /** `'throw'` (default) throws or rejects on GraphQL errors; `'return'` collects them in `errors` / `completed`. */
    errorPolicy?: TPolicy;
} & (Record<string, never> extends TVariables ? { variables?: TVariables } : { variables: TVariables });

export interface InProcessResult<TData, TPolicy extends ErrorPolicy = 'throw', TDeferred = Record<string, never>> {
    /**
     * Plain initial data. Deferred deliveries never mutate this snapshot. Under `'return'` it is `null` when an error nulls the whole result (a failed non-null root
     * field, an invalid document), nullable fields hold `null` for errors.
     */
    data: TPolicy extends 'return' ? TData | null : TData;
    /** Response paths leading to fragment promises by label and streamed lists by field name. */
    deferred: TPolicy extends 'return' ? TDeferred | null : TDeferred;
    /** Errors of the initial part (policy `'return'` only). */
    errors?: ReadonlyArray<GraphQLError>;
    /**
     * Resolves once the delivery ended with the errors of all parts under `'return'`. Under `'throw'` it holds the errors
     * that rejected no promise (those of a deferred fragment whose fields are all delivered elsewhere, and those of the
     * chunks of a stream after the one that failed it) and is empty when every error rejected one. Never rejects.
     * Under either policy an abort rejects every pending `Deferred` and `Streamed.next`. The errors in `completed` are
     * the engine's raw `GraphQLError`s, not passed through `toThrown`: do not return them to the client as they are.
     */
    completed: Promise<ReadonlyArray<GraphQLError>>;
}

export interface InProcessExecutorOptions<THost, TServices> {
    /**
     * Builds the operation context of a page request. Its `request` must carry no credentials and its `signal` must
     * end with the page request.
     */
    createContext: (args: InProcessArgs<THost>) => OperationContext<TServices>;
    /** Converts GraphQL errors into the error a loader handles. Default: the first error. */
    toThrown?: (errors: ReadonlyArray<GraphQLError>) => Error;
}

/** The executor `createInProcessExecutor` returns, over any engine: `execute({ request, context }, { query, variables })`. */
export type InProcessExecutor<THost> = <
    TData,
    TVariables,
    TPolicy extends ErrorPolicy = 'throw',
    TDeferred = Record<string, never>,
>(
    args: InProcessArgs<THost>,
    operation: InProcessOperation<TData, TVariables, TPolicy, TDeferred>
) => Promise<InProcessResult<TData, TPolicy, TDeferred>>;

export interface InProcessArgs<THost> {
    /** The page request. */
    request: Request;
    /** The host state the engine's services are built from (e.g. the router context). */
    context: THost;
}

/**
 * One line of a remote executor response (media type `application/x-ndjson`), in the order the executor produced it.
 * `result` carries the initial result, `next` each later part of a `@defer` / `@stream` response and `effect` a change
 * to the caller's session that the executor made while it ran (`n` its name, `p` its payload, absent for a payload-free
 * effect); the effects of a part precede that part. `fail` ends
 * the response when the executor's stream broke after it started.
 */
export type RemoteFrame =
    | { t: 'effect'; n: string; p?: unknown }
    | { t: 'result'; r: object }
    | { t: 'next'; r: object }
    | { t: 'fail'; m: string };

/**
 * The arguments that follow the name of an effect: its payload, or nothing when the effect is declared with `void`.
 * `TEffects` maps each effect name to the type of its payload.
 */
export type EffectArgs<TEffects, K extends keyof TEffects> = [TEffects[K]] extends [void]
    ? [payload?: undefined]
    : [payload: TEffects[K]];

/** Reports one effect of an operation by name; what the executor calls where the caller has to react. */
export type EffectEmitter<TEffects> = <K extends keyof TEffects & string>(
    name: K,
    ...payload: EffectArgs<TEffects, K>
) => void;

/** How a caller applies each effect of `TEffects` to its own session; one handler per effect. */
export type EffectHandlers<TEffects, TContext> = {
    [K in keyof TEffects & string]: (context: TContext, payload: TEffects[K]) => void | Promise<void>;
};
