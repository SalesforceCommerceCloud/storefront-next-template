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
 * How long the phases before an operation ran took. A request over HTTP parses its document, validates it and builds the
 * context before the operation starts, so the operation's own duration does not cover them; `createPhaseTimingPlugin`
 * times the first two, `timeContext` the third, and `phasesOf` hands the result to the operation's log line and span.
 * An operation executed in-process has no such phases: its document is a parsed module constant.
 */
import type { Plugin } from 'graphql-yoga';

/** The phases that run before an operation, in the order they run. */
export const PHASE_NAMES = ['parse', 'validate', 'context'] as const;

export type PhaseName = (typeof PHASE_NAMES)[number];

/** The milliseconds each phase took; a phase that did not run has no entry. */
export type PhaseTimings = Partial<Record<PhaseName, number>>;

/** The timings of requests whose context is not built yet, by the request object Yoga hands to every phase. */
const byRequest = new WeakMap<Request, PhaseTimings>();

/**
 * The timings of requests whose context is built, by the context's `signal`: Yoga copies the context's members into
 * the object the resolvers and the operation middleware receive, so the context object itself does not survive, its
 * signal does.
 */
const bySignal = new WeakMap<AbortSignal, PhaseTimings>();

/** The part of an operation context the timings hang on. */
type SignalContext = { readonly signal: AbortSignal };

/** Records that `phase` of `request` took `ms` milliseconds. */
export function recordPhase(request: Request, phase: PhaseName, ms: number): void {
    const timings = byRequest.get(request) ?? {};
    timings[phase] = ms;
    byRequest.set(request, timings);
}

/**
 * Builds the context of `request` with `build`, records how long that took and ties the request's timings to the
 * context's signal, so `phasesOf` finds them. Returns the context `build` returned.
 */
export function timeContext<TContext extends SignalContext>(request: Request, build: () => TContext): TContext {
    const start = performance.now();
    const context = build();
    recordPhase(request, 'context', performance.now() - start);
    bySignal.set(context.signal, byRequest.get(request) as PhaseTimings);
    return context;
}

/** The timings of the request `context` was built for, or undefined when it was not built through `timeContext`. */
export function phasesOf(context: SignalContext): Readonly<PhaseTimings> | undefined {
    return bySignal.get(context.signal);
}

const timed = (phase: PhaseName) => {
    return ({ context }: { context: { request: Request } }) => {
        const start = performance.now();
        return () => recordPhase(context.request, phase, performance.now() - start);
    };
};

/**
 * A Yoga plugin that times the parse and validate phases of each request. Add it before the plugins that replace the
 * parse or validate function, so the time of their work counts.
 */
export function createPhaseTimingPlugin(): Plugin {
    return { onParse: timed('parse'), onValidate: timed('validate') };
}
