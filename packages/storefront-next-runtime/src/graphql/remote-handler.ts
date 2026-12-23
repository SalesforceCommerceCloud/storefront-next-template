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
import type { ExecutionResult, SubsequentIncrementalExecutionResult } from 'graphql';
import type { EffectEmitter, RemoteFrame } from './types';

/** The media type of a remote executor response: one `RemoteFrame` per line. */
export const REMOTE_CONTENT_TYPE = 'application/x-ndjson';

/** What an HTTP server hands to its result processor: one result, or the parts of an incremental response. */
export type RemoteResult = ExecutionResult | AsyncIterable<ExecutionResult | SubsequentIncrementalExecutionResult>;

export interface RemoteHandler<TEffects> {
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

type EffectFrame = Extract<RemoteFrame, { t: 'effect' }>;

const isIterable = (result: RemoteResult): result is AsyncIterable<ExecutionResult> => Symbol.asyncIterator in result;

export interface RemoteHandlerOptions {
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
export function createRemoteHandler<TEffects = Record<string, unknown>>(
    options: RemoteHandlerOptions = {}
): RemoteHandler<TEffects> {
    const report = (error: unknown) => {
        try {
            options.onError?.(error);
        } catch {
            // A failing report must not change the answer or prevent cleanup.
        }
    };
    const channels = new WeakMap<Request, EffectFrame[]>();

    return {
        emitterFor(request) {
            const pending: EffectFrame[] = [];
            channels.set(request, pending);
            return (name, ...[payload]) => void pending.push({ t: 'effect', n: name, p: payload });
        },
        respond(request, result) {
            const pending = channels.get(request) ?? [];
            const encoder = new TextEncoder();
            const line = (frame: RemoteFrame) => encoder.encode(`${JSON.stringify(frame)}\n`);
            const iterator = isIterable(result) ? result[Symbol.asyncIterator]() : undefined;
            let first = true;

            const body = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    try {
                        const part = iterator ? await iterator.next() : { done: false as const, value: result };
                        // Effects made while the part was computed belong to it and precede it.
                        for (const effect of pending.splice(0)) controller.enqueue(line(effect));
                        if (part.done) return controller.close();
                        const last = !iterator || (part.value as { hasNext?: boolean }).hasNext === false;
                        if (last) {
                            // Closing the source can make effects too (its cleanup runs the resolvers' `finally` blocks).
                            // The reader stops at the last part, so they are written before it.
                            await iterator?.return?.();
                            for (const effect of pending.splice(0)) controller.enqueue(line(effect));
                        }
                        controller.enqueue(line({ t: first ? 'result' : 'next', r: part.value as object }));
                        first = false;
                        if (last) controller.close();
                    } catch (error) {
                        for (const effect of pending.splice(0)) controller.enqueue(line(effect));
                        controller.enqueue(line({ t: 'fail', m: 'Unexpected error.' }));
                        controller.close();
                        report(error);
                        try {
                            await iterator?.return?.();
                        } catch (cleanupError) {
                            report(cleanupError);
                        }
                    }
                },
                async cancel(reason) {
                    await iterator?.return?.(reason);
                },
            });
            return new Response(body, {
                headers: { 'content-type': REMOTE_CONTENT_TYPE, 'cache-control': 'no-store' },
            });
        },
    };
}
