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
 * The operation context of one request: the services the caller builds, a credential-free `request` and the `signal`
 * that ends the request. Every transport (HTTP, in-process, executor) builds its context with this.
 */
import type { OperationContext } from '@salesforce/storefront-next-runtime/graphql';
import { EXECUTOR_GUEST_SESSION_HEADER } from '@/graphql/execute/headers.server';

const CREDENTIAL_HEADERS = ['cookie', 'authorization', EXECUTOR_GUEST_SESSION_HEADER];

/** A bodiless copy of `request` without credential headers, tied to `signal`. */
function withoutCredentials(request: Request, signal: AbortSignal): Request {
    const headers = new Headers();
    for (const [name, value] of request.headers) {
        if (!CREDENTIAL_HEADERS.includes(name)) headers.append(name, value);
    }
    return new Request(request.url, { method: request.method, headers, signal });
}

/**
 * Builds the context for one request. `createServices` receives the original request, credentials included, and the
 * signal, which aborts when the request aborts or when `abort` is called. Resolvers only see the stripped request, tied
 * to the same signal.
 */
export function createOperationContext<TServices>(
    request: Request,
    createServices: (scope: { request: Request; signal: AbortSignal }) => TServices
): OperationContext<TServices> {
    const controller = new AbortController();
    const signal = AbortSignal.any([request.signal, controller.signal]);
    return {
        ...createServices({ request, signal }),
        request: withoutCredentials(request, signal),
        signal,
        abort: (reason) => controller.abort(reason),
    };
}
