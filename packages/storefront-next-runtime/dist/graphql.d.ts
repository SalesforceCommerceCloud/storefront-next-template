import { DocumentNode, ExecutionArgs, ExecutionResult, ExperimentalIncrementalExecutionResults, GraphQLError, GraphQLResolveInfo, GraphQLSchema, OperationTypeNode, SubsequentIncrementalExecutionResult, ValidationRule } from "graphql";
import { IResolvers } from "@graphql-tools/utils";

//#region src/graphql/types.d.ts

/**
 * What every resolver receives: the caller's services plus a credential-free request and the cancellation signal. The
 * caller builds it; the engine reads only `signal` and `abort`.
 */
type OperationContext<TServices> = TServices & {
  /** The incoming request without its `Cookie` and `Authorization` headers and without a body. */
  request: Request;
  /** Aborts when the incoming request aborts, the deadline passes or {@link OperationContext.abort} is called. */
  signal: AbortSignal;
  /** Aborts `signal` with `reason`. */
  abort: (reason?: unknown) => void;
};
/** One per executed operation, shared by every event of that operation. Values are live: they are read at access time. */
interface OperationHandle {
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
interface OperationEvent<TContext = unknown> {
  operation: OperationHandle;
  document: DocumentNode;
  /** The variable values of the request. They can carry personal data: do not log or forward them as they are. */
  variables: Readonly<Record<string, unknown>> | undefined;
  context: TContext;
}
/** A field resolver about to run. */
interface FieldEvent<TContext = unknown> {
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
type OperationMiddleware<TContext = unknown> = (event: OperationEvent<TContext>, next: () => Promise<ExecutionResult | IncrementalResults>) => Promise<ExecutionResult | IncrementalResults>;
/**
 * Wraps one field resolver call. `next()` returns the resolver's value unchanged (a value or a Promise), and so does the
 * middleware. Throwing fails only that field.
 */
type FieldMiddleware<TContext = unknown> = (event: FieldEvent<TContext>, next: () => unknown) => unknown;
interface EngineOptions<TServices = unknown> {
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
type IncrementalResults = ExperimentalIncrementalExecutionResults;
type ExecuteArgs<TServices> = Omit<ExecutionArgs, 'contextValue' | 'abortSignal'> & {
  contextValue: OperationContext<TServices>;
};
interface Engine<TServices> {
  schema: GraphQLSchema;
  /** The validation rules applied in addition to the specified rules. */
  rules: readonly ValidationRule[];
  validate(document: DocumentNode): readonly GraphQLError[];
  /** graphql-js incremental execution bound to the context's signal. */
  executeIncrementally(args: ExecuteArgs<TServices>): Promise<ExecutionResult | IncrementalResults>;
  /** Like `executeIncrementally`, with incremental results as one async iterable (the shape HTTP servers consume). */
  execute(args: ExecuteArgs<TServices>): Promise<ExecutionResult | AsyncGenerator<ExecutionResult | SubsequentIncrementalExecutionResult, void, void>>;
}
/** One fragment payload, keyed by its @defer label in the deferred tree. */
type Deferred<T> = Promise<T>;
/**
 * A `@stream` list: the items delivered so far and a Promise for the rest. `next` resolves with the following chunk and
 * with `null` at the end. Under the `'throw'` error policy, an error in a chunk fails the stream at that chunk: the
 * `next` that would have delivered it rejects, its items and every later chunk are dropped, and the chunks read before
 * stay valid. Under `'return'` the chunk is delivered as is and the errors are collected in `completed`.
 */
interface Streamed<T> {
  items: T[];
  next: Promise<Streamed<T> | null>;
}
/**
 * A document carrying the initial data, variables and separate asynchronous result tree. The required brand
 * keeps HTTP client documents and untyped documents out of the in-process executor.
 */
interface InProcessDocument<TData$1, TVariables$1, TDeferred = Record<string, never>> extends DocumentNode {
  __inProcessType: (variables: TVariables$1) => TData$1;
  __deferredType: TDeferred;
}
/** The result type of an `InProcessDocument`. */
type InProcessResultOf<T> = T extends InProcessDocument<infer TData, never, unknown> ? TData : never;
/** The separate fragment and stream tree of a generated document. */
type InProcessDeferredOf<T> = T extends InProcessDocument<unknown, never, infer D> ? D : never;
/** The variables type of an `InProcessDocument`. */
type InProcessVariablesOf<T> = T extends InProcessDocument<unknown, infer TVariables, unknown> ? TVariables : never;
/** How an in-process operation treats GraphQL errors. */
type ErrorPolicy = 'throw' | 'return';
type InProcessOperation<TData$1, TVariables$1, TPolicy extends ErrorPolicy = 'throw', TDeferred = Record<string, never>> = {
  query: InProcessDocument<TData$1, TVariables$1, TDeferred>;
  operationName?: string;
  /** `'throw'` (default) throws or rejects on GraphQL errors; `'return'` collects them in `errors` / `completed`. */
  errorPolicy?: TPolicy;
} & (Record<string, never> extends TVariables$1 ? {
  variables?: TVariables$1;
} : {
  variables: TVariables$1;
});
interface InProcessResult<TData$1, TPolicy extends ErrorPolicy = 'throw', TDeferred = Record<string, never>> {
  /**
   * Plain initial data. Deferred deliveries never mutate this snapshot. Under `'return'` it is `null` when an error nulls the whole result (a failed non-null root
   * field, an invalid document), nullable fields hold `null` for errors.
   */
  data: TPolicy extends 'return' ? TData$1 | null : TData$1;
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
interface InProcessExecutorOptions<THost, TServices> {
  /**
   * Builds the operation context of a page request. Its `request` must carry no credentials and its `signal` must
   * end with the page request.
   */
  createContext: (args: InProcessArgs<THost>) => OperationContext<TServices>;
  /** Converts GraphQL errors into the error a loader handles. Default: the first error. */
  toThrown?: (errors: ReadonlyArray<GraphQLError>) => Error;
}
/** The executor `createInProcessExecutor` returns, over any engine: `execute({ request, context }, { query, variables })`. */
type InProcessExecutor<THost> = <TData$1, TVariables$1, TPolicy extends ErrorPolicy = 'throw', TDeferred = Record<string, never>>(args: InProcessArgs<THost>, operation: InProcessOperation<TData$1, TVariables$1, TPolicy, TDeferred>) => Promise<InProcessResult<TData$1, TPolicy, TDeferred>>;
interface InProcessArgs<THost> {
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
type RemoteFrame = {
  t: 'effect';
  n: string;
  p?: unknown;
} | {
  t: 'result';
  r: object;
} | {
  t: 'next';
  r: object;
} | {
  t: 'fail';
  m: string;
};
/**
 * The arguments that follow the name of an effect: its payload, or nothing when the effect is declared with `void`.
 * `TEffects` maps each effect name to the type of its payload.
 */
type EffectArgs<TEffects, K$1 extends keyof TEffects> = [TEffects[K$1]] extends [void] ? [payload?: undefined] : [payload: TEffects[K$1]];
/** Reports one effect of an operation by name; what the executor calls where the caller has to react. */
type EffectEmitter<TEffects> = <K$1 extends keyof TEffects & string>(name: K$1, ...payload: EffectArgs<TEffects, K$1>) => void;
/** How a caller applies each effect of `TEffects` to its own session; one handler per effect. */
type EffectHandlers<TEffects, TContext> = { [K in keyof TEffects & string]: (context: TContext, payload: TEffects[K]) => void | Promise<void> };
//#endregion
//#region src/graphql/engine.d.ts
/**
 * Creates the engine both adapters run operations through.
 * @throws when the schema has a subscription root type without declaring subscriptions allowed (`composeSchema`'s
 * `subscriptions` option), wherever the schema was built
 */
declare function createEngine<TServices>({
  schema: baseSchema,
  rules,
  middleware
}: EngineOptions<TServices>): Engine<TServices>;
//#endregion
//#region src/graphql/in-process.d.ts
/** Creates the executor loaders and actions call: `execute({ request, context }, { query, variables })`. */
declare function createInProcessExecutor<THost, TServices>(engine: Engine<TServices>, options: InProcessExecutorOptions<THost, TServices>): InProcessExecutor<THost>;
//#endregion
//#region src/graphql/remote-engine.d.ts
/** An HTTP endpoint and the transport authorized to reach it for this operation. */
interface RemoteConnection {
  url: URL;
  fetch: typeof globalThis.fetch;
}
/** Resolve a logical service using the calling request's platform bindings. */
type RemoteConnectionResolver = (target: URL) => RemoteConnection | Promise<RemoteConnection>;
/** What the executor needs of the caller's session for one operation. */
interface RemoteRequest {
  /** Request headers: credentials and request context. */
  headers?: HeadersInit;
  /** Session state the executor cannot read from the headers; sent as the request's `extensions.state`. */
  state?: unknown;
  /** Required for service:// targets. Direct HTTP(S) endpoints use the normal fetch options. */
  resolveConnection?: RemoteConnectionResolver;
  /** The transport for this operation, e.g. a service binding the request's environment provides; overrides `fetch` of the engine. */
  fetch?: typeof globalThis.fetch;
}
interface RemoteEngineOptions<TServices, TEffects> {
  /** The schema contract of the executor's project (built from its `schema.graphql`); documents are validated against it before they are sent. */
  schema: GraphQLSchema;
  /** An HTTP(S) endpoint or a logical target such as `service://graphql-engine/api/graphql-remote`. */
  url: string | URL;
  /** The transport. Defaults to `globalThis.fetch` (read at call time); pass a service binding's `fetch` to skip the public network. */
  fetch?: typeof globalThis.fetch;
  /**
   * What the executor needs of the caller's session for this operation: the request headers (credentials, context)
   * and the `state` it cannot read from them. The state travels in the request's `extensions.state`.
   */
  request: (context: OperationContext<TServices>) => RemoteRequest | Promise<RemoteRequest>;
  /**
   * How each effect of the executor is applied by the caller, before the result it belongs to is
   * returned. An effect without a handler (an executor newer than this project) fails the operation.
   */
  effects: EffectHandlers<TEffects, OperationContext<TServices>>;
  /** Validation rules applied in addition to the specified rules. */
  rules?: readonly ValidationRule[];
}
/** The executor refused an operation or answered something that is not a result, for example with `401 token_expired`. */
declare class RemoteExecutorError extends Error {
  /** HTTP status of the answer. */
  readonly status: number;
  /** The `error` code of the answer body, when it has one. */
  readonly code?: string | undefined;
  constructor(/** HTTP status of the answer. */
  status: number, /** The `error` code of the answer body, when it has one. */
  code?: string | undefined);
}
/**
 * An {@link Engine} that sends the operation to an executor endpoint instead of running resolvers. It keeps the schema,
 * so `createInProcessExecutor` validates locally, it applies the executor's effects before it returns the
 * result they belong to, and it hands incremental parts back in graphql-js shape, so `Deferred`, `Streamed` and the
 * error policies work as for the local engine.
 */
declare function createRemoteEngine<TServices, TEffects = Record<string, unknown>>({
  schema,
  url,
  fetch: transport,
  request,
  effects,
  rules
}: RemoteEngineOptions<TServices, TEffects>): Engine<TServices>;
//#endregion
//#region src/graphql/remote-handler.d.ts
/** The media type of a remote executor response: one `RemoteFrame` per line. */
declare const REMOTE_CONTENT_TYPE = "application/x-ndjson";
/** What an HTTP server hands to its result processor: one result, or the parts of an incremental response. */
type RemoteResult = ExecutionResult | AsyncIterable<ExecutionResult | SubsequentIncrementalExecutionResult>;
interface RemoteHandler<TEffects> {
  /**
   * Opens the effect channel of `request` and returns its sink. Call it where the executor builds the operation's
   * services, with the original request, and give the sink to whatever changes the caller's session.
   */
  emitterFor(request: Request): EffectEmitter<TEffects>;
  /**
   * The response for the result of an operation of `request`, as NDJSON frames. The effects emitted before a part
   * are written before that part. Register it as the HTTP server's result processor for `REMOTE_CONTENT_TYPE`.
   */
  respond(request: Request, result: RemoteResult): Response;
}
interface RemoteHandlerOptions {
  /**
   * Called with the error behind a `fail` frame and any subsequent cleanup error. The frame itself carries only a generic message, so this is the
   * place to log the cause.
   */
  onError?: (error: unknown) => void;
}
/**
 * The protocol side of a remote executor: the NDJSON framing of results and of the effects an operation
 * produced. Parsing, validation and the protections of the HTTP layer stay with the server it is mounted in.
 */
declare function createRemoteHandler<TEffects = Record<string, unknown>>(options?: RemoteHandlerOptions): RemoteHandler<TEffects>;
//#endregion
//#region src/graphql/schema.d.ts
/** An SDL fragment (may use `extend type`) and the resolvers for it. */
interface SchemaExtension<TContext = unknown> {
  /** Shown in conflict and ownership messages. Defaults to the position in the extension list. */
  name?: string;
  typeDefs: string;
  resolvers?: IResolvers<unknown, TContext>;
}
/** Options of {@link composeSchema}. */
interface ComposeSchemaOptions {
  /**
   * What a selected root field does when no source resolves it. `'not-implemented'` (default) fails it with a
   * `NOT_IMPLEMENTED` error unless the `rootValue` carries the field (a property that is `undefined` counts as not carried); `'default'` leaves it to GraphQL's default
   * resolver, which serves the `rootValue` property of that name or yields `null`. The `fieldResolver` of an execution
   * does not apply to a field the first mode covers.
   */
  unresolvedRootFields?: 'not-implemented' | 'default';
  /**
   * Whether the schema may declare a `Subscription` type (default `false`). The schema carries the decision in its
   * `extensions`, and the engine and the build tooling follow it. Subscriptions are not supported: the HTTP server
   * would serve them outside the engine's middleware and limits. Do not set this.
   */
  subscriptions?: boolean;
}
/**
 * Builds the executable schema from the base and the extensions, with the `@defer` and `@stream` directives declared.
 * A `Query` or `Mutation` field without a resolver fails with `NOT_IMPLEMENTED` when selected; fields below the root are
 * left to GraphQL's default resolution.
 * @throws when two sources implement the same `Type.field` resolver, a source resolves a field its own SDL neither
 * defines nor extends, two definitions declare the same type or directive, or the schema declares a `Subscription`
 * type without the `subscriptions` option
 */
declare function composeSchema<TContext>(base: SchemaExtension<TContext>, extensions?: readonly SchemaExtension<TContext>[], {
  unresolvedRootFields,
  subscriptions
}?: ComposeSchemaOptions): GraphQLSchema;
//#endregion
export { type ComposeSchemaOptions, type Deferred, type EffectArgs, type EffectEmitter, type EffectHandlers, type Engine, type EngineOptions, type ErrorPolicy, type ExecuteArgs, type FieldEvent, type FieldMiddleware, type InProcessArgs, type InProcessDeferredOf, type InProcessDocument, type InProcessExecutor, type InProcessExecutorOptions, type InProcessOperation, type InProcessResult, type InProcessResultOf, type InProcessVariablesOf, type IncrementalResults, type OperationContext, type OperationEvent, type OperationHandle, type OperationMiddleware, REMOTE_CONTENT_TYPE, type RemoteConnection, type RemoteConnectionResolver, type RemoteEngineOptions, RemoteExecutorError, type RemoteFrame, type RemoteHandler, type RemoteHandlerOptions, type RemoteRequest, type RemoteResult, type SchemaExtension, type Streamed, composeSchema, createEngine, createInProcessExecutor, createRemoteEngine, createRemoteHandler };
//# sourceMappingURL=graphql.d.ts.map