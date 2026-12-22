//#region src/scapi-client/cloudflare-wire.ts
const STATE_KEY = Symbol.for("@salesforce/storefront-next-runtime/edge-wire");
const globalSlots = globalThis;
const state = globalSlots[STATE_KEY] ??= {
	getter: void 0,
	localContexts: /* @__PURE__ */ new WeakSet()
};
function registerCloudflareContextGetter(fn) {
	state.getter = fn;
}
function getCloudflareContext() {
	return state.getter?.();
}
function registerCloudflareRequestScopeGetter(fn) {
	state.scopeGetter = fn;
}
/**
* Marks a context as a local-dev stand-in (not a deployed platform context). Tracked in a WeakSet
* rather than by a property check: the deployed platform context is a remote-call stub, so any
* property read on it returns a truthy stub.
*/
function markLocalCloudflareContext(ctx) {
	state.localContexts.add(ctx);
}
/** True only when a deployed platform Cloudflare context is active for this request. */
function isCloudflareRemote() {
	const ctx = getCloudflareContext();
	return ctx !== void 0 && !state.localContexts.has(ctx);
}

//#endregion
export { registerCloudflareRequestScopeGetter as i, markLocalCloudflareContext as n, registerCloudflareContextGetter as r, isCloudflareRemote as t };
//# sourceMappingURL=cloudflare-wire.js.map