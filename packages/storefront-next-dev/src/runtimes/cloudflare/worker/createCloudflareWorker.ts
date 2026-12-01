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

/// <reference types="vite/client" />
/// <reference types="@cloudflare/workers-types" />

/**
 * Cloudflare handler factory.
 *
 * Produces the `ExportedHandler` that serves as the Cloudflare entry. The SDK-hosted default entry calls this factory zero-config —
 * customers never author this themselves.
 *
 * The factory encapsulates the boilerplate:
 *
 *   1. Construct a `RouterContextProvider`.
 *   2. Materialize the per-request `CloudflarePlatformContext` from either the
 *      production `env.EDGE` RpcTarget or a local-dev `LocalCloudflarePlatformContext`,
 *      and set it on the router context under `cloudflareContextKey`.
 *   3. Hand the request to React Router's request handler.
 *
 * The same handler runs in two modes:
 *
 * - **Local dev** (`sfnext cloudflare dev`): no platform dispatcher
 *   exists. The handler reads config `vars` and the `LOCAL_SCAPI_CACHE` store
 *   binding to construct a {@link LocalCloudflarePlatformContext} via `fromFetch(...)`.
 * - **Production** (Cloudflare dispatch): the platform dispatches every
 *   page request as `handler.fetch(request, rpcTarget)`. The platform
 *   wrapper sets `env.EDGE` to a live `EdgeRpcTarget` instance.
 *
 * Either way, template loaders read `context.get(cloudflareContextKey)` —
 * same key, same contract, two dispatchers.
 *
 * Zero-config — no Cloudflare entry file in the customer template.
 * `loadWorkerConfig` points the Cloudflare runtime config's `main` at the SDK-hosted default
 * entry, which calls this factory.
 */

import { createRequestHandler, RouterContextProvider } from 'react-router';
import {
    LocalCloudflarePlatformContext,
    cloudflareContextKey,
    runWithCloudflareContext,
    type CloudflarePlatformContext,
    type LocalCloudflarePlatformEnv,
} from '@salesforce/storefront-next-runtime/cloudflare';
import { Runtime, registerRuntime } from '@salesforce/storefront-next-runtime/runtime';

/**
 * Production env shape injected by the platform's Cloudflare wrapper.
 *
 * `env.EDGE` is the platform's `EdgeRpcTarget`. It implements the full
 * {@link CloudflarePlatformContext} interface (SCAPI fetch + 11 SLAS auth methods +
 * sync getters + observability).
 */
interface ProdEnv {
    EDGE?: CloudflarePlatformContext;
    [key: string]: unknown;
}

/**
 * Context passed to {@link CloudflareWorkerOptions.onRequest}. Fires after the
 * `RouterContextProvider` has been constructed and `cloudflareContextKey` has
 * been populated — but BEFORE the request is handed to React Router.
 */
export interface RequestHookCtx {
    request: Request;
    env: Record<string, unknown>;
    ctx: ExecutionContext;
    context: RouterContextProvider;
}

/**
 * Context passed to {@link CloudflareWorkerOptions.onResponse}. Returning a
 * `Response` replaces the outgoing response; returning `void` keeps the
 * original.
 */
export interface ResponseHookCtx extends RequestHookCtx {
    response: Response;
}

/**
 * Context passed to {@link CloudflareWorkerOptions.onError}. Returning a
 * `Response` replaces the error; returning `void` re-throws.
 */
export interface ErrorHookCtx extends RequestHookCtx {
    error: unknown;
}

/**
 * Lifecycle hooks exposed by {@link createCloudflareWorker}.
 */
export interface CloudflareWorkerOptions {
    /**
     * React Router server-build module loader. Required at call time —
     * typed as optional so `CloudflareWorkerOptions = {}` compiles with a
     * helpful runtime error.
     *
     * The Cloudflare entry imports `virtual:react-router/server-build` from
     * INSIDE the consumer's Vite graph — only the customer project's
     * `@react-router/dev/vite` plugin can resolve it.
     */
    serverBuild?: () => Promise<unknown>;
    /**
     * Fires AFTER `cloudflareContextKey` is set, BEFORE the request handler.
     */
    onRequest?: (ctx: RequestHookCtx) => void | Promise<void>;
    /**
     * Fires AFTER the request handler resolves. Returning a `Response`
     * replaces the outgoing response.
     */
    onResponse?: (ctx: ResponseHookCtx) => Response | void | Promise<Response | void>;
    /**
     * Fires inside the outer try/catch when the request handler or any
     * prior hook throws. Returning a `Response` replaces the error.
     */
    onError?: (ctx: ErrorHookCtx) => Response | void | Promise<Response | void>;
}

/**
 * Create the Cloudflare `ExportedHandler` that renders the Cloudflare
 * template. Customers usually call the zero-arg default re-export from
 * `@salesforce/storefront-next-dev/cloudflare/worker/default-entry`; use this
 * factory directly when you need lifecycle hooks.
 */
export function createCloudflareWorker(
    options: CloudflareWorkerOptions = {}
): ExportedHandler<Record<string, unknown>> {
    if (!options.serverBuild) {
        throw new Error(
            'createCloudflareWorker: `serverBuild` is required. Pass the React Router ' +
                "server-build module — typically `() => import('virtual:react-router/server-build')`. " +
                'This must be imported inside the Cloudflare entry module so the Vite ' +
                'RR plugin resolves the virtual module in the consumer graph.'
        );
    }

    // Process/isolate-level runtime identity, not per request: capability checks (data store,
    // fetch cancellation, renderer) read it everywhere downstream.
    registerRuntime(Runtime.CLOUDFLARE);

    // Memoized request handler: a `SFCC_DEBUG` env var flips React
    // Router into 'development' mode so server errors reach the browser
    // unsanitized with real stack frames. Without it, prod errors render
    // RR's sanitized surface. Memoization makes mode stable per-isolate
    // — flipping SFCC_DEBUG requires an isolate recycle.
    let requestHandler: ReturnType<typeof createRequestHandler> | undefined;
    const resolveRequestHandler = (env: Record<string, unknown>): ReturnType<typeof createRequestHandler> => {
        if (requestHandler) return requestHandler;
        const debug = env.SFCC_DEBUG === 'true' || env.SFCC_DEBUG === '1';
        const mode = debug ? 'development' : import.meta.env.MODE;
        const loader = options.serverBuild as unknown as Parameters<typeof createRequestHandler>[0];
        requestHandler = createRequestHandler(loader, mode);
        return requestHandler;
    };

    return {
        async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext): Promise<Response> {
            const context = new RouterContextProvider();
            const contextForHandler = context as unknown as Parameters<ReturnType<typeof createRequestHandler>>[1];

            // Resolve the per-request CloudflarePlatformContext up front so we can both
            // (1) populate `cloudflareContextKey` on the React Router context
            // (the explicit, public surface — middlewares and custom hooks
            // can read it directly) AND (2) register it via
            // `runWithCloudflareContext` so the SDK auto-wires SCAPI fetch + SLAS
            // auth without templates threading the context through every
            // call site.
            let platformContext: CloudflarePlatformContext | undefined;
            if (import.meta.env.DEV) {
                // Local dev — `LocalCloudflarePlatformContext.fromFetch` reads config
                // `vars` (orgId/shortCode/domain) and binds to the
                // `LOCAL_SCAPI_CACHE` store declared in the dev Cloudflare runtime config.
                // SCAPI calls flow over direct HTTPS via `fetchScapiRaw`
                // and cache through the store.
                platformContext = await LocalCloudflarePlatformContext.fromFetch({
                    request,
                    env: env as LocalCloudflarePlatformEnv,
                    ctx,
                });
            } else {
                // Production — the platform-side Cloudflare wrapper
                // injected `env.EDGE` (the platform's EdgeRpcTarget).
                platformContext = (env as ProdEnv).EDGE;
            }
            if (platformContext) {
                context.set(cloudflareContextKey, platformContext);
            }

            const runHandler = async (): Promise<Response> => {
                try {
                    await options.onRequest?.({ request, env, ctx, context });

                    const handler = resolveRequestHandler(env);
                    let response = await handler(request, contextForHandler);

                    if (options.onResponse) {
                        const replacement = await options.onResponse({
                            request,
                            env,
                            ctx,
                            context,
                            response,
                        });
                        if (replacement instanceof Response) {
                            response = replacement;
                        }
                    }

                    // Local-dev only — surface whether the local SCAPI
                    // cache is engaged. Visible in browser DevTools /
                    // `curl -I` so a developer can sanity-check the flag
                    // without scraping the dev console. Per-SCAPI hit /
                    // miss / age detail rides on the individual
                    // `CloudflarePlatformContext.fetchScapi` responses (same header
                    // prefix, scoped to that call).
                    if (import.meta.env.DEV) {
                        const Cloudflare = context.get(cloudflareContextKey) as
                            | { isLocalCacheEnabled?: () => boolean }
                            | undefined;
                        if (typeof Cloudflare?.isLocalCacheEnabled === 'function') {
                            response = stampLocalCacheStatusHeader(response, Cloudflare.isLocalCacheEnabled());
                        }
                    }

                    return response;
                } catch (error) {
                    if (options.onError) {
                        const replacement = await options.onError({
                            request,
                            env,
                            ctx,
                            context,
                            error,
                        });
                        if (replacement instanceof Response) {
                            return replacement;
                        }
                    }
                    throw error;
                }
            };

            return platformContext ? runWithCloudflareContext(platformContext, runHandler) : runHandler();
        },
    };
}

/**
 * Stamp `x-sfnext-local-cache-status` (enabled / disabled) on the
 * outgoing page response. Local-dev only — see the call site for why.
 */
function stampLocalCacheStatusHeader(response: Response, enabled: boolean): Response {
    const headers = new Headers(response.headers);
    headers.set('x-sfnext-local-cache-status', enabled ? 'enabled' : 'disabled');
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}
