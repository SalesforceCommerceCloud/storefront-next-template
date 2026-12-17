import { n as PD_MODE_TRANSPORT_PARAM } from "./modeDetection.js";
import { n as applyPageDesignerParams, t as PD_TOKEN_QUERY_PARAM } from "./pageDesignerUrl.js";

//#region src/design/react/core/patchApisForPageDesignerParams.ts
/**
* Keeps Page Designer mode on every same-origin request the storefront makes from the browser, so the
* server keeps applying iframe cookie and framing policy after the first page load:
*
* - `history.pushState` / `replaceState`: client navigations keep `pdMode` and `pdToken` in the address
*   bar, so back/forward and "Reload frame" stay in mode.
* - `fetch`: router data requests, fetchers, actions and app fetches get `pdMode`. Only router loader
*   requests (GET `*.data`) also get `pdToken`, since loaders are what read Page Designer content.
* - Link clicks and form submissions the router doesn't handle (raw anchors, rich-text content, native
*   forms) get `pdMode` and `pdToken` before the browser navigates.
* - Full page loads from script (`window.location.href = ...`, `location.assign`, `location.replace`) are
*   restarted with `pdMode` and `pdToken`, in browsers with the Navigation API.
*
* Only active while the storefront runs inside Page Designer. Returns a function that removes it.
* Not covered: `window.location` assignments in browsers without the Navigation API,
* `navigator.sendBeacon`, `XMLHttpRequest`, and code that keeps its own reference to `fetch`,
* `pushState` or `replaceState` (e.g. `const f = window.fetch`) taken before this runs.
* `PageDesignerProvider` installs it after the first render. React Router looks these up on
* each call, so its requests are covered.
*/
function patchApisForPageDesignerParams(win, state) {
	const { history, document } = win;
	const origin = win.location.origin;
	if (win.location.protocol !== "http:" && win.location.protocol !== "https:") return noop;
	const withParams = (input, includeToken) => {
		const target = new URL(input, win.location.href);
		return applyPageDesignerParams(target, origin, state, { includeToken: typeof includeToken === "boolean" ? includeToken : includeToken.method.toUpperCase() === "GET" && target.pathname.endsWith(".data") }) ? target.href : null;
	};
	const originalPushState = history.pushState;
	const originalReplaceState = history.replaceState;
	const wrapHistory = (original) => function(data, unused, url) {
		const next = url == null ? url : withParams(url, true) ?? url;
		return original.call(this, data, unused, next);
	};
	const pushState = wrapHistory(originalPushState);
	const replaceState = wrapHistory(originalReplaceState);
	history.pushState = pushState;
	history.replaceState = replaceState;
	const originalFetch = win.fetch;
	const fetchWithMode = async (input, init) => {
		if (input instanceof Request) {
			const next$1 = withParams(input.url, { method: init?.method ?? input.method });
			if (!next$1) return originalFetch.call(win, input, init);
			const hasBody = input.method !== "GET" && input.method !== "HEAD";
			const copy = new Request(next$1, {
				method: input.method,
				headers: input.headers,
				body: hasBody ? await input.blob() : void 0,
				credentials: input.credentials,
				cache: input.cache,
				redirect: input.redirect,
				referrer: input.referrer,
				integrity: input.integrity,
				keepalive: input.keepalive,
				signal: input.signal
			});
			return originalFetch.call(win, copy, init);
		}
		const next = withParams(input, { method: init?.method ?? "GET" });
		return originalFetch.call(win, next ?? input, init);
	};
	win.fetch = fetchWithMode;
	const onClick = (event) => {
		if (event.defaultPrevented || event.button !== 0) return;
		const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
		if (!anchor || anchor.hasAttribute("download")) return;
		const target = anchor.getAttribute("target");
		if (target && target !== "_self") return;
		const next = withParams(new URL(anchor.getAttribute("href") ?? "", document.baseURI), true);
		if (next) anchor.setAttribute("href", next);
	};
	const onSubmit = (event) => {
		if (event.defaultPrevented) return;
		const form = event.target;
		const method = (event.submitter?.getAttribute("formmethod") ?? form.method).toLowerCase();
		if (method === "dialog") return;
		if (method === "get") {
			if (new URL(event.submitter?.getAttribute("formaction") ?? form.action, win.location.href).origin !== origin) return;
			addHiddenField(form, PD_MODE_TRANSPORT_PARAM, state.mode);
			if (state.pdToken) addHiddenField(form, PD_TOKEN_QUERY_PARAM, state.pdToken);
			return;
		}
		if (event.submitter?.hasAttribute("formaction")) {
			const next$1 = withParams(event.submitter.getAttribute("formaction"), true);
			if (next$1) event.submitter.setAttribute("formaction", next$1);
			return;
		}
		const next = withParams(form.action, true);
		if (next) form.action = next;
	};
	document.addEventListener("click", onClick);
	document.addEventListener("submit", onSubmit);
	const navigation = win.navigation;
	const onNavigate = (event) => {
		if (!event.cancelable || event.hashChange || event.formData || event.downloadRequest != null) return;
		if (event.navigationType !== "push" && event.navigationType !== "replace") return;
		const next = withParams(event.destination.url, true);
		if (!next) return;
		event.preventDefault();
		if (event.navigationType === "replace") win.location.replace(next);
		else win.location.assign(next);
	};
	navigation?.addEventListener("navigate", onNavigate);
	return () => {
		if (history.pushState === pushState) history.pushState = originalPushState;
		if (history.replaceState === replaceState) history.replaceState = originalReplaceState;
		if (win.fetch === fetchWithMode) win.fetch = originalFetch;
		document.removeEventListener("click", onClick);
		document.removeEventListener("submit", onSubmit);
		navigation?.removeEventListener("navigate", onNavigate);
	};
}
const noop = () => {};
function addHiddenField(form, name, value) {
	if (form.elements.namedItem(name)) return;
	const input = form.ownerDocument.createElement("input");
	input.type = "hidden";
	input.name = name;
	input.value = value;
	form.appendChild(input);
}

//#endregion
export { patchApisForPageDesignerParams };
//# sourceMappingURL=patchApisForPageDesignerParams.js.map