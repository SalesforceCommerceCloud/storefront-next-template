import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { securityContext } from "@salesforce/storefront-next-runtime/security";
import { NonceContext } from "@salesforce/storefront-next-runtime/security/react";
import { jsx } from "react/jsx-runtime";

//#region src/runtimes/cloudflare/server.cloudflare.tsx
const streamTimeout = 5e3;
/**
* Reads the per-request CSP nonce set by `createSecurityHeadersMiddleware`.
* Returns `undefined` when middleware is disabled, the security middleware
* isn't registered, or CSP is turned off for the request — all of which leave
* `<ServerRouter>`/`renderToReadableStream` without a nonce, same as an
* unauthenticated render.
*/
function readNonce(context) {
	if (typeof context?.get !== "function") return void 0;
	return context.get(securityContext)?.nonce;
}
async function handleRequest(request, responseStatusCode, responseHeaders, routerContext, loadContext) {
	if (request.method.toUpperCase() === "HEAD") return new Response(null, {
		status: responseStatusCode,
		headers: responseHeaders
	});
	const userAgent = request.headers.get("user-agent");
	const waitForAll = userAgent && isbot(userAgent) || routerContext.isSpaMode;
	const nonce = readNonce(loadContext);
	let didError = false;
	const stream = await renderToReadableStream(/* @__PURE__ */ jsx(NonceContext.Provider, {
		value: nonce,
		children: /* @__PURE__ */ jsx(ServerRouter, {
			context: routerContext,
			url: request.url,
			nonce
		})
	}), {
		nonce,
		signal: AbortSignal.timeout(streamTimeout + 1e3),
		onError(error) {
			didError = true;
			responseStatusCode = 500;
			console.error(error);
		}
	});
	if (waitForAll) await stream.allReady;
	responseHeaders.set("Content-Type", "text/html");
	return new Response(stream, {
		status: didError ? 500 : responseStatusCode,
		headers: responseHeaders
	});
}

//#endregion
export { handleRequest as default, streamTimeout };
//# sourceMappingURL=server.cloudflare.js.map