import { n as PD_MODE_TRANSPORT_PARAM, r as getUrlMode } from "./modeDetection.js";

//#region src/design/react/core/pageDesignerUrl.ts
/** Query parameter carrying the Page Designer content authorization token. */
const PD_TOKEN_QUERY_PARAM = "pdToken";
/** Reads Page Designer state from a URL, or null for shopper traffic. */
function getPageDesignerUrlState(url) {
	const mode = getUrlMode(url);
	return mode ? {
		mode,
		pdToken: url.searchParams.get(PD_TOKEN_QUERY_PARAM)
	} : null;
}
/**
* Adds Page Designer state to `target`, in place, when it is a same-origin http(s) URL.
*
* Writes `pdMode` (never `mode`, which business features also use). `pdToken` is added only when
* `includeToken` is set, for navigations and redirects that may read Page Designer content.
*
* @returns true when `target` was changed
*/
function applyPageDesignerParams(target, origin, state, { includeToken = false } = {}) {
	if (target.origin !== origin || target.protocol !== "http:" && target.protocol !== "https:") return false;
	const before = target.search;
	target.searchParams.set(PD_MODE_TRANSPORT_PARAM, state.mode);
	if (includeToken && state.pdToken && !target.searchParams.has(PD_TOKEN_QUERY_PARAM)) target.searchParams.set(PD_TOKEN_QUERY_PARAM, state.pdToken);
	return target.search !== before;
}
/** Removes the storefront's Page Designer transport params (`pdMode`, `pdToken`) from a URL. */
function stripPageDesignerParams(href) {
	const url = new URL(href);
	if (!url.searchParams.has(PD_MODE_TRANSPORT_PARAM) && !url.searchParams.has(PD_TOKEN_QUERY_PARAM)) return href;
	url.searchParams.delete(PD_MODE_TRANSPORT_PARAM);
	url.searchParams.delete(PD_TOKEN_QUERY_PARAM);
	return url.href;
}
const REDIRECT_STATUSES = new Set([
	301,
	302,
	303,
	307,
	308
]);
/**
* Returns `response` with its same-origin redirect `Location` carrying Page Designer mode from
* `request`. `publicOrigin` resolves absolute Locations when the app sits behind a proxy whose
* public origin differs from `request.url`. Returns the response unchanged for shopper traffic.
*/
function preservePageDesignerRedirect(request, response, publicOrigin) {
	if (!REDIRECT_STATUSES.has(response.status)) return response;
	const location = response.headers.get("Location");
	if (!location) return response;
	const requestUrl = new URL(request.url);
	const current = publicOrigin ? new URL(requestUrl.pathname + requestUrl.search, publicOrigin) : requestUrl;
	const state = getPageDesignerUrlState(current);
	if (!state) return response;
	const isRelative = !/^[a-z][a-z\d+.-]*:|^\/\//i.test(location);
	const target = new URL(location, current);
	if (!applyPageDesignerParams(target, current.origin, state, { includeToken: true })) return response;
	const queryStart = location.search(/[?#]/);
	const path = queryStart === -1 ? location : location.slice(0, queryStart);
	const rewritten = isRelative ? `${path}${target.search}${target.hash}` : target.toString();
	try {
		response.headers.set("Location", rewritten);
		return response;
	} catch {
		const headers = new Headers(response.headers);
		headers.set("Location", rewritten);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}
}

//#endregion
export { stripPageDesignerParams as i, applyPageDesignerParams as n, preservePageDesignerRedirect as r, PD_TOKEN_QUERY_PARAM as t };
//# sourceMappingURL=pageDesignerUrl.js.map