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
/** A field delivered by a `@defer` fragment. */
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
 * A document that carries the result and variable types of its in-process delivery: `@defer` fields are `Deferred`
 * and `@stream` lists are `Streamed`. The required brand keeps documents typed for HTTP clients (JSON results) and
 * untyped documents out of the in-process executor.
 */
interface InProcessDocument<TData$1, TVariables$1> extends DocumentNode {
  __inProcessType: (variables: TVariables$1) => TData$1;
}
/** The result type of an `InProcessDocument`. */
type InProcessResultOf<T> = T extends InProcessDocument<infer TData, never> ? TData : never;
/** The variables type of an `InProcessDocument`. */
type InProcessVariablesOf<T> = T extends InProcessDocument<unknown, infer TVariables> ? TVariables : never;
/** How an in-process operation treats GraphQL errors. */
type ErrorPolicy = 'throw' | 'return';
type InProcessOperation<TData$1, TVariables$1, TPolicy extends ErrorPolicy = 'throw'> = {
  query: InProcessDocument<TData$1, TVariables$1>;
  operationName?: string;
  /** `'throw'` (default) throws or rejects on GraphQL errors; `'return'` collects them in `errors` / `completed`. */
  errorPolicy?: TPolicy;
} & (Record<string, never> extends TVariables$1 ? {
  variables?: TVariables$1;
} : {
  variables: TVariables$1;
});
interface InProcessResult<TData$1, TPolicy extends ErrorPolicy = 'throw'> {
  /**
   * The operation's data. Under `'return'` it is `null` when an error nulls the whole result (a failed non-null root
   * field, an invalid document), nullable fields hold `null` for errors, and a deferred field the error fails
   * resolves with `undefined`.
   */
  data: TPolicy extends 'return' ? TData$1 | null : TData$1;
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
interface InProcessArgs<THost> {
  /** The page request. */
  request: Request;
  /** The host state the engine's services are built from (e.g. the router context). */
  context: THost;
}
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
declare function createInProcessExecutor<THost, TServices>(engine: Engine<TServices>, {
  createContext,
  toThrown
}: InProcessExecutorOptions<THost, TServices>): <TData$1, TVariables$1, TPolicy extends ErrorPolicy = "throw">(args: InProcessArgs<THost>, operation: InProcessOperation<TData$1, TVariables$1, TPolicy>) => Promise<InProcessResult<TData$1, TPolicy>>;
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
export { type ComposeSchemaOptions, type Deferred, type Engine, type EngineOptions, type ErrorPolicy, type ExecuteArgs, type FieldEvent, type FieldMiddleware, type InProcessArgs, type InProcessDocument, type InProcessExecutorOptions, type InProcessOperation, type InProcessResult, type InProcessResultOf, type InProcessVariablesOf, type IncrementalResults, type OperationContext, type OperationEvent, type OperationHandle, type OperationMiddleware, type SchemaExtension, type Streamed, composeSchema, createEngine, createInProcessExecutor };
//# sourceMappingURL=graphql.d.ts.map