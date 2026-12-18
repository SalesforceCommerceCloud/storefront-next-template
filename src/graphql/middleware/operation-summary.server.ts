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
 * What an operation's log line and span report about it, derived once so both agree: its type and name, how long it ran,
 * how many errors it produced and which codes they carry, whether the server is to blame, how many upstream calls it
 * made and how it arrived.
 */
import { GraphQLError, type OperationTypeNode } from 'graphql';
import type { GraphqlTransport } from '@/graphql/context/types';
import { isFaultCode } from '@/graphql/fault-codes.server';
import { phasesOf, type PhaseName } from '@/graphql/plugins/phase-timing.server';
import type { GraphqlOperationEvent } from './types';

/** The code a failure nobody mapped is listed under. */
const UNEXPECTED = 'UNEXPECTED';

/** The most distinct codes a summary lists. */
const MAX_LISTED_CODES = 10;

export interface OperationSummary {
    type: OperationTypeNode;
    /** The operation name, safe to log: cut and sanitized (see {@link SummaryOptions.maxNameLength}); undefined when the operation is anonymous. */
    name: string | undefined;
    /**
     * Whole milliseconds per phase: `execute` is the operation itself, `total` the sum of all phases. `parse`,
     * `validate` and `context` run before the operation and are only known for an operation that arrived over HTTP.
     */
    duration: Partial<Record<PhaseName, number>> & { execute: number; total: number };
    /** How many errors the operation produced: those of its initial result, deferred and streamed parts, an abort or a deadline. */
    errors: number;
    /** The distinct `extensions.code` values of the errors (`UNEXPECTED` for a failure nobody mapped), at most ten. */
    errorCodes: string[];
    /** True when an error is a fault: one the client cannot fix. */
    fault: boolean;
    upstreamCalls: number;
    transport: GraphqlTransport;
}

export interface SummaryOptions {
    /** The most characters of the name that reach a log or a trace; a longer name is cut and ends with `...`. */
    maxNameLength: number;
    /** Codes of your own errors that count as faults, in addition to `FAULT_CODES`. */
    faultCodes?: readonly string[];
}

/**
 * The name as it is reported: characters outside `[_0-9A-Za-z]` (which a GraphQL name cannot contain, so only a name that
 * did not come from a parsed document has them) become `?`, so a name cannot add or split log lines, and a name over
 * `maxLength` characters is cut and ends with `...`.
 */
function safeName(name: string, maxLength: number): string {
    const safe = name.replaceAll(/\W/g, '?');
    return safe.length > maxLength ? `${safe.slice(0, maxLength)}...` : safe;
}

const codeOf = (error: GraphQLError): string | undefined =>
    typeof error.extensions?.code === 'string' ? error.extensions.code : undefined;

/**
 * Whether the error is a fault: a code in `FAULT_CODES` (or the caller's), a failure that is not a `GraphQLError`
 * (a thrown bug, a SCAPI 5xx or a network failure), which Yoga masks, or an error without a code that arose
 * while a field ran (it has a `path`), such as a value that does not fit its scalar. Every error of the BFF that
 * blames the client carries a code, so one without a code is graphql-js's own, and one that arose while a field ran
 * is the server's to fix. A resolver that throws a coded `GraphQLError` (including the mapped SCAPI 4xx) and an error
 * graphql-js raises before any field runs (a variable that does not fit its type) are the client's input.
 */
function isFault(error: GraphQLError, extraCodes: ReadonlySet<string>): boolean {
    const code = codeOf(error);
    if (code !== undefined && (isFaultCode(code) || extraCodes.has(code))) return true;
    if (code === undefined && error.path !== undefined) return true;
    return error.cause !== undefined && !(error.cause instanceof GraphQLError);
}

/** The exception that ended an operation's middleware chain, by operation: see {@link observeChain}. */
const chainFailures = new WeakMap<object, unknown>();

/**
 * Runs the rest of the middleware chain (`next`) and notes an exception that ends it, so the summary of the operation
 * counts it. The engine rethrows an exception that is not a `GraphQLError` without adding it to `operation.errors`
 * (only a `GraphQLError` becomes the result's error), and settles `operation.done` as if nothing had failed. A
 * middleware that reports the operation calls this around `next()`; the exception passes through unchanged.
 */
export function observeChain<T>(event: GraphqlOperationEvent, next: () => Promise<T>): Promise<T> {
    const note = (error: unknown): never => {
        if (!(error instanceof GraphQLError)) chainFailures.set(event.operation, error);
        throw error;
    };
    try {
        return next().catch(note);
    } catch (error) {
        return note(error);
    }
}

/**
 * The errors of the operation, plus those the engine has not recorded: the `GraphQLError` it was aborted with (a
 * deadline, for one), because `operation.done` settles as the signal aborts, before the engine records the reason, and a
 * middleware that never returns lets it record nothing; and the exception that ended the chain (see {@link observeChain}),
 * which the engine rethrows unrecorded unless the operation was aborted, when it records the abort reason instead. Any
 * other abort reason, such as the client closing the request, is not an error.
 */
function errorsOf({ operation, context }: GraphqlOperationEvent): readonly GraphQLError[] {
    const reason: unknown = context.signal.aborted ? context.signal.reason : undefined;
    if (reason instanceof GraphQLError) {
        return operation.errors.includes(reason) ? operation.errors : [...operation.errors, reason];
    }
    if (chainFailures.has(operation) && !context.signal.aborted) {
        // The message of the exception stays out of every log and span; its being the `cause` makes the error a fault.
        const failure = new GraphQLError('The operation failed.', { cause: chainFailures.get(operation) });
        return [...operation.errors, failure];
    }
    return operation.errors;
}

/** The distinct codes of `errors` (`UNEXPECTED` for an unmapped failure), at most {@link MAX_LISTED_CODES}. */
function codesOf(errors: readonly GraphQLError[], fault: (error: GraphQLError) => boolean): string[] {
    const codes = new Set<string>();
    for (const error of errors) {
        const code = codeOf(error) ?? (fault(error) ? UNEXPECTED : undefined);
        if (code !== undefined) codes.add(code);
        if (codes.size === MAX_LISTED_CODES) break;
    }
    return [...codes];
}

/** `ms` rounded to two decimals (10 µs), so a phase well under a millisecond stays readable. */
const roundMs = (ms: number): number => Math.round(ms * 100) / 100;

/** The phases of `context` and the `execute` time in milliseconds with two decimals, plus their sum as `total`. */
function durationOf(context: { signal: AbortSignal }, execute: number): OperationSummary['duration'] {
    const phases = phasesOf(context) ?? {};
    const total = Object.values(phases).reduce((sum, ms) => sum + ms, execute);
    return {
        ...Object.fromEntries(Object.entries(phases).map(([name, ms]) => [name, roundMs(ms)])),
        execute: roundMs(execute),
        total: roundMs(total),
    };
}

/**
 * Summarizes the operation of `event`; call it once the operation is done (`operation.done`), so the duration and the
 * errors are final. The name is cut and sanitized, variables and the document never appear.
 */
export function summarizeOperation(
    event: GraphqlOperationEvent,
    { maxNameLength, faultCodes = [] }: SummaryOptions
): OperationSummary {
    const { operation, context } = event;
    const errors = errorsOf(event);
    const extraCodes = new Set(faultCodes);
    const fault = (error: GraphQLError) => isFault(error, extraCodes);
    return {
        type: operation.type,
        name: operation.name === undefined ? undefined : safeName(operation.name, maxNameLength),
        duration: durationOf(context, performance.now() - operation.startedAt),
        errors: errors.length,
        errorCodes: codesOf(errors, fault),
        fault: errors.some(fault),
        upstreamCalls: context.upstream.calls(),
        transport: context.transport,
    };
}
