import { i as registerCloudflareRequestScopeGetter, n as markLocalCloudflareContext, r as registerCloudflareContextGetter } from "./cloudflare-wire.js";
import { createContext } from "react-router";
import { AsyncLocalStorage } from "node:async_hooks";

//#region src/cloudflare/types.ts
/**
* Router context key — populated by the Cloudflare entry
* (production: platform-generated entry module; local dev: the
* SDK-hosted Cloudflare entry under `import.meta.env.DEV`). Template loaders and
* middleware read it via `context.get(cloudflareContextKey)`.
*/
const cloudflareContextKey = createContext(null);

//#endregion
//#region src/cloudflare/realm-config-error.ts
/**
* Type guard for {@link RealmConfigError} — true when `error` carries
* an own `phase` property of `'config'` or `'config_unavailable'`.
*
* The platform latches this failure and renders its own white-label
* response regardless of what happens on this side, so Cloudflare-path code
* must let a phase-tagged error propagate rather than converting it to
* a generic fallback or a template-rendered error page: catch it only
* to log, then rethrow.
*/
function isRealmConfigError(error) {
	if (!error || typeof error !== "object" || !Object.hasOwn(error, "phase")) return false;
	const { phase } = error;
	return phase === "config" || phase === "config_unavailable";
}

//#endregion
//#region src/cloudflare/scapi-fetch.ts
/**
* Direct SCAPI fetch used by local dev. In production the platform edge layer
* routes through the SCAPI proxy transport; locally we hit SCAPI over
* ordinary outbound HTTPS (the Cloudflare runtime supports this natively).
*
* `scapiPath` is normalized to always start with `/` so callers can pass
* either form (`/checkout/orders` or `checkout/orders`) without producing
* a malformed `${baseUrl}path` URL.
*/
async function fetchScapiRaw(scapi, scapiPath, options) {
	const normalizedPath = scapiPath.startsWith("/") ? scapiPath : `/${scapiPath}`;
	const url = `${scapi.baseUrl}${normalizedPath}`;
	const headers = {
		...options?.headers,
		host: new URL(scapi.baseUrl).host
	};
	if (options?.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;
	return fetch(url, {
		method: options?.method ?? "GET",
		headers,
		body: options?.body
	});
}

//#endregion
//#region src/cloudflare/local.ts
/**
* Local-dev implementation of `CloudflarePlatformContext`. Lives in the runtime SDK so
* the SDK-hosted Cloudflare entry can use it for its dev branch.
*
* Intentionally small:
* 1. `fetchScapi` — direct HTTPS to SCAPI (no proxy transport in local
*    dev), forwarding the caller's `Authorization` header.
* 2. Getters — site/locale/currency/org/domain/shortCode from env+request.
*
* Auth is NOT owned here, locally or in production: the SDK's standard SLAS
* helpers run in the user worker. Locally, the SLAS client secret comes from
* `COMMERCE_API_SLAS_SECRET` in the project's `.dev.vars` file, which the local
* Cloudflare emulator exposes on the worker `env` the same way the deployed
* secret binding is.
*/
var LocalCloudflarePlatformContext = class LocalCloudflarePlatformContext {
	init;
	constructor(init) {
		this.init = init;
		markLocalCloudflareContext(this);
	}
	static async fromFetch(args) {
		const { request, env, ctx } = args;
		const url = new URL(request.url);
		return new LocalCloudflarePlatformContext({
			env,
			ctx,
			scapi: resolveScapiConfig(env, requireEnv(env, "COMMERCE_API_ORG_ID")),
			siteId: args.siteId ?? (typeof env.PUBLIC_SITE_ID === "string" ? env.PUBLIC_SITE_ID : "RefArch"),
			locale: args.locale ?? detectLocaleFromPath(url.pathname) ?? "en-US",
			currency: args.currency ?? "USD",
			correlationId: request.headers.get("correlation-id") ?? crypto.randomUUID(),
			appConfig: args.appConfig ?? null
		});
	}
	/**
	* Templates build SCAPI clients via `createApiClients(context)` at the
	* loader layer, not through this getter, so local dev does not implement it.
	*/
	getClients() {
		throw new Error("LocalCloudflarePlatformContext.getClients() is not used in local dev — template loaders call createApiClients(context) directly.");
	}
	getSiteId() {
		return this.init.siteId;
	}
	getLocale() {
		return this.init.locale;
	}
	getCurrency() {
		return this.init.currency;
	}
	getCorrelationId() {
		return this.init.correlationId;
	}
	getAppConfig() {
		return this.init.appConfig;
	}
	getOrgId() {
		return this.init.scapi.orgId;
	}
	getScapiDomain() {
		return new URL(this.init.scapi.baseUrl).host;
	}
	getScapiShortCode() {
		return this.init.scapi.shortCode;
	}
	/** Direct HTTPS to SCAPI. The caller's `Authorization` header is forwarded unchanged, as the platform does. */
	fetchScapi(path, options) {
		return fetchScapiRaw(this.init.scapi, path, {
			method: (options?.method ?? "GET").toUpperCase(),
			headers: options?.headers,
			body: options?.body
		});
	}
};
function detectLocaleFromPath(pathname) {
	const segment = pathname.split("/").filter(Boolean)[0];
	if (!segment) return null;
	return /^[a-z]{2}[-_][A-Z]{2}$/.test(segment) ? segment.replace("_", "-") : null;
}
function requireEnv(env, key) {
	const value = env[key];
	if (typeof value !== "string" || value.length === 0) throw new Error(`LocalCloudflarePlatformContext: missing required env var \`${String(key)}\`. Set it in your .env (see .env.default) and restart \`sfnext cloudflare dev\`.`);
	return value;
}
/**
* Resolve the request's `ScapiConfig` from env — the one place
* `fromFetch` derives `baseUrl` / `shortCode` / `slasClientId`.
*
* `SCAPI_PROXY_HOST`, when set, already IS the full SCAPI/SLAS base URL
* (mirrors MRT's `getScapiBaseUrl()` in `packages/template/src/lib/utils.ts`
* and `storefront-next-dev`'s `getCommerceCloudApiUrl()`) — in that case
* `COMMERCE_API_SHORT_CODE` is not required. If present it's carried
* through only for display (`getScapiShortCode()`); if absent,
* `getScapiShortCode()` returns `undefined` — this proxied realm simply
* has no short code, matching MRT's behavior in the same situation.
* Either way it plays no part in building `baseUrl`. Without a proxy
* host, `COMMERCE_API_SHORT_CODE` is required and `baseUrl` falls back
* to the public SCAPI host.
*/
function resolveScapiConfig(env, orgId) {
	const proxyHost = requireScapiProxyHost(env);
	const shortCode = proxyHost ? typeof env.COMMERCE_API_SHORT_CODE === "string" ? env.COMMERCE_API_SHORT_CODE : void 0 : requireEnv(env, "COMMERCE_API_SHORT_CODE");
	return {
		orgId,
		shortCode,
		baseUrl: proxyHost ?? `https://${shortCode}.api.commercecloud.salesforce.com`,
		slasClientId: typeof env.COMMERCE_API_CLIENT_ID === "string" ? env.COMMERCE_API_CLIENT_ID : void 0
	};
}
/**
* Validate and return the configured `SCAPI_PROXY_HOST`, or `null` when
* unset — callers fall back to the derived default
* `https://${shortCode}.api.commercecloud.salesforce.com`.
*
* Must be an exact origin: `new URL(value).origin === value` and
* `protocol === 'https:'`. `origin` never carries a path, query, hash,
* userinfo, or trailing slash, so comparing it back against the raw
* value rejects all of those in one check; a port is allowed (it's part
* of `origin`).
*
* Also guards the rename: if the old `SCAPI_DOMAIN` var is still set,
* throws instead of silently falling back to the public default, since
* `SCAPI_DOMAIN` is no longer read at all.
*
* @env SCAPI_PROXY_HOST - optional. Full SCAPI/SLAS origin override
*   (scheme + host, no path, query, or trailing slash). Example:
*   `'https://scapi.example.com'`. When
*   unset, the default public SCAPI host is derived from
*   `COMMERCE_API_SHORT_CODE` instead.
*/
function requireScapiProxyHost(env) {
	if (typeof env.SCAPI_DOMAIN === "string" && env.SCAPI_DOMAIN.trim().length > 0) throw new Error("LocalCloudflarePlatformContext: SCAPI_DOMAIN is no longer read. Rename it to SCAPI_PROXY_HOST, using the full https:// origin form (e.g. \"https://scapi.example.com\"), not the bare domain it used to hold.");
	const raw = typeof env.SCAPI_PROXY_HOST === "string" ? env.SCAPI_PROXY_HOST.trim() : "";
	if (!raw) return null;
	let url;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is not a valid URL. Expected a full https origin with no path, query, hash, or trailing slash (e.g. "https://scapi.example.com").`);
	}
	if (url.protocol !== "https:" || url.origin !== raw) throw new Error(`LocalCloudflarePlatformContext: SCAPI_PROXY_HOST "${raw}" is invalid. Expected a full https origin with no path, query, hash, or trailing slash (e.g. "https://scapi.example.com").`);
	return raw;
}

//#endregion
//#region src/cloudflare/registry.ts
const storage = new AsyncLocalStorage();
/**
* Run `fn` with `platformContext` available to every async descendant via
* {@link getCloudflareContext}. Called once per request from
* `createCloudflareWorker.fetch`; the store is automatically cleared when the
* promise settles.
*
* `scope` carries server-only per-request values read from the incoming request (the shopper's IP). It lives only
* in this request's async context.
*
* On MRT this function is never invoked — `createCloudflareWorker` is the
* Cloudflare-only entry — so MRT consumers always see `getCloudflareContext()`
* return `undefined`.
*/
function runWithCloudflareContext(platformContext, fn, scope = {}) {
	return storage.run({
		platformContext,
		scope
	}, fn);
}
/**
* Read the Cloudflare context registered for the current request. Returns
* `undefined` when called outside a Cloudflare request (MRT runtime, top-level
* module evaluation, tests that haven't wrapped the call site in
* `runWithCloudflareContext`).
*
* Consumers MUST be prepared for `undefined` — receiving it is the
* signal "no Cloudflare integration available, fall through to default
* behavior." Throwing on absence would couple every consumer to the
* Cloudflare runtime.
*/
function getCloudflareContext() {
	return storage.getStore()?.platformContext;
}
/** Read the request scope registered with {@link runWithCloudflareContext}, or `undefined` outside one. */
function getCloudflareRequestScope() {
	return storage.getStore()?.scope;
}
registerCloudflareContextGetter(getCloudflareContext);
registerCloudflareRequestScopeGetter(getCloudflareRequestScope);

//#endregion
export { LocalCloudflarePlatformContext, cloudflareContextKey, fetchScapiRaw, getCloudflareContext, getCloudflareRequestScope, isRealmConfigError, runWithCloudflareContext };
//# sourceMappingURL=cloudflare.js.map