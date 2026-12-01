import { RouterContextProvider } from "react-router";

//#region src/runtimes/cloudflare/worker/createCloudflareWorker.d.ts

/**
 * Context passed to {@link CloudflareWorkerOptions.onRequest}. Fires after the
 * `RouterContextProvider` has been constructed and `cloudflareContextKey` has
 * been populated — but BEFORE the request is handed to React Router.
 */
interface RequestHookCtx {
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
interface ResponseHookCtx extends RequestHookCtx {
  response: Response;
}
/**
 * Context passed to {@link CloudflareWorkerOptions.onError}. Returning a
 * `Response` replaces the error; returning `void` re-throws.
 */
interface ErrorHookCtx extends RequestHookCtx {
  error: unknown;
}
/**
 * Lifecycle hooks exposed by {@link createCloudflareWorker}.
 */
interface CloudflareWorkerOptions {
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
declare function createCloudflareWorker(options?: CloudflareWorkerOptions): ExportedHandler<Record<string, unknown>>;
//#endregion
export { createCloudflareWorker as a, ResponseHookCtx as i, ErrorHookCtx as n, RequestHookCtx as r, CloudflareWorkerOptions as t };
//# sourceMappingURL=createCloudflareWorker2.d.ts.map