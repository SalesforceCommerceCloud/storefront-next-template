import { RouterContextProvider, createRequestHandler } from "react-router";
import { LocalCloudflarePlatformContext, cloudflareContextKey, runWithCloudflareContext } from "@salesforce/storefront-next-runtime/cloudflare";
import { Runtime, registerRuntime } from "@salesforce/storefront-next-runtime/runtime";

//#region src/runtimes/cloudflare/worker/createCloudflareWorker.ts
/**
* Read the server-only per-request values the SDK needs from the incoming request.
*
* The SLAS client secret is not read here: under `nodejs_compat` (compatibility date 2025-04-01 or later) the
* Cloudflare runtime fills `process.env` from the worker's bindings, so the template reads
* `process.env.COMMERCE_API_SLAS_SECRET` exactly as on MRT.
*/
function readRequestScope(request) {
	const clientIp = request.headers.get("cf-connecting-ip");
	return clientIp ? { clientIp } : {};
}
/**
* Create the Cloudflare `ExportedHandler` that renders the Cloudflare
* template. Customers usually call the zero-arg default re-export from
* `@salesforce/storefront-next-dev/cloudflare/worker/default-entry`; use this
* factory directly when you need lifecycle hooks.
*/
function createCloudflareWorker(options = {}) {
	if (!options.serverBuild) throw new Error("createCloudflareWorker: `serverBuild` is required. Pass the React Router server-build module — typically `() => import('virtual:react-router/server-build')`. This must be imported inside the Cloudflare entry module so the Vite RR plugin resolves the virtual module in the consumer graph.");
	registerRuntime(Runtime.CLOUDFLARE);
	let requestHandler;
	const resolveRequestHandler = (env) => {
		if (requestHandler) return requestHandler;
		const mode = env.SFCC_DEBUG === "true" || env.SFCC_DEBUG === "1" ? "development" : import.meta.env.MODE;
		const loader = options.serverBuild;
		requestHandler = createRequestHandler(loader, mode);
		return requestHandler;
	};
	return { async fetch(request, env, ctx) {
		const context = new RouterContextProvider();
		const contextForHandler = context;
		let platformContext;
		if (import.meta.env.DEV) platformContext = await LocalCloudflarePlatformContext.fromFetch({
			request,
			env,
			ctx
		});
		else platformContext = env.PLATFORM;
		if (platformContext) context.set(cloudflareContextKey, platformContext);
		const runHandler = async () => {
			try {
				await options.onRequest?.({
					request,
					env,
					ctx,
					context
				});
				let response = await resolveRequestHandler(env)(request, contextForHandler);
				if (options.onResponse) {
					const replacement = await options.onResponse({
						request,
						env,
						ctx,
						context,
						response
					});
					if (replacement instanceof Response) response = replacement;
				}
				return response;
			} catch (error) {
				if (options.onError) {
					const replacement = await options.onError({
						request,
						env,
						ctx,
						context,
						error
					});
					if (replacement instanceof Response) return replacement;
				}
				throw error;
			}
		};
		return platformContext ? runWithCloudflareContext(platformContext, runHandler, readRequestScope(request)) : runHandler();
	} };
}

//#endregion
export { createCloudflareWorker as t };
//# sourceMappingURL=createCloudflareWorker2.js.map