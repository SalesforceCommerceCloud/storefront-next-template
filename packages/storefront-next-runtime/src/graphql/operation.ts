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
 * Per-operation state: the live {@link OperationHandle} every middleware event shares, and the counters the field chain
 * updates. Keyed by the operation context, so one execution has one state.
 */
import type { GraphQLError, GraphQLResolveInfo, OperationTypeNode } from 'graphql';
import type { OperationContext, OperationHandle } from './types';

export interface OperationState {
    handle: OperationHandle;
    /** Resolver calls so far. */
    fieldCount: number;
    /** The errors of the result so far: of the initial part, every later part and a failed run. */
    errors: GraphQLError[];
    /** Whether the operation ended itself through {@link OperationHandle.abort}. */
    aborted: boolean;
    /** Marks the operation finished and settles {@link OperationHandle.done}; idempotent. */
    finish(): void;
}

const states = new WeakMap<object, OperationState>();

/** Starts the state of an operation run with `context`; the baseline timestamp is taken now. */
export function beginOperation(
    context: Pick<OperationContext<unknown>, 'signal' | 'abort'>,
    name: string | undefined,
    type: OperationTypeNode
): OperationState {
    const startedAt = performance.now();
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
        settle = resolve;
    });
    // A schema used without the engine has a context without a signal.
    const signal = context.signal as AbortSignal | undefined;
    // A signal that never aborts would otherwise keep the listener, and through it this state, for as long as it lives.
    const finish = () => {
        signal?.removeEventListener('abort', finish);
        settle();
    };
    signal?.addEventListener('abort', finish, { once: true });
    const state: OperationState = {
        fieldCount: 0,
        errors: [],
        aborted: false,
        finish,
        handle: {
            name,
            type,
            startedAt,
            done,
            get errors() {
                return state.errors;
            },
            get fieldCount() {
                return state.fieldCount;
            },
            get signal() {
                return context.signal;
            },
            abort(reason) {
                state.aborted = true;
                context.abort(reason);
            },
        },
    };
    states.set(context, state);
    return state;
}

/**
 * The state of the operation `context` runs. A schema used without the engine has none: the state then starts at the
 * first resolver call, so timestamps count from there.
 */
export function operationOf(context: object, info: GraphQLResolveInfo): OperationState {
    return (
        states.get(context) ??
        beginOperation(context as OperationContext<unknown>, info.operation.name?.value, info.operation.operation)
    );
}
