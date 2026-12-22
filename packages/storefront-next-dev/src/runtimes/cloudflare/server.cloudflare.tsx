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
 * SDK-shipped default `entry.server` for the Cloudflare runtime.
 *
 * `react-router/dev` only ships a Node default (`renderToPipeableStream` +
 * `node:stream`) — useless on the Cloudflare runtime, which has no `node:stream` and where
 * `react-dom/server` is aliased to `react-dom/server.edge` (only exports
 * `renderToReadableStream`). When a customer hasn't ejected `entry.server`,
 * `platformEntryPlugin` (configured with `defaultServerEntry: '<this file>'`)
 * points at this module instead of the Node default.
 *
 * Customers who eject `app/entry.server.tsx` replace this entirely; the
 * platform composition layer in `composeServerEntry` still wraps either path.
 */

import { ServerRouter, type AppLoadContext, type EntryContext, type RouterContextProvider } from 'react-router';
import { isbot } from 'isbot';
import { renderToReadableStream } from 'react-dom/server';
import { securityContext } from '@salesforce/storefront-next-runtime/security';
import { NonceContext } from '@salesforce/storefront-next-runtime/security/react';

export const streamTimeout = 5_000;

/**
 * React Router types the handler's `loadContext` param as `AppLoadContext` when
 * the app hasn't enabled `v7_middleware`, or as a `.get`-bearing
 * `RouterContextProvider` when it has. The SDK's own tsconfig doesn't resolve
 * that future flag (it's set per-customer-app), so this reads the context
 * structurally at runtime instead of relying on `MiddlewareEnabled` — same
 * pattern as `readSiteId` in `../otel/react-router/instrumentation.ts`.
 */
type MaybeContextProvider = { get?: (context: typeof securityContext) => unknown } | undefined;

/**
 * Reads the per-request CSP nonce set by `createSecurityHeadersMiddleware`.
 * Returns `undefined` when middleware is disabled, the security middleware
 * isn't registered, or CSP is turned off for the request — all of which leave
 * `<ServerRouter>`/`renderToReadableStream` without a nonce, same as an
 * unauthenticated render.
 */
function readNonce(context: MaybeContextProvider): string | undefined {
    if (typeof context?.get !== 'function') return undefined;
    return (context.get(securityContext) as { nonce: string } | null)?.nonce;
}

export default async function handleRequest(
    request: Request,
    responseStatusCode: number,
    responseHeaders: Headers,
    routerContext: EntryContext,
    loadContext: AppLoadContext | RouterContextProvider
): Promise<Response> {
    if (request.method.toUpperCase() === 'HEAD') {
        return new Response(null, { status: responseStatusCode, headers: responseHeaders });
    }

    const userAgent = request.headers.get('user-agent');
    const waitForAll = (userAgent && isbot(userAgent)) || routerContext.isSpaMode;
    const nonce = readNonce(loadContext);

    let didError = false;

    const stream = await renderToReadableStream(
        <NonceContext.Provider value={nonce}>
            <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
        </NonceContext.Provider>,
        {
            nonce,
            // `AbortSignal.timeout` fires on its own deadline regardless of when this
            // function returns. A manual `setTimeout` + `finally { clearTimeout }` pair
            // (the previous approach) cleared the timer the moment the shell was ready —
            // immediately, for non-bot requests — leaving the rest of the stream (e.g. a
            // Suspense boundary resolving against a slow origin) with no abort protection
            // at all. This signal stays armed until the body stream it governs finishes,
            // errors, or is cancelled.
            signal: AbortSignal.timeout(streamTimeout + 1000),
            onError(error: unknown) {
                didError = true;
                responseStatusCode = 500;
                // eslint-disable-next-line no-console
                console.error(error);
            },
        }
    );

    if (waitForAll) {
        await stream.allReady;
    }

    responseHeaders.set('Content-Type', 'text/html');
    return new Response(stream, {
        status: didError ? 500 : responseStatusCode,
        headers: responseHeaders,
    });
}
