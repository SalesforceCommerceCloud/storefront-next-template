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
 * Race `promise` against `signal`'s abort event. If the signal aborts first, the returned promise rejects with the
 * signal's reason (an `AbortError` when it carries none) and `promise` is left to settle on its own; if `promise`
 * settles first, the abort listener is removed. A signal that is already aborted rejects without waiting.
 *
 * This releases the caller, it does not cancel the work behind `promise`: use it where the underlying call exposes
 * no cancellation surface (a platform RPC), or where several callers share one in-flight call and each must be able
 * to abandon its own `await` without tearing down the shared work.
 */
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
    if (!signal) {
        return promise;
    }
    if (signal.aborted) {
        // `promise` is abandoned, so mark its eventual rejection as handled.
        promise.catch(() => undefined);
        throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            }
        );
    });
}
