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
import {
    GraphQLError,
    print,
    specifiedRules,
    validate,
    type DocumentNode,
    type ExecutionResult,
    type GraphQLSchema,
    type SubsequentIncrementalExecutionResult,
    type ValidationRule,
} from 'graphql';
import { REMOTE_CONTENT_TYPE } from './remote-handler';
import type { EffectHandlers, Engine, IncrementalResults, OperationContext, RemoteFrame } from './types';

/** An HTTP endpoint and the transport authorized to reach it for this operation. */
export interface RemoteConnection {
    url: URL;
    fetch: typeof globalThis.fetch;
}

/** Resolve a logical service using the calling request's platform bindings. */
export type RemoteConnectionResolver = (target: URL) => RemoteConnection | Promise<RemoteConnection>;

/** What the executor needs of the caller's session for one operation. */
export interface RemoteRequest {
    /** Request headers: credentials and request context. */
    headers?: HeadersInit;
    /** Session state the executor cannot read from the headers; sent as the request's `extensions.state`. */
    state?: unknown;
    /** Required for service:// targets. Direct HTTP(S) endpoints use the normal fetch options. */
    resolveConnection?: RemoteConnectionResolver;
    /** The transport for this operation, e.g. a service binding the request's environment provides; overrides `fetch` of the engine. */
    fetch?: typeof globalThis.fetch;
}

export interface RemoteEngineOptions<TServices, TEffects> {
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
export class RemoteExecutorError extends Error {
    constructor(
        /** HTTP status of the answer. */
        readonly status: number,
        /** The `error` code of the answer body, when it has one. */
        readonly code?: string
    ) {
        super(`The executor answered ${status}${code ? `: ${code}` : ''}`);
        this.name = 'RemoteExecutorError';
    }
}

type WireError = {
    message: string;
    locations?: readonly { line: number; column: number }[];
    path?: readonly (string | number)[];
    extensions?: object;
};
type Wire = { errors?: readonly WireError[] };

const revive = <T extends object>(part: T): T => {
    const toError = (error: WireError) => {
        const revived = new GraphQLError(error.message, { path: error.path, extensions: error.extensions as never });
        // The executor received the printed document, so the positions it reports refer to that text.
        if (error.locations) Object.defineProperty(revived, 'locations', { value: error.locations, enumerable: true });
        return revived;
    };
    const withErrors = <E extends Wire>(entry: E): E =>
        entry.errors ? { ...entry, errors: entry.errors.map(toError) } : entry;
    const wire = part as Wire & { incremental?: readonly Wire[]; completed?: readonly Wire[] };
    return {
        ...withErrors(wire),
        ...(wire.incremental && { incremental: wire.incremental.map(withErrors) }),
        ...(wire.completed && { completed: wire.completed.map(withErrors) }),
    } as unknown as T;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isPath = (value: unknown) =>
    Array.isArray(value) && value.every((key) => typeof key === 'string' || (Number.isInteger(key) && key >= 0));
const validEntries = (value: unknown, check: (entry: Record<string, unknown>) => boolean) =>
    value === undefined || (Array.isArray(value) && value.every((entry: unknown) => isObject(entry) && check(entry)));

const hasValidErrors = ({ errors }: Record<string, unknown>) =>
    !(Array.isArray(errors) && errors.length === 0) &&
    validEntries(
        errors,
        (error) =>
            typeof error.message === 'string' &&
            (error.path === undefined || isPath(error.path)) &&
            (error.extensions === undefined || isObject(error.extensions)) &&
            validEntries(error.locations, (loc) => Number.isInteger(loc.line) && Number.isInteger(loc.column))
    );

const isResult = (part: unknown, initial: boolean): part is object => {
    if (!isObject(part) || !hasValidErrors(part)) return false;
    if (part.extensions !== undefined && !isObject(part.extensions)) return false;
    if (
        !validEntries(
            part.pending,
            (entry) =>
                typeof entry.id === 'string' &&
                isPath(entry.path) &&
                (entry.label === undefined || typeof entry.label === 'string')
        )
    )
        return false;
    if (initial) {
        return (
            (part.data === null || isObject(part.data) || (part.data === undefined && part.errors !== undefined)) &&
            (part.hasNext === undefined || typeof part.hasNext === 'boolean') &&
            part.incremental === undefined &&
            part.completed === undefined
        );
    }
    if (typeof part.hasNext !== 'boolean' || part.data !== undefined) return false;
    return (
        validEntries(part.completed, (entry) => typeof entry.id === 'string' && hasValidErrors(entry)) &&
        validEntries(
            part.incremental,
            (entry) =>
                hasValidErrors(entry) &&
                (entry.id === undefined ? isPath(entry.path) : typeof entry.id === 'string') &&
                (entry.subPath === undefined || isPath(entry.subPath)) &&
                (entry.items === undefined
                    ? entry.data === null || isObject(entry.data)
                    : entry.data === undefined && Array.isArray(entry.items))
        )
    );
};

/** Whether a parsed line has the discriminator and the fields its reader uses. */
const isFrame = (value: unknown): value is RemoteFrame => {
    if (typeof value !== 'object' || value === null) return false;
    const frame = value as Record<string, unknown>;
    switch (frame.t) {
        case 'effect':
            return typeof frame.n === 'string';
        case 'fail':
            return typeof frame.m === 'string';
        case 'result':
        case 'next':
            return isResult(frame.r, frame.t === 'result');
        default:
            return false;
    }
};

/** The frames of an NDJSON body; the reader is released when the consumer stops. */
async function* readFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<RemoteFrame, void, void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parse = (text: string): RemoteFrame => {
        let frame: unknown;
        try {
            frame = JSON.parse(text);
        } catch {
            // Reported with the other malformed lines below.
        }
        if (!isFrame(frame)) throw new Error('The executor sent a response that is not a frame stream');
        return frame;
    };
    let buffer = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            // Search each decoded chunk exactly once. Re-splitting the accumulated prefix
            // on each read makes a single large frame quadratic in the number of chunks.
            const text = decoder.decode(value, { stream: true });
            let offset = 0;
            for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', offset)) {
                const line = buffer + text.slice(offset, end);
                buffer = '';
                offset = end + 1;
                if (line.trim()) yield parse(line);
            }
            buffer += text.slice(offset);
        }
        buffer += decoder.decode();
        if (buffer.trim()) yield parse(buffer);
    } finally {
        await reader.cancel().catch(() => undefined);
    }
}

/**
 * An {@link Engine} that sends the operation to an executor endpoint instead of running resolvers. It keeps the schema,
 * so `createInProcessExecutor` validates locally, it applies the executor's effects before it returns the
 * result they belong to, and it hands incremental parts back in graphql-js shape, so `Deferred`, `Streamed` and the
 * error policies work as for the local engine.
 */
export function createRemoteEngine<TServices, TEffects = Record<string, unknown>>({
    schema,
    url,
    fetch: transport,
    request,
    effects,
    rules = [],
}: RemoteEngineOptions<TServices, TEffects>): Engine<TServices> {
    const target = new URL(url);
    const service = target.protocol === 'service:';
    if (
        !target.hostname ||
        target.username ||
        target.password ||
        (!service && !['http:', 'https:'].includes(target.protocol))
    ) {
        throw new Error('Expected an HTTP(S) or service:// GraphQL target without credentials.');
    }
    const allRules = [...specifiedRules, ...rules];
    // The executor reuses immutable, labelled documents. Only their printed text is request-independent.
    const printed = new WeakMap<DocumentNode, string>();

    async function executeIncrementally({
        document,
        variableValues,
        operationName,
        contextValue,
    }: Parameters<Engine<TServices>['executeIncrementally']>[0]): Promise<ExecutionResult | IncrementalResults> {
        const { headers, state, fetch: requestTransport, resolveConnection } = await request(contextValue);
        let query = printed.get(document);
        if (query === undefined) {
            query = print(document);
            printed.set(document, query);
        }
        const init: RequestInit = {
            method: 'POST',
            // Never replay shopper credentials or the operation body at a redirect destination.
            redirect: 'error',
            signal: contextValue.signal,
            headers: {
                ...Object.fromEntries(new Headers(headers)),
                'content-type': 'application/json',
                accept: REMOTE_CONTENT_TYPE,
            },
            body: JSON.stringify({
                query,
                variables: variableValues,
                operationName,
                extensions: { state },
            }),
        };
        let response: Response;
        if (service) {
            if (!resolveConnection) throw new Error(`No GraphQL connection resolver for service "${target.hostname}".`);
            // A resolver may mutate its URL. Keep the cached engine's target intact for other operations.
            const connection = await resolveConnection(new URL(target));
            contextValue.signal.throwIfAborted();
            response = await connection.fetch(connection.url.href, init);
        } else {
            response = await (requestTransport ?? transport ?? globalThis.fetch)(target.href, init);
        }
        if (!response.body || !(response.headers.get('content-type') ?? '').startsWith(REMOTE_CONTENT_TYPE)) {
            const json: unknown = await response.json().catch(() => undefined);
            const body = (typeof json === 'object' && json !== null ? json : {}) as ExecutionResult & {
                error?: unknown;
            };
            if (Array.isArray(body.errors) && isResult(body, true)) return revive(body);
            throw new RemoteExecutorError(response.status, typeof body.error === 'string' ? body.error : undefined);
        }

        const frames = readFrames(response.body);
        /** The next result part; the effects before it are applied first. */
        const nextPart = async (expected: 'result' | 'next'): Promise<object | undefined> => {
            for (;;) {
                const { done, value: frame } = await frames.next();
                if (done) return undefined;
                if (frame.t === 'effect') {
                    if (!Object.hasOwn(effects, frame.n)) {
                        throw new Error(
                            `The executor sent the effect "${frame.n}", which this project does not handle`
                        );
                    }
                    await (effects as Record<string, (context: unknown, payload: unknown) => void | Promise<void>>)[
                        frame.n
                    ](contextValue, frame.p);
                } else if (frame.t === 'fail') throw new Error(frame.m);
                else if (frame.t === expected) return revive(frame.r);
                else throw new Error('The executor sent a result frame out of order');
            }
        };

        let initial: (ExecutionResult & { hasNext?: boolean }) | undefined;
        try {
            initial = (await nextPart('result')) as typeof initial;
            if (!initial) throw new Error('The executor closed the response without a result');
        } catch (error) {
            // The response stays open until its reader is released.
            await frames.return();
            throw error;
        }
        if (!initial.hasNext) {
            await frames.return();
            return initial;
        }
        const subsequentResults = (async function* () {
            try {
                for (;;) {
                    const part = (await nextPart('next')) as SubsequentIncrementalExecutionResult | undefined;
                    if (!part) return;
                    yield part;
                    if (!part.hasNext) return;
                }
            } finally {
                await frames.return();
            }
        })();
        // Closing a generator that was never started skips its `finally`, and the in-process executor closes the
        // incremental results unread when the initial result has errors: the response is released here as well.
        const closeParts = subsequentResults.return.bind(subsequentResults);
        subsequentResults.return = async (value) => {
            await frames.return();
            return closeParts(value);
        };
        return { initialResult: initial as IncrementalResults['initialResult'], subsequentResults };
    }

    return {
        schema,
        rules: allRules.slice(specifiedRules.length),
        validate: (document) => validate(schema, document, allRules),
        executeIncrementally,
        async execute(args) {
            const result = await executeIncrementally(args);
            if (!('initialResult' in result)) return result;
            return (async function* () {
                try {
                    yield result.initialResult;
                    yield* result.subsequentResults;
                } finally {
                    // Stopping at the initial result never starts the delegation, so its cleanup would not run.
                    await result.subsequentResults.return();
                }
            })();
        },
    };
}
