import { i as registerCloudflareContextGetter, r as markLocalCloudflareContext, t as getCloudflareContext$1 } from "./cloudflare-wire.js";
import { t as getWorkspaceSlasOrgId } from "./workspace2.js";
import { createContext } from "react-router";
import createBaseClient, { createQuerySerializer } from "openapi-fetch";
import "jose";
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
//#region src/scapi-client/cache-config.ts
const STATE_KEY = Symbol.for("@salesforce/storefront-next-runtime/cache-config");
const globalSlots = globalThis;
const state = globalSlots[STATE_KEY] ??= {
	family: {},
	operation: {}
};
/**
* Replace the active overrides. Idempotent — call as many times as
* needed at init; later calls overwrite earlier ones. Pass empty
* objects (or omit) to clear.
*/
function setCacheOverrides(overrides) {
	state.family = { ...overrides.familyDefaults ?? {} };
	state.operation = { ...overrides.operationDefaults ?? {} };
}
/** Read the family-level override for a family, or `undefined`. */
function getCacheFamilyOverride(family) {
	return state.family[family];
}
/** Read the operation-level override for a qualified `family.op` key, or `undefined`. */
function getCacheOperationOverride(operationKey) {
	return state.operation[operationKey];
}
/**
* Backwards-compat wrapper for callers (LocalCloudflarePlatformContext init,
* platform edge wrapper) that previously called
* `setCacheFamilyOverrides`. Forwards into the unified
* {@link setCacheOverrides} with only the family map populated.
*
* @deprecated Use {@link setCacheOverrides} directly.
*/
function setCacheFamilyOverrides(overrides) {
	setCacheOverrides({ familyDefaults: overrides });
}

//#endregion
//#region src/scapi-client/ApiError.ts
/**
* Custom error class for API errors
*
* This error is thrown when an API request returns a non-2xx status code.
* It includes comprehensive information about the error including the parsed
* and raw response bodies, headers, status code, and request details.
*
* The error body is always typed as ErrorDetail (RFC 7807), which matches
* the standard error format used by Salesforce Commerce APIs. If the response
* cannot be parsed as JSON, an empty ErrorDetail object is returned.
*
* @example
* ```typescript
* try {
*   const { data } = await client.getProduct({ params: { path: { id: 'invalid' } } });
* } catch (error) {
*   if (error instanceof ApiError) {
*     console.log(error.status); // 404
*     console.log(error.statusText); // "Not Found"
*     console.log(error.body.title); // "Product Not Found" (always typed!)
*     console.log(error.body.detail); // Detailed error message (always typed!)
*     console.log(error.rawBody); // Raw response text
*     console.log(error.headers.get('content-type')); // Access headers
*     console.log(error.url); // Request URL
*     console.log(error.method); // HTTP method
*   }
* }
* ```
*/
var ApiError = class ApiError extends Error {
	/**
	* HTTP status code (e.g., 404, 500)
	*/
	status;
	/**
	* HTTP status text (e.g., "Not Found", "Internal Server Error")
	*/
	statusText;
	/**
	* Response headers
	*/
	headers;
	/**
	* Parsed response body as ErrorDetail
	* Automatically parsed from JSON if the response is valid JSON.
	* If parsing fails, returns an empty ErrorDetail object with empty strings.
	*/
	body;
	/**
	* Raw response body as text
	* Useful for debugging when the body couldn't be parsed as JSON
	*/
	rawBody;
	/**
	* Request URL that caused the error
	*/
	url;
	/**
	* HTTP method used for the request (e.g., "GET", "POST")
	*/
	method;
	/**
	* Creates an ApiError instance
	*
	* @param options - Error details
	* @param options.status - HTTP status code
	* @param options.statusText - HTTP status message
	* @param options.headers - Response headers
	* @param options.body - Parsed response body as ErrorDetail
	* @param options.rawBody - Raw response body text
	* @param options.url - Request URL
	* @param options.method - HTTP method
	*/
	constructor(options) {
		const message = `API Error ${options.status}: ${options.statusText} (${options.method} ${options.url})`;
		super(message);
		this.name = "ApiError";
		this.status = options.status;
		this.statusText = options.statusText;
		this.headers = options.headers;
		this.body = options.body;
		this.rawBody = options.rawBody;
		this.url = options.url;
		this.method = options.method;
		if (Error.captureStackTrace) Error.captureStackTrace(this, ApiError);
	}
	/**
	* Returns a JSON representation of the error
	* Useful for logging and debugging
	*/
	toJSON() {
		return {
			name: this.name,
			message: this.message,
			status: this.status,
			statusText: this.statusText,
			body: this.body,
			rawBody: this.rawBody,
			url: this.url,
			method: this.method,
			headers: Object.fromEntries(this.headers.entries())
		};
	}
};

//#endregion
//#region src/scapi-client/AuthTokenInvalidError.ts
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
var AuthTokenInvalidError = class extends Error {
	constructor(message = "Access token is invalid or revoked") {
		super(message);
		this.name = "AuthTokenInvalidError";
	}
};

//#endregion
//#region src/scapi-client/constants.ts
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
* Path patterns for SLAS authentication endpoints.
* These endpoints handle their own authentication (Basic auth, PKCE, etc.)
* and should NOT have Bearer tokens auto-injected by middleware.
*
* Use with URL.pathname.includes() to check if a request targets a SLAS auth endpoint.
*
* @example
* ```typescript
* const isSlasAuthEndpoint = SLAS_AUTH_ENDPOINTS.some(path => url.pathname.includes(path));
* if (isSlasAuthEndpoint) {
*     // Skip Bearer token injection - endpoint handles its own auth
*     return request;
* }
* ```
*/
const SLAS_AUTH_ENDPOINTS = [
	"/oauth2/token",
	"/oauth2/authorize",
	"/oauth2/logout",
	"/oauth2/login",
	"/oauth2/passwordless",
	"/oauth2/password",
	"/oauth2/session-bridge",
	"/oauth2/trusted-agent",
	"/oauth2/trusted-system",
	"/oauth2/revoke",
	"/oauth2/introspect",
	"/oauth2/webauthn"
];

//#endregion
//#region src/scapi-client/tiered-promise.ts
/**
* Build a TieredPromise around a launcher. The returned object is both
* awaitable (behaves like `Promise<T>`) and has tier-selector methods.
*
*   - First access to `.then`/`.catch`/`.finally` launches with no
*     explicit tier (platform default applies).
*   - First tier-method call launches with that tier (and any
*     overrides).
*   - Once launched, further tier-method calls throw.
*   - `.then()` after launch re-uses the stored promise (no double
*     fetch).
*/
function createTieredPromise(launcher) {
	let launched = false;
	let resolved = null;
	let chosenTier;
	function launch(tier, overrides) {
		if (launched) throw new Error(`TieredPromise: tier already set to "${chosenTier ?? "(default)"}". Cannot change to "${tier ?? "(default)"}" after the request has been dispatched. Call at most one of .shared/.segment/.session/.realtime (or aliases) per operation, and do so before awaiting the result.`);
		launched = true;
		chosenTier = tier;
		resolved = launcher(tier, overrides);
		return resolved;
	}
	function ensureLaunchedForAwait() {
		if (!launched) {
			launched = true;
			chosenTier = void 0;
			resolved = launcher(void 0);
		}
		return resolved;
	}
	const sharedFn = (overrides) => launch("shared", overrides);
	const sessionFn = (overrides) => launch("session", overrides);
	const realtimeFn = () => launch("realtime");
	const segmentFn = (overrides) => launch("segment", overrides);
	return {
		then(onfulfilled, onrejected) {
			return ensureLaunchedForAwait().then(onfulfilled, onrejected);
		},
		catch(onrejected) {
			return ensureLaunchedForAwait().catch(onrejected);
		},
		finally(onfinally) {
			return ensureLaunchedForAwait().finally(onfinally);
		},
		shared: sharedFn,
		segment: segmentFn,
		session: sessionFn,
		realtime: realtimeFn,
		regional: sharedFn,
		group: segmentFn,
		privateCache: sessionFn,
		nocache: realtimeFn,
		get [Symbol.toStringTag]() {
			return "Promise";
		}
	};
}

//#endregion
//#region src/scapi-client/tier-channel.ts
const TIER_CHANNEL = Symbol("sfnext.tierChannel");
/**
* Build a one-shot, per-call openapi-fetch middleware that stamps
* `override` onto whatever `Request` instance it receives. Pass it via
* `fetchOptions.middleware: [createTierChannelMiddleware(override)]` —
* passing it to `.use()` instead would apply it to every call the
* client ever makes.
*/
function createTierChannelMiddleware(override) {
	return { onRequest({ request }) {
		request[TIER_CHANNEL] = override;
	} };
}
/** Read back the override stamped by {@link createTierChannelMiddleware}, or `undefined` if none was set. */
function readTierChannelOverride(request) {
	return request[TIER_CHANNEL];
}

//#endregion
//#region src/scapi-client/createClient.ts
/**
* Build request options by applying global request parameters as defaults.
*
* This function specifically places:
* - organizationId into params.path
* - siteId and locale into params.query
*
* Caller-provided values take precedence over global defaults, allowing
* overrides when needed while reducing boilerplate for the common case.
*
* @param options - The options provided by the caller (may be undefined)
* @param globalParams - The global request parameters containing organizationId, siteId, and locale
* @returns Options with global values applied as defaults
*/
function buildRequestOptions(options, globalParams) {
	if (!globalParams) return options;
	return {
		...options,
		params: {
			...options?.params,
			path: {
				organizationId: globalParams.organizationId,
				...options?.params?.path
			},
			query: {
				siteId: globalParams.siteId,
				...globalParams.locale ? { locale: globalParams.locale } : {},
				...options?.params?.query
			}
		}
	};
}
const isSlasAuthResponse = (pathname) => !pathname.includes("/oauth2/webauthn/passkey") && SLAS_AUTH_ENDPOINTS.some((path) => pathname.includes(path));
const isTokenInvalidExemptResponse = (url) => {
	try {
		return isSlasAuthResponse(new URL(url).pathname);
	} catch {
		return isSlasAuthResponse(url);
	}
};
const isOtpEndpoint = (url) => {
	try {
		return new URL(url).pathname.includes("/oauth2/otp/");
	} catch {
		return url.includes("/oauth2/otp/");
	}
};
/**
* Create a proxied client with operation methods
*
* This function wraps an openapi-fetch client with a JavaScript Proxy that
* intercepts property access. When an operation method is called, it:
*
* 1. Looks up the operation in the operation map
* 2. Extracts the HTTP method (m) and path (b + s)
* 3. Reconstructs the full path from base + suffix
* 4. Calls the appropriate client method with the path and options
*
* Operation format uses abbreviated keys for bundle size optimization:
* - m: HTTP method (GET, POST, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* All other property accesses (like .use(), .eject(), etc.) are passed
* through to the original client unchanged.
*
* @typeParam TClient - The openapi-fetch Client type
* @typeParam TOperations - The operation map type
*
* @param client - The base openapi-fetch client instance
* @param operations - The operation map object (generated at build time)
* @param globalParams - Optional global request parameters to merge into every call (organizationId, siteId)
* @returns A proxied client with operation methods
*
* @example
* ```typescript
* import createClient from 'openapi-fetch';
* import { operations } from './generated/shopper-products-v1.operations';
* import type { paths } from './generated/shopper-products-v1';
*
* const baseClient = createClient<paths>({ baseUrl: 'https://api.example.com' });
*
* // Without global params - caller must provide organizationId and siteId
* const client = createClient(baseClient, operations);
*
* // With global params - organizationId and siteId are automatically merged
* const clientWithGlobalParams = createClient(baseClient, operations, {
*   organizationId: 'f_ecom_xxx',
*   siteId: 'RefArch'
* });
*
* // Now you can call operations without passing organizationId/siteId:
* const response = await clientWithGlobalParams.getCategories({
*   params: {
*     query: { ids: ['root'] }
*   }
* });
* ```
*/
function createClient(client, operations$18, globalParams, options) {
	return new Proxy(client, { get(target, prop) {
		if (typeof prop === "string" && prop in operations$18) {
			const { m: method, b: base, s: suffix } = operations$18[prop];
			const path = base + suffix;
			const operationKey = options?.clientKey ? `${options.clientKey}.${prop}` : void 0;
			return function(callOptions) {
				return createTieredPromise(async (tier, tierOverrides) => {
					const opOverride = operationKey ? getCacheOperationOverride(operationKey) : void 0;
					return executeOperation({
						target,
						method,
						path,
						callOptions,
						globalParams,
						options,
						tier: tier ?? opOverride?.tier,
						tierOverrides: tier !== void 0 || tierOverrides !== void 0 ? tierOverrides : opOverride ? {
							freshMs: opOverride.freshMs,
							staleMs: opOverride.staleMs
						} : void 0
					});
				});
			};
		}
		if (prop === "use" || prop === "eject") {
			const value = target[prop];
			if (typeof value === "function") return value.bind(target);
			return value;
		}
	} });
}
/**
* Execute one operation call. Extracted from the proxy `get` trap so
* the per-call TieredPromise launcher can defer the fetch and attach
* the tier/TTL override onto the tier channel (see `tier-channel.ts`)
* before dispatch.
*/
async function executeOperation(args) {
	const { target, method, path, callOptions, globalParams, options, tier, tierOverrides } = args;
	const httpMethod = method.toUpperCase();
	const clientMethod = target[httpMethod];
	if (typeof clientMethod !== "function") throw new Error(`Client method ${httpMethod} not found. This is likely a bug in the proxy client.`);
	let mergedOptions = buildRequestOptions(callOptions, globalParams);
	if (tier !== void 0 || tierOverrides !== void 0) {
		const channelMiddleware = createTierChannelMiddleware({
			...tier !== void 0 && { tier },
			...tierOverrides?.freshMs !== void 0 && { freshMs: tierOverrides.freshMs },
			...tierOverrides?.staleMs !== void 0 && { staleMs: tierOverrides.staleMs }
		});
		mergedOptions = {
			...mergedOptions ?? {},
			middleware: [...mergedOptions?.middleware ?? [], channelMiddleware]
		};
	}
	const result = mergedOptions !== void 0 ? await clientMethod.call(target, path, mergedOptions) : await clientMethod.call(target, path);
	const manualAuthorizationRedirect = mergedOptions?.redirect === "manual" && result.response.status === 303 && /\/oauth2\/(?:authorize|login|trusted-agent\/authorize)$/.test(path);
	if (result.error !== void 0 && !manualAuthorizationRedirect) {
		const response = result.response;
		if (response.status === 401 && !isTokenInvalidExemptResponse(response.url) && !isOtpEndpoint(response.url)) {
			options?.onAuthTokenInvalid?.(response);
			throw new AuthTokenInvalidError();
		}
		const parsedError = result.error;
		let body;
		if (parsedError && typeof parsedError === "object" && "type" in parsedError && "title" in parsedError && "detail" in parsedError) body = parsedError;
		else body = {
			type: "Unknown Error",
			title: response.statusText || "API Error",
			detail: `The API returned a ${response.status} error. See rawBody for details.`
		};
		let rawBody;
		try {
			rawBody = typeof parsedError === "string" ? parsedError : JSON.stringify(parsedError);
		} catch {
			rawBody = String(parsedError);
		}
		throw new ApiError({
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
			body,
			rawBody,
			url: response.url,
			method: httpMethod
		});
	}
	return {
		data: result.data,
		response: result.response
	};
}

//#endregion
//#region src/scapi-client/defaultQuerySerializer.ts
/**
* Parameters that should use repeated format (explode: true)
* e.g., refine=price=(0..10)&refine=c_refinementColor=green
*/
const EXPLODED_PARAMS = ["refine"];
/**
* Parameters that need automatic grouping by attribute ID
* These parameters accept arrays like ['attrId=val1', 'attrId=val2', 'otherId=val3']
* and group same attributes: ['attrId=val1|val2', 'otherId=val3']
*/
const GROUPED_PARAMS = ["refine"];
/**
* Characters SCAPI treats as reserved inside a resource identifier value and expects to be
* double-encoded: comma (its id-list separator) and percent (its escape char).
* See https://developer.salesforce.com/docs/commerce/commerce-api/guide/url-encode.html
*
* openapi-fetch percent-encodes each value exactly once and joins multiple ids with a raw
* comma. SCAPI decodes a comma-joined list once and only then splits on comma, so a comma or
* percent that belongs to an id's value has to be encoded a second time here to survive that
* decode intact. We encode "%" before "," so the "%" introduced for a comma is not re-encoded;
* openapi-fetch's own encodeURIComponent pass then produces the final %252C / %2525 sequences.
* The comma openapi-fetch inserts between list elements is left untouched and stays the
* single-encoded separator SCAPI expects.
*/
function encodeScapiReservedChars(value) {
	return String(value).replace(/%/g, "%25").replace(/,/g, "%2C");
}
/**
* Groups refinement-style parameters by attribute ID
* e.g., ['c_color=Black', 'c_color=Green', 'price=(0..20)']
*    => ['c_color=Black|Green', 'price=(0..20)']
*/
function groupByAttribute(values) {
	const groupMap = /* @__PURE__ */ new Map();
	for (const item of values) {
		const separatorIndex = item.indexOf("=");
		if (separatorIndex === -1) continue;
		const attrId = item.substring(0, separatorIndex);
		const attrValue = item.substring(separatorIndex + 1);
		if (!groupMap.has(attrId)) groupMap.set(attrId, []);
		const attrValues = groupMap.get(attrId);
		if (attrValues) attrValues.push(attrValue);
	}
	return Array.from(groupMap.entries()).map(([attrId, attrValues]) => `${attrId}=${attrValues.join("|")}`);
}
/**
* Default query serializer for Commerce Cloud APIs
* - Most arrays use comma-separated format (explode: false)
*   e.g., expand=promotions,variations,prices
* - Certain parameters use repeated format (explode: true)
*   e.g., refine=price=(0..10)&refine=c_refinementColor=green
* - Some parameters are automatically grouped by attribute ID before serialization
*   e.g., ['c_color=Black', 'c_color=Green'] => 'c_color=Black|Green'
*/
function defaultQuerySerializer(queryParams) {
	if (!queryParams || typeof queryParams !== "object") return "";
	const defaultSerializer = createQuerySerializer({ array: {
		style: "form",
		explode: false
	} });
	const explodedSerializer = createQuerySerializer({ array: {
		style: "form",
		explode: true
	} });
	const queryString = [];
	for (const [name, value] of Object.entries(queryParams)) {
		if (value === void 0 || value === null) continue;
		let processedValue = value;
		if (GROUPED_PARAMS.includes(name) && Array.isArray(value)) processedValue = groupByAttribute(value);
		if (Array.isArray(processedValue)) processedValue = processedValue.map(encodeScapiReservedChars);
		const serialized = (EXPLODED_PARAMS.includes(name) ? explodedSerializer : defaultSerializer)({ [name]: processedValue });
		if (serialized) queryString.push(serialized);
	}
	return queryString.join("&");
}

//#endregion
//#region src/scapi-client/auth/utils.ts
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
* PKCE and authentication utilities using native Web Crypto APIs.
*
* This module provides cryptographic utilities for OAuth 2.0 PKCE flow
* without any external dependencies, using only native browser/Node.js APIs.
*/
/**
* Base64 URL-safe encoding of an ArrayBuffer.
* Converts standard base64 to URL-safe format by replacing +/= characters.
*
* @param buffer - The ArrayBuffer to encode
* @returns URL-safe base64 encoded string
*/
function base64UrlEncode(buffer) {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
/**
* Creates a cryptographically secure random code verifier for PKCE.
*
* Uses native Web Crypto API (crypto.getRandomValues) which provides
* cryptographically secure random values. The output is 128 characters
* using URL-safe alphabet (A-Za-z0-9-_).
*
* @returns A 128-character URL-safe random string suitable for PKCE code_verifier
*/
function createCodeVerifier() {
	const URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	const randomBytes = new Uint8Array(128);
	crypto.getRandomValues(randomBytes);
	let result = "";
	for (let i = 0; i < randomBytes.length; i++) result += URL_ALPHABET[randomBytes[i] % 64];
	return result;
}
/**
* Generates a code challenge from a code verifier using SHA-256.
*
* Uses native Web Crypto API (crypto.subtle.digest) to hash the verifier.
* The result is base64url encoded without padding.
*
* @param codeVerifier - The code verifier to hash
* @returns Promise resolving to the base64url-encoded SHA-256 hash
* @throws Error if code challenge generation fails
*/
async function generateCodeChallenge(codeVerifier) {
	const data = new TextEncoder().encode(codeVerifier);
	const challenge = base64UrlEncode(await crypto.subtle.digest("SHA-256", data));
	if (challenge.length === 0) throw new Error("Problem generating code challenge");
	return challenge;
}
/**
* Parse out the code and usid from a redirect URL.
*
* @param urlString - A URL that contains `code` and `usid` query parameters,
*                    typically returned when calling a Shopper Login endpoint
* @returns An object containing the code and usid
*/
function getCodeAndUsidFromUrl(urlString) {
	const url = new URL(urlString);
	const urlParams = new URLSearchParams(url.search);
	const usid = urlParams.get("usid") ?? "";
	return {
		code: urlParams.get("code") ?? "",
		usid
	};
}
/**
* Creates a Basic Authentication header value from client credentials.
*
* @param clientId - The client ID
* @param clientSecret - The client secret
* @returns The Basic auth header value (e.g., "Basic base64encoded...")
*/
function createBasicAuthHeader(clientId, clientSecret) {
	const credentials = `${clientId}:${clientSecret}`;
	return `Basic ${btoa(credentials)}`;
}
/**
* Creates the SLAS strict client auth header value (`x-slas-client-auth`) from client credentials.
*
* Unlike {@link createBasicAuthHeader}, the value is the raw Base64 encoding with no `Basic ` prefix.
* SLAS validates it on `/oauth2/login`, where `Authorization` already carries the shopper credentials.
*
* @param clientId - The client ID
* @param clientSecret - The client secret
* @returns The raw Base64 encoding of `clientId:clientSecret`
*/
function createSlasClientAuthHeader(clientId, clientSecret) {
	return btoa(`${clientId}:${clientSecret}`);
}
/**
* Extract a cookie value from the Set-Cookie response header.
*
* @param response - The fetch Response object
* @param cookieName - The name of the cookie to extract
* @returns The cookie value if found, undefined otherwise
*
* @example
* ```typescript
* const dwsid = extractCookieFromResponse(response, 'dwsid');
* ```
*/
function extractCookieFromResponse(response, cookieName) {
	const setCookieHeader = response.headers.get("set-cookie");
	if (!setCookieHeader) return void 0;
	const regex = /* @__PURE__ */ new RegExp(`${cookieName}=([^;]+)`);
	return setCookieHeader.match(regex)?.[1];
}

//#endregion
//#region src/scapi-client/auth/index.ts
const FORM_URLENCODED_HEADER = { "Content-Type": "application/x-www-form-urlencoded" };
const COOKIE_DWSID = "dwsid";
/**
* Creates the auth helpers namespace.
*
* This factory function creates an auth namespace with methods for:
* - Guest login (public or private SLAS client)
* - Registered user login with credentials
* - Token refresh
* - Logout
*
* @param config - Configuration containing the ShopperLogin client and auth parameters
* @returns The auth namespace with all authentication methods
*
* @example
* ```typescript
* const auth = createAuthHelpers({
*   shopperLoginClient: clients.shopperLogin,
*   clientId: 'your-client-id',
*   clientSecret: process.env.SLAS_SECRET, // optional, for private client
*   redirectUri: 'https://example.com/callback',
*   organizationId: 'f_ecom_xxx',
*   siteId: 'RefArch',
* });
*
* const tokens = await auth.loginAsGuest();
* ```
*/
function createAuthHelpers(config) {
	const { shopperLoginClient, clientId, clientSecret, redirectUri, siteId, baseUrl, organizationId, proxyHost } = config;
	const isPrivateClient = !!clientSecret;
	/**
	* Adds the dwsid value to TokenResponse (extracted from Set-Cookie header).
	*/
	function addDwsidToTokenData(result) {
		const dwsid = extractCookieFromResponse(result.response, COOKIE_DWSID);
		return {
			...result.data,
			dwsid
		};
	}
	/**
	* Guest login using client_credentials grant.
	* Used for private SLAS clients (with clientSecret) and workspace environments.
	* Authorization header is included only when clientSecret is available.
	*/
	async function loginGuestClientCredentials(options = {}) {
		const { usid, dnt } = options;
		const result = await shopperLoginClient.getAccessToken({
			params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
			headers: FORM_URLENCODED_HEADER,
			body: {
				grant_type: "client_credentials",
				channel_id: siteId,
				...usid && { usid },
				...dnt !== void 0 && { dnt: dnt.toString() }
			}
		});
		return {
			data: result.data,
			response: result.response
		};
	}
	/**
	* Guest login for public SLAS client using PKCE flow.
	*/
	async function loginGuestPublic(options = {}) {
		const { usid, dnt } = options;
		const codeVerifier = createCodeVerifier();
		const codeChallenge = await generateCodeChallenge(codeVerifier);
		const { code, usid: returnedUsid } = getCodeAndUsidFromUrl((await shopperLoginClient.authorizeCustomer({
			params: { query: {
				client_id: clientId,
				channel_id: siteId,
				redirect_uri: redirectUri,
				response_type: "code",
				hint: "guest",
				code_challenge: codeChallenge,
				...usid && { usid }
			} },
			redirect: "manual"
		})).response.headers.get("location") || "");
		if (!code) throw new Error("Failed to get authorization code from guest login");
		const tokenResult = await shopperLoginClient.getAccessToken({
			params: {},
			headers: FORM_URLENCODED_HEADER,
			body: {
				grant_type: "authorization_code_pkce",
				client_id: clientId,
				channel_id: siteId,
				code,
				code_verifier: codeVerifier,
				redirect_uri: redirectUri,
				usid: returnedUsid,
				...dnt !== void 0 && { dnt: dnt.toString() }
			}
		});
		return {
			data: tokenResult.data,
			response: tokenResult.response
		};
	}
	return {
		loginAsGuest: async (options = {}) => {
			return addDwsidToTokenData(proxyHost || isPrivateClient ? await loginGuestClientCredentials(options) : await loginGuestPublic(options));
		},
		loginWithCredentials: async (credentials) => {
			const { username, password, usid, dnt } = credentials;
			const codeVerifier = createCodeVerifier();
			const codeChallenge = await generateCodeChallenge(codeVerifier);
			const { code, usid: returnedUsid } = getCodeAndUsidFromUrl((await shopperLoginClient.authenticateCustomer({
				params: { header: { Authorization: `Basic ${btoa(`${username}:${password}`)}` } },
				headers: isPrivateClient && clientSecret ? {
					...FORM_URLENCODED_HEADER,
					"x-slas-client-auth": createSlasClientAuthHeader(clientId, clientSecret)
				} : FORM_URLENCODED_HEADER,
				body: {
					client_id: clientId,
					channel_id: siteId,
					redirect_uri: redirectUri,
					response_type: "code",
					code_challenge: codeChallenge,
					...usid && { usid }
				},
				redirect: "manual"
			})).response.headers.get("location") || "");
			if (!code) throw new Error("Failed to get authorization code from credentials login");
			const tokenBody = {
				grant_type: "authorization_code_pkce",
				client_id: clientId,
				channel_id: siteId,
				code,
				code_verifier: codeVerifier,
				redirect_uri: redirectUri,
				usid: returnedUsid,
				...dnt !== void 0 && { dnt: dnt.toString() }
			};
			if (isPrivateClient && clientSecret) {
				const tokenResult$1 = await shopperLoginClient.getAccessToken({
					params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
					headers: FORM_URLENCODED_HEADER,
					body: tokenBody
				});
				return addDwsidToTokenData({
					data: tokenResult$1.data,
					response: tokenResult$1.response
				});
			}
			const tokenResult = await shopperLoginClient.getAccessToken({
				params: {},
				headers: FORM_URLENCODED_HEADER,
				body: tokenBody
			});
			return addDwsidToTokenData({
				data: tokenResult.data,
				response: tokenResult.response
			});
		},
		refreshToken: async (options) => {
			const { refreshToken, dnt } = options;
			const body = {
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: clientId,
				channel_id: siteId,
				...dnt !== void 0 && { dnt: dnt.toString() }
			};
			if (isPrivateClient && clientSecret) {
				const result$1 = await shopperLoginClient.getAccessToken({
					params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
					headers: FORM_URLENCODED_HEADER,
					body
				});
				return addDwsidToTokenData({
					data: result$1.data,
					response: result$1.response
				});
			}
			const result = await shopperLoginClient.getAccessToken({
				params: {},
				headers: FORM_URLENCODED_HEADER,
				body
			});
			return addDwsidToTokenData({
				data: result.data,
				response: result.response
			});
		},
		logout: async (options) => {
			const { accessToken, refreshToken } = options;
			return (await shopperLoginClient.logoutCustomer({ params: {
				header: { Authorization: `Bearer ${accessToken}` },
				query: {
					client_id: clientId,
					channel_id: siteId,
					refresh_token: refreshToken
				}
			} })).data;
		},
		social: {
			getAuthorizationUrl: async (options) => {
				const { hint, redirectUri: overrideRedirectUri, usid } = options;
				const codeVerifier = createCodeVerifier();
				const codeChallenge = await generateCodeChallenge(codeVerifier);
				const effectiveRedirectUri = overrideRedirectUri || redirectUri;
				if (isPrivateClient && clientSecret) {
					const url = (await shopperLoginClient.authorizeCustomer({
						params: { query: {
							client_id: clientId,
							channel_id: siteId,
							redirect_uri: effectiveRedirectUri,
							response_type: "code",
							hint,
							code_challenge: codeChallenge,
							...usid && { usid }
						} },
						headers: { "x-slas-client-auth": createSlasClientAuthHeader(clientId, clientSecret) },
						redirect: "manual"
					})).response.headers.get("location");
					if (!url) throw new Error("Failed to get identity provider redirect from social authorization");
					return {
						url,
						codeVerifier
					};
				}
				const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
				const authorizePath = `shopper/auth/v1/organizations/${organizationId}/oauth2/authorize`;
				const authorizeUrl = new URL(authorizePath, normalizedBaseUrl);
				authorizeUrl.searchParams.set("client_id", clientId);
				authorizeUrl.searchParams.set("channel_id", siteId);
				authorizeUrl.searchParams.set("redirect_uri", effectiveRedirectUri);
				authorizeUrl.searchParams.set("response_type", "code");
				authorizeUrl.searchParams.set("hint", hint);
				authorizeUrl.searchParams.set("code_challenge", codeChallenge);
				if (usid) authorizeUrl.searchParams.set("usid", usid);
				return {
					url: authorizeUrl.toString(),
					codeVerifier
				};
			},
			exchangeCode: async (options) => {
				const { code, codeVerifier, redirectUri: callbackRedirectUri, usid, dnt } = options;
				const tokenBody = {
					grant_type: "authorization_code_pkce",
					client_id: clientId,
					channel_id: siteId,
					code,
					code_verifier: codeVerifier,
					redirect_uri: callbackRedirectUri,
					...usid && { usid },
					...dnt !== void 0 && { dnt: dnt.toString() }
				};
				if (isPrivateClient && clientSecret) {
					const tokenResult$1 = await shopperLoginClient.getAccessToken({
						params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
						headers: FORM_URLENCODED_HEADER,
						body: tokenBody
					});
					return addDwsidToTokenData({
						data: tokenResult$1.data,
						response: tokenResult$1.response
					});
				}
				const tokenResult = await shopperLoginClient.getAccessToken({
					params: {},
					headers: FORM_URLENCODED_HEADER,
					body: tokenBody
				});
				return addDwsidToTokenData({
					data: tokenResult.data,
					response: tokenResult.response
				});
			}
		},
		passwordless: {
			authorize: async (options) => {
				const { userId, callbackUri, usid, mode = "email", locale, registerCustomer, lastName, email, firstName, phoneNumber, customerNo, strictVerify } = options;
				if (!clientSecret) throw new Error("Client secret is required for passwordless login");
				if (mode === "callback" && !callbackUri) throw new Error("callbackUri is required for callback mode");
				const requestBody = {
					user_id: userId,
					mode,
					channel_id: siteId,
					...mode === "callback" && callbackUri && { callback_uri: callbackUri },
					...usid && { usid },
					...locale && { locale },
					...registerCustomer && lastName && { last_name: lastName },
					...registerCustomer && email && { email },
					...registerCustomer && firstName && { first_name: firstName },
					...phoneNumber && { phone_number: phoneNumber },
					...customerNo && { customer_no: customerNo }
				};
				const query = {};
				if (registerCustomer === true) query.register_customer = "true";
				if (strictVerify === true) query.strict_verify = "true";
				return shopperLoginClient.authorizePasswordlessCustomer({
					params: {
						header: { Authorization: createBasicAuthHeader(clientId, clientSecret) },
						...Object.keys(query).length > 0 && { query }
					},
					headers: FORM_URLENCODED_HEADER,
					body: requestBody
				});
			},
			exchangeToken: async (options) => {
				const { pwdlessLoginToken, loginId, dnt } = options;
				if (!clientSecret) throw new Error("Client secret is required for passwordless token exchange");
				if (!loginId?.trim()) throw new Error("loginId is required for passwordless token exchange");
				const requestBody = {
					grant_type: "client_credentials",
					hint: "pwdless_login",
					pwdless_login_token: pwdlessLoginToken,
					code_verifier: createCodeVerifier(),
					login_id: loginId,
					channel_id: siteId,
					...dnt !== void 0 && { dnt: dnt.toString() }
				};
				const result = await shopperLoginClient.getPasswordLessAccessToken({
					params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
					headers: FORM_URLENCODED_HEADER,
					body: requestBody
				});
				return addDwsidToTokenData({
					data: result.data,
					response: result.response
				});
			}
		},
		password: {
			requestReset: async (options) => {
				const { userId, callbackUri, mode = "email", locale, codeChallenge, hint = "cross_device" } = options;
				if (mode === "callback" && !callbackUri) throw new Error("callbackUri is required when mode is \"callback\"");
				const headers = { ...FORM_URLENCODED_HEADER };
				if (isPrivateClient && clientSecret) headers.Authorization = createBasicAuthHeader(clientId, clientSecret);
				return shopperLoginClient.getPasswordResetToken({
					params: {},
					headers,
					body: {
						user_id: userId,
						mode,
						channel_id: siteId,
						client_id: clientId,
						...mode === "callback" && callbackUri && { callback_uri: callbackUri },
						hint,
						...locale && { locale },
						...codeChallenge && { code_challenge: codeChallenge }
					}
				});
			},
			reset: async (options) => {
				const { userId, token, newPassword, codeVerifier, hint = "cross_device" } = options;
				const requestBody = {
					client_id: clientId,
					user_id: userId,
					pwd_action_token: token,
					new_password: newPassword,
					channel_id: siteId,
					hint,
					...codeVerifier && { code_verifier: codeVerifier }
				};
				if (isPrivateClient && clientSecret) return shopperLoginClient.resetPassword({
					params: { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } },
					headers: FORM_URLENCODED_HEADER,
					body: requestBody
				});
				return shopperLoginClient.resetPassword({
					params: {},
					headers: FORM_URLENCODED_HEADER,
					body: requestBody
				});
			}
		},
		otp: {
			request: async (options) => {
				const { userId, email, mode, locale, callbackUri } = options;
				if (!clientSecret) throw new Error("Client secret is required for OTP operations");
				if (mode === "callback" && !callbackUri) throw new Error("callbackUri is required when mode is \"callback\"");
				if (mode === "email" && !email) throw new Error("email is required when mode is \"email\"");
				const requestBody = {
					client_id: clientId,
					channel_id: siteId,
					user_id: userId,
					...email && { email },
					mode,
					...locale && { locale },
					...callbackUri && { callback_uri: callbackUri }
				};
				return await shopperLoginClient.requestOtp({
					params: {},
					headers: FORM_URLENCODED_HEADER,
					body: requestBody
				});
			},
			verify: async (options) => {
				const { pwdActionToken, userId } = options;
				if (!clientSecret) throw new Error("Client secret is required for OTP operations");
				return await shopperLoginClient.verifyOtp({
					params: {},
					headers: FORM_URLENCODED_HEADER,
					body: {
						client_id: clientId,
						pwd_action_token: pwdActionToken,
						channel_id: siteId,
						user_id: userId
					}
				});
			}
		},
		webAuthn: {
			authorizeRegistration: async (options) => {
				const { userId, mode, callbackUri, locale } = options;
				if (mode === "sms") throw new Error("WebAuthn passkey authorization does not support \"sms\" mode; use \"email\" or \"callback\"");
				if (mode === "callback" && !callbackUri) throw new Error("callbackUri is required when mode is \"callback\"");
				return shopperLoginClient.authorizeWebauthnRegistration({
					params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
					headers: FORM_URLENCODED_HEADER,
					body: {
						user_id: userId,
						mode,
						channel_id: siteId,
						client_id: clientId,
						...mode === "callback" && callbackUri && { callback_uri: callbackUri },
						...locale && { locale }
					}
				});
			},
			startRegistration: async (options) => {
				const { pwdActionToken, userId, displayName, nickName } = options;
				return shopperLoginClient.startWebauthnUserRegistration({
					params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
					headers: FORM_URLENCODED_HEADER,
					body: {
						client_id: clientId,
						pwd_action_token: pwdActionToken,
						user_id: userId,
						channel_id: siteId,
						...displayName && { display_name: displayName },
						...nickName && { nick_name: nickName }
					}
				});
			},
			finishRegistration: async (options) => {
				const { userId, pwdActionToken, credential } = options;
				return shopperLoginClient.finishWebauthnUserRegistration({
					params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
					body: {
						client_id: clientId,
						channel_id: siteId,
						username: userId,
						pwd_action_token: pwdActionToken,
						credential
					}
				});
			},
			startAuthentication: async (options = {}) => {
				const { userId } = options;
				return shopperLoginClient.startWebauthnAuthentication({
					params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
					headers: FORM_URLENCODED_HEADER,
					body: {
						client_id: clientId,
						channel_id: siteId,
						...userId && { user_id: userId }
					}
				});
			},
			finishAuthentication: async (options) => {
				const { credential, usid } = options;
				const result = await shopperLoginClient.finishWebauthnAuthentication({
					params: { ...clientSecret && { header: { Authorization: createBasicAuthHeader(clientId, clientSecret) } } },
					body: {
						client_id: clientId,
						channel_id: siteId,
						credential,
						...usid && { usid }
					}
				});
				if (!result.data.tokenResponse) throw new Error("WebAuthn authentication did not return a token response");
				return addDwsidToTokenData({
					data: result.data.tokenResponse,
					response: result.response
				});
			},
			getPasskeyUser: async (options) => {
				const { accessToken, loginId } = options;
				return shopperLoginClient.getPasskeyUserByLoginId({ params: {
					path: { loginId },
					query: { channel_id: siteId },
					header: { Authorization: `Bearer ${accessToken}` }
				} });
			},
			deletePasskeyUser: async (options) => {
				const { accessToken, loginId } = options;
				return shopperLoginClient.deletePasskeyUser({ params: {
					path: { loginId },
					query: { channel_id: siteId },
					header: { Authorization: `Bearer ${accessToken}` }
				} });
			},
			deletePasskeyCredential: async (options) => {
				const { accessToken, loginId, credentialId } = options;
				return shopperLoginClient.deletePasskeyCredential({ params: {
					path: {
						loginId,
						credentialId
					},
					query: { channel_id: siteId },
					header: { Authorization: `Bearer ${accessToken}` }
				} });
			}
		}
	};
}

//#endregion
//#region src/scapi-client/auth/adapter.ts
/**
* Build an `AuthNamespace`-shaped object that delegates to an
* `CloudflarePlatformContext`. `redirectUri` is the SLAS-registered callback the
* template configured (`config.commerce.api.callback` resolved against
* the app origin) — same value the SDK auth client derives from its
* own config. `siteId` is the per-request resolved site — kept in
* closure and sent as the SLAS `channel_id` on every call that needs
* it, mirroring what `createAuthHelpers` does on MRT.
*
* Cast to `AuthNamespace` at the return because the platform's
* passwordless/password methods return `Promise<unknown>` while the
* SDK's typed response is `ReturnType<ShopperLoginClient['X']>`. Both
* shapes round-trip through the SLAS API — the cast just papers over
* the SDK's private inferred type so consumers see the public shape.
*/
function createAdapterAuthHelpers(Cloudflare, options) {
	const { redirectUri, siteId } = options;
	return {
		async loginAsGuest(opts) {
			const tokens = await Cloudflare.loginGuestUser({
				siteId,
				...opts?.usid && { usid: opts.usid }
			});
			if (!tokens) throw new Error("Cloudflare.loginGuestUser returned null");
			return tokens;
		},
		async refreshToken({ refreshToken, dnt }) {
			return Cloudflare.refreshToken(refreshToken, {
				siteId,
				...dnt !== void 0 && { dnt }
			});
		},
		async loginWithCredentials({ username, password, usid, dnt }) {
			return Cloudflare.loginRegisteredUser({
				username,
				password,
				redirectUri,
				siteId,
				...usid && { usid },
				...dnt !== void 0 && { dnt }
			});
		},
		logout: ((params) => Cloudflare.logout({
			...params,
			siteId
		})),
		social: {
			getAuthorizationUrl: (opts) => Cloudflare.getSocialAuthorizationUrl({
				hint: opts.hint,
				redirectUri: opts.redirectUri ?? redirectUri,
				siteId,
				...opts.usid && { usid: opts.usid }
			}),
			exchangeCode: (opts) => Cloudflare.exchangeSocialCode({
				code: opts.code,
				codeVerifier: opts.codeVerifier,
				redirectUri: opts.redirectUri,
				siteId,
				...opts.usid && { usid: opts.usid },
				...opts.dnt !== void 0 && { dnt: opts.dnt }
			})
		},
		passwordless: {
			authorize: ((opts) => Cloudflare.authorizePasswordless({
				...opts,
				siteId
			})),
			exchangeToken: (opts) => Cloudflare.exchangePasswordlessToken({
				pwdlessLoginToken: opts.pwdlessLoginToken,
				loginId: opts.loginId,
				...opts.dnt !== void 0 && { dnt: opts.dnt }
			})
		},
		password: {
			requestReset: ((opts) => Cloudflare.requestPasswordReset({
				...opts,
				siteId
			})),
			reset: ((opts) => Cloudflare.resetPassword({
				userId: opts.userId,
				token: opts.token,
				newPassword: opts.newPassword,
				siteId
			}))
		},
		otp: {
			request: (() => {
				throw new Error("OTP request not yet supported on Cloudflare — platform RPC method pending.");
			}),
			verify: (() => {
				throw new Error("OTP verify not yet supported on Cloudflare — platform RPC method pending.");
			})
		},
		webAuthn: options.webAuthn ?? {}
	};
}

//#endregion
//#region src/scapi-client/basket/index.ts
/**
* Get an existing basket or create a new one when missing/unavailable.
*
* Currency is passed via the basket request body (Shopper Baskets V2).
*
* @param config - Helper configuration containing the Shopper Baskets client
* @param options - Basket identifiers and create options
* @returns Basket instance (existing or newly created)
*
* @example
* ```ts
* const basketHelpers = createBasketHelpers({ shopperBasketsClient: clients.shopperBasketsV2 });
* const basket = await basketHelpers.getOrCreateBasket({
*   params: { path: { basketId } },
*   body: { currency: 'USD' },
* });
* ```
*/
function createBasketHelpers(config) {
	const { shopperBasketsClient } = config;
	/**
	* Get an existing basket or create a new one when missing/unavailable.
	*
	* @param options - Request options matching ShopperBasketsV2.getBasket style
	* @returns Basket instance (existing or newly created)
	*
	* @example
	* ```ts
	* const basketHelpers = createBasketHelpers({ shopperBasketsClient: clients.shopperBasketsV2 });
	* const basket = await basketHelpers.getOrCreateBasket({
	*   params: { path: { basketId } },
	*   body: { currency: 'USD' },
	* });
	* ```
	*/
	async function getOrCreateBasket(options) {
		const basketId = options.params?.path?.basketId;
		const currency = options.body.currency;
		const query = options.params?.query;
		const createBasket = async () => {
			try {
				const { data } = await shopperBasketsClient.createBasket({
					params: { query: { populateCustomerDetails: true } },
					body: { currency }
				});
				return data;
			} catch (error) {
				if (error instanceof ApiError) {
					const basketIds = error.body?.basketIds;
					const fallbackId = (Array.isArray(basketIds) ? basketIds : [basketIds].filter(Boolean)).at(0);
					if ((error.status === 429 || error.status === 400) && fallbackId) {
						const { data } = await shopperBasketsClient.getBasket({ params: {
							path: { basketId: fallbackId },
							query
						} });
						return data;
					}
				}
				throw error;
			}
		};
		if (basketId) try {
			const { data } = await shopperBasketsClient.getBasket({ params: {
				path: { basketId },
				query
			} });
			return data;
		} catch (error) {
			if (error instanceof ApiError) {
				if (error.status === 404 || error.status === 400) return createBasket();
				const basketIds = error.body?.basketIds;
				const fallbackId = (Array.isArray(basketIds) ? basketIds : [basketIds].filter(Boolean)).at(0);
				if (error.status === 429 && fallbackId) {
					const { data } = await shopperBasketsClient.getBasket({ params: {
						path: { basketId: fallbackId },
						query
					} });
					return data;
				}
			}
			throw error;
		}
		return createBasket();
	}
	return { getOrCreateBasket };
}

//#endregion
//#region src/scapi-client/built-in-clients.ts
const BUILT_IN_CLIENT_DEFAULTS = {
	shopperAvailability: {
		basePath: "/product/shopper-availability/v1",
		supportsLocale: false
	},
	shopperBasketsV1: {
		basePath: "/checkout/shopper-baskets/v1",
		supportsLocale: true
	},
	shopperBasketsV2: {
		basePath: "/checkout/shopper-baskets/v2",
		supportsLocale: true
	},
	shopperConfigurations: {
		basePath: "/configuration/shopper-configurations/v1",
		supportsLocale: false
	},
	shopperConsents: {
		basePath: "/shopper/shopper-consents/v1",
		supportsLocale: true
	},
	shopperContext: {
		basePath: "/shopper/shopper-context/v1",
		supportsLocale: false
	},
	shopperCustomers: {
		basePath: "/customer/shopper-customers/v1",
		supportsLocale: false
	},
	shopperDeliveryEstimates: {
		basePath: "/product/shopper-delivery-estimates/v1",
		supportsLocale: false
	},
	shopperExperience: {
		basePath: "/experience/shopper-experience/v1",
		supportsLocale: true
	},
	shopperGiftCertificates: {
		basePath: "/pricing/shopper-gift-certificates/v1",
		supportsLocale: false
	},
	shopperLogin: {
		basePath: "/shopper/auth/v1",
		supportsLocale: false
	},
	shopperOrders: {
		basePath: "/checkout/shopper-orders/v1",
		supportsLocale: true
	},
	shopperPayments: {
		basePath: "/checkout/shopper-payments/v1",
		supportsLocale: false
	},
	shopperProducts: {
		basePath: "/product/shopper-products/v1",
		supportsLocale: true
	},
	shopperPromotions: {
		basePath: "/pricing/shopper-promotions/v1",
		supportsLocale: true
	},
	shopperSearch: {
		basePath: "/search/shopper-search/v1",
		supportsLocale: true
	},
	shopperSeo: {
		basePath: "/site/shopper-seo/v1",
		supportsLocale: true
	},
	shopperStores: {
		basePath: "/store/shopper-stores/v1",
		supportsLocale: true
	}
};
const BUILT_IN_CLIENT_KEYS = Object.keys(BUILT_IN_CLIENT_DEFAULTS);

//#endregion
//#region src/scapi-client/cloudflare-scapi-fetch.ts
/**
* Build a `fetch`-shaped function that routes every SCAPI request
* through `platformContext.fetchScapi`.
*
* The platform owns the SLAS pool token, observability wiring,
* direct-vs-proxy transport selection, and the SCAPI cache. This
* adapter unwraps `openapi-fetch`'s `Request` argument into the
* `(pathAndQuery, init)` shape the platform RpcTarget expects.
*
* Three concerns the wrapper handles that a naive `(req) => fetchScapi(req.url)` would miss:
*
*   1. **URL stripping.** SDK clients build absolute URLs like
*      `https://{shortCode}.{domain}/path?query`. The platform RpcTarget
*      rebuilds the absolute form from its bound SCAPI config, so it
*      only wants the `/path?query` portion.
*   2. **Tier-channel read.** Per-call cache-tier/TTL overrides never
*      touch the wire — `createClient.ts` attaches them to this exact
*      `Request` instance via the non-header channel in
*      `tier-channel.ts` (see that module for why not a header). This
*      adapter reads the override back off and forwards it as the
*      `tier`/`freshMs`/`staleMs` options `fetchScapi` expects.
*   3. **Body presence detection.** `openapi-fetch` (and every
*      well-behaved HTTP client) only sets `Content-Type` when it has
*      a body to serialize. Method-based heuristics
*      (`!== 'GET' && !== 'HEAD'`) and `req.body !== null` both
*      produce empty-string bodies for bodyless DELETE/POST calls;
*      the Cloudflare runtime's native fetch then stamps
*      `Content-Type: text/plain;charset=UTF-8` on the wire and SCAPI
*      rejects with 415. Presence of `Content-Type` is the
*      authoritative signal that a body actually exists.
*/
function createCloudflareScapiFetch(platformContext) {
	return async (input, init) => {
		const req = input instanceof Request ? input : new Request(input, init);
		const url = new URL(req.url);
		const pathAndQuery = url.pathname + url.search;
		const headers = {};
		req.headers.forEach((v, k) => {
			headers[k] = v;
		});
		const override = readTierChannelOverride(req);
		const body = req.headers.has("content-type") ? await req.clone().text() : void 0;
		return platformContext.fetchScapi(pathAndQuery, {
			method: req.method || "GET",
			headers,
			body,
			...override?.tier !== void 0 && { tier: override.tier },
			...override?.freshMs !== void 0 && { freshMs: override.freshMs },
			...override?.staleMs !== void 0 && { staleMs: override.staleMs }
		});
	};
}
function resolvePlatformFetch(fallback) {
	const platformContext = getCloudflareContext$1();
	return platformContext ? createCloudflareScapiFetch(platformContext) : fallback;
}

//#endregion
//#region src/scapi-client/generated/shopper-availability-v1.operations.ts
/**
* Auto-generated operation map for shopper-availability-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~31 bytes
* - Abbreviated keys: Saves ~13 bytes (m=method, b=base, s=suffix)
* - Total savings: ~44 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$17 = "/organizations/{organizationId}";
const operations = { getAvailability: {
	m: "GET",
	b: BASE_PATH$17,
	s: "/availability"
} };

//#endregion
//#region src/scapi-client/generated/shopper-baskets-v1.operations.ts
/**
* Auto-generated operation map for shopper-baskets-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~1443 bytes
* - Abbreviated keys: Saves ~481 bytes (m=method, b=base, s=suffix)
* - Total savings: ~1924 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$16 = "/organizations/{organizationId}/baskets";
const operations$1 = {
	createBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: ""
	},
	transferBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/actions/transfer"
	},
	mergeBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/actions/merge"
	},
	getBasket: {
		m: "GET",
		b: BASE_PATH$16,
		s: "/{basketId}"
	},
	deleteBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}"
	},
	updateBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}"
	},
	updateAsAgentBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/agent"
	},
	updateBillingAddressForBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/billing-address"
	},
	addCouponToBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/coupons"
	},
	removeCouponFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/coupons/{couponItemId}"
	},
	updateCustomerForBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/customer"
	},
	addGiftCertificateItemToBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/gift-certificate-items"
	},
	removeGiftCertificateItemFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/gift-certificate-items/{giftCertificateItemId}"
	},
	updateGiftCertificateItemInBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/gift-certificate-items/{giftCertificateItemId}"
	},
	addItemToBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/items"
	},
	updateItemsInBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/items"
	},
	removeItemFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/items/{itemId}"
	},
	updateItemInBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/items/{itemId}"
	},
	addTaxesForBasketItem: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/items/{itemId}/taxes"
	},
	addPaymentInstrumentToBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/payment-instruments"
	},
	removePaymentInstrumentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/payment-instruments/{paymentInstrumentId}"
	},
	updatePaymentInstrumentInBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/payment-instruments/{paymentInstrumentId}"
	},
	getPaymentMethodsForBasket: {
		m: "GET",
		b: BASE_PATH$16,
		s: "/{basketId}/payment-methods"
	},
	addPriceAdjustmentToBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/price-adjustments"
	},
	removePriceAdjustmentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/price-adjustments/{priceAdjustmentId}"
	},
	updatePriceAdjustmentInBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/price-adjustments/{priceAdjustmentId}"
	},
	getPriceBooksForBasket: {
		m: "GET",
		b: BASE_PATH$16,
		s: "/{basketId}/price-books"
	},
	addPriceBooksToBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/price-books"
	},
	createShipmentForBasket: {
		m: "POST",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments"
	},
	removeShipmentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments/{shipmentId}"
	},
	updateShipmentForBasket: {
		m: "PATCH",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments/{shipmentId}"
	},
	updateShippingAddressForShipment: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments/{shipmentId}/shipping-address"
	},
	updateShippingMethodForShipment: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments/{shipmentId}/shipping-method"
	},
	getShippingMethodsForShipment: {
		m: "GET",
		b: BASE_PATH$16,
		s: "/{basketId}/shipments/{shipmentId}/shipping-methods"
	},
	updateAsStorefrontBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/storefront"
	},
	getTaxesFromBasket: {
		m: "GET",
		b: BASE_PATH$16,
		s: "/{basketId}/taxes"
	},
	addTaxesForBasket: {
		m: "PUT",
		b: BASE_PATH$16,
		s: "/{basketId}/taxes"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-baskets-v2.operations.ts
/**
* Auto-generated operation map for shopper-baskets-v2
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~1482 bytes
* - Abbreviated keys: Saves ~494 bytes (m=method, b=base, s=suffix)
* - Total savings: ~1976 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$15 = "/organizations/{organizationId}/baskets";
const operations$2 = {
	createBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: ""
	},
	transferBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/actions/transfer"
	},
	mergeBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/actions/merge"
	},
	getBasket: {
		m: "GET",
		b: BASE_PATH$15,
		s: "/{basketId}"
	},
	deleteBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}"
	},
	updateBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}"
	},
	promoteTemporaryBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/actions/promote"
	},
	updateAsAgentBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/agent"
	},
	updateBillingAddressForBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/billing-address"
	},
	addCouponToBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/coupons"
	},
	removeCouponFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/coupons/{couponItemId}"
	},
	updateCustomerForBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/customer"
	},
	addGiftCertificateItemToBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/gift-certificate-items"
	},
	removeGiftCertificateItemFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/gift-certificate-items/{giftCertificateItemId}"
	},
	updateGiftCertificateItemInBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/gift-certificate-items/{giftCertificateItemId}"
	},
	addItemToBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/items"
	},
	updateItemsInBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/items"
	},
	removeItemFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/items/{itemId}"
	},
	updateItemInBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/items/{itemId}"
	},
	addTaxesForBasketItem: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/items/{itemId}/taxes"
	},
	addPaymentInstrumentToBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/payment-instruments"
	},
	removePaymentInstrumentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/payment-instruments/{paymentInstrumentId}"
	},
	updatePaymentInstrumentInBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/payment-instruments/{paymentInstrumentId}"
	},
	getPaymentMethodsForBasket: {
		m: "GET",
		b: BASE_PATH$15,
		s: "/{basketId}/payment-methods"
	},
	addPriceAdjustmentToBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/price-adjustments"
	},
	removePriceAdjustmentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/price-adjustments/{priceAdjustmentId}"
	},
	updatePriceAdjustmentInBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/price-adjustments/{priceAdjustmentId}"
	},
	getPriceBooksForBasket: {
		m: "GET",
		b: BASE_PATH$15,
		s: "/{basketId}/price-books"
	},
	addPriceBooksToBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/price-books"
	},
	createShipmentForBasket: {
		m: "POST",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments"
	},
	removeShipmentFromBasket: {
		m: "DELETE",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments/{shipmentId}"
	},
	updateShipmentForBasket: {
		m: "PATCH",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments/{shipmentId}"
	},
	updateShippingAddressForShipment: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments/{shipmentId}/shipping-address"
	},
	updateShippingMethodForShipment: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments/{shipmentId}/shipping-method"
	},
	getShippingMethodsForShipment: {
		m: "GET",
		b: BASE_PATH$15,
		s: "/{basketId}/shipments/{shipmentId}/shipping-methods"
	},
	updateAsStorefrontBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/storefront"
	},
	getTaxesFromBasket: {
		m: "GET",
		b: BASE_PATH$15,
		s: "/{basketId}/taxes"
	},
	addTaxesForBasket: {
		m: "PUT",
		b: BASE_PATH$15,
		s: "/{basketId}/taxes"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-configurations-v1.operations.ts
/**
* Auto-generated operation map for shopper-configurations-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~31 bytes
* - Abbreviated keys: Saves ~13 bytes (m=method, b=base, s=suffix)
* - Total savings: ~44 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$14 = "/organizations/{organizationId}";
const operations$3 = { getConfigurations: {
	m: "GET",
	b: BASE_PATH$14,
	s: "/configurations"
} };

//#endregion
//#region src/scapi-client/generated/shopper-consents-v1.operations.ts
/**
* Auto-generated operation map for shopper-consents-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~135 bytes
* - Abbreviated keys: Saves ~39 bytes (m=method, b=base, s=suffix)
* - Total savings: ~174 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$13 = "/organizations/{organizationId}/subscriptions";
const operations$4 = {
	getSubscriptions: {
		m: "GET",
		b: BASE_PATH$13,
		s: ""
	},
	updateSubscription: {
		m: "POST",
		b: BASE_PATH$13,
		s: ""
	},
	updateSubscriptions: {
		m: "POST",
		b: BASE_PATH$13,
		s: "/actions/bulk"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-context-v1.operations.ts
/**
* Auto-generated operation map for shopper-context-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~216 bytes
* - Abbreviated keys: Saves ~52 bytes (m=method, b=base, s=suffix)
* - Total savings: ~268 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$12 = "/organizations/{organizationId}/shopper-context/{usid}";
const operations$5 = {
	getShopperContext: {
		m: "GET",
		b: BASE_PATH$12,
		s: ""
	},
	createShopperContext: {
		m: "PUT",
		b: BASE_PATH$12,
		s: ""
	},
	deleteShopperContext: {
		m: "DELETE",
		b: BASE_PATH$12,
		s: ""
	},
	updateShopperContext: {
		m: "PATCH",
		b: BASE_PATH$12,
		s: ""
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-customers-v1.operations.ts
/**
* Auto-generated operation map for shopper-customers-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~1054 bytes
* - Abbreviated keys: Saves ~442 bytes (m=method, b=base, s=suffix)
* - Total savings: ~1496 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$11 = "/organizations/{organizationId}";
const operations$6 = {
	registerCustomer: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers"
	},
	resetPassword: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/password/actions/reset"
	},
	getResetPasswordToken: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/password/actions/create-reset-token"
	},
	getExternalProfile: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/external-profile"
	},
	registerExternalProfile: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/external-profile"
	},
	getCustomer: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}"
	},
	updateCustomer: {
		m: "PATCH",
		b: BASE_PATH$11,
		s: "/customers/{customerId}"
	},
	createCustomerAddress: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/addresses"
	},
	getCustomerAddress: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/addresses/{addressName}"
	},
	removeCustomerAddress: {
		m: "DELETE",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/addresses/{addressName}"
	},
	updateCustomerAddress: {
		m: "PATCH",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/addresses/{addressName}"
	},
	getCustomerBaskets: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/baskets"
	},
	getCustomerOrders: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/orders"
	},
	updateCustomerPassword: {
		m: "PUT",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/password"
	},
	createCustomerPaymentInstrument: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-instruments"
	},
	getCustomerPaymentInstrument: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-instruments/{paymentInstrumentId}"
	},
	deleteCustomerPaymentInstrument: {
		m: "DELETE",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-instruments/{paymentInstrumentId}"
	},
	updateCustomerPaymentInstrument: {
		m: "PATCH",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-instruments/{paymentInstrumentId}"
	},
	deleteCustomerPaymentMethodReference: {
		m: "DELETE",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-method-references/{paymentMethodReferenceId}"
	},
	setupCustomerPaymentMethodReference: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-method-references/actions/setup"
	},
	completeCustomerPaymentMethodReferenceSetup: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/payment-method-references/actions/complete"
	},
	getCustomerProductLists: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists"
	},
	createCustomerProductList: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists"
	},
	getCustomerProductList: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}"
	},
	deleteCustomerProductList: {
		m: "DELETE",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}"
	},
	updateCustomerProductList: {
		m: "PATCH",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}"
	},
	createCustomerProductListItem: {
		m: "POST",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}/items"
	},
	getCustomerProductListItem: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}/items/{itemId}"
	},
	deleteCustomerProductListItem: {
		m: "DELETE",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}/items/{itemId}"
	},
	updateCustomerProductListItem: {
		m: "PATCH",
		b: BASE_PATH$11,
		s: "/customers/{customerId}/product-lists/{listId}/items/{itemId}"
	},
	getPublicProductListsBySearchTerm: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/product-lists"
	},
	getPublicProductList: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/product-lists/{listId}"
	},
	getPublicProductListItems: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/product-lists/{listId}/items"
	},
	getProductListItem: {
		m: "GET",
		b: BASE_PATH$11,
		s: "/product-lists/{listId}/items/{itemId}"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-delivery-estimates-v1.operations.ts
/**
* Auto-generated operation map for shopper-delivery-estimates-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~31 bytes
* - Abbreviated keys: Saves ~13 bytes (m=method, b=base, s=suffix)
* - Total savings: ~44 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$10 = "/organizations/{organizationId}";
const operations$7 = { getDeliveryEstimates: {
	m: "GET",
	b: BASE_PATH$10,
	s: "/delivery-estimates"
} };

//#endregion
//#region src/scapi-client/generated/shopper-experience-v1.operations.ts
/**
* Auto-generated operation map for shopper-experience-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~341 bytes
* - Abbreviated keys: Saves ~143 bytes (m=method, b=base, s=suffix)
* - Total savings: ~484 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$9 = "/organizations/{organizationId}";
const operations$8 = {
	getPages: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/pages"
	},
	getPage: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/pages/{pageId}"
	},
	getSlot: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/slots/{slotId}"
	},
	getComponent: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/components/{componentId}"
	},
	getContent: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/contents/{id}"
	},
	getMultipleContent: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/contents"
	},
	searchContent: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/content-search"
	},
	getContentFolder: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/folders/{id}"
	},
	getContentFolders: {
		m: "GET",
		b: BASE_PATH$9,
		s: "/folders"
	},
	applyPreviewContext: {
		m: "POST",
		b: BASE_PATH$9,
		s: "/preview-context/apply"
	},
	resolveQualifiers: {
		m: "POST",
		b: BASE_PATH$9,
		s: "/qualifiers/resolve"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-gift-certificates-v1.operations.ts
/**
* Auto-generated operation map for shopper-gift-certificates-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~31 bytes
* - Abbreviated keys: Saves ~13 bytes (m=method, b=base, s=suffix)
* - Total savings: ~44 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$8 = "/organizations/{organizationId}";
const operations$9 = { getGiftCertificate: {
	m: "POST",
	b: BASE_PATH$8,
	s: "/gift-certificate"
} };

//#endregion
//#region src/scapi-client/generated/auth-v1.operations.ts
/**
* Auto-generated operation map for auth-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~1026 bytes
* - Abbreviated keys: Saves ~351 bytes (m=method, b=base, s=suffix)
* - Total savings: ~1377 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$7 = "/organizations/{organizationId}/oauth2";
const operations$10 = {
	authenticateCustomer: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/login"
	},
	authorizePasswordlessCustomer: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/passwordless/login"
	},
	logoutCustomer: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/logout"
	},
	authorizeCustomer: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/authorize"
	},
	getAccessToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/token"
	},
	getSessionBridgeAccessToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/session-bridge/token"
	},
	getTrustedSystemAccessToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/trusted-system/token"
	},
	getTrustedAgentAuthorizationToken: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/trusted-agent/authorize"
	},
	getTrustedAgentAccessToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/trusted-agent/token"
	},
	getPasswordResetToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/password/reset"
	},
	resetPassword: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/password/action"
	},
	getPasswordLessAccessToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/passwordless/token"
	},
	revokeToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/revoke"
	},
	introspectToken: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/introspect"
	},
	getUserInfo: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/userinfo"
	},
	getWellknownOpenidConfiguration: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/.well-known/openid-configuration"
	},
	getJwksUri: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/jwks"
	},
	authorizeWebauthnRegistration: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/webauthn/register/authorize"
	},
	startWebauthnUserRegistration: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/webauthn/register/start"
	},
	finishWebauthnUserRegistration: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/webauthn/register/finish"
	},
	startWebauthnAuthentication: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/webauthn/authenticate/start"
	},
	finishWebauthnAuthentication: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/webauthn/authenticate/finish"
	},
	getPasskeyUserByLoginId: {
		m: "GET",
		b: BASE_PATH$7,
		s: "/webauthn/passkey/user/{loginId}"
	},
	deletePasskeyUser: {
		m: "DELETE",
		b: BASE_PATH$7,
		s: "/webauthn/passkey/user/{loginId}"
	},
	deletePasskeyCredential: {
		m: "DELETE",
		b: BASE_PATH$7,
		s: "/webauthn/passkey/user/{loginId}/credentials/{credentialId}"
	},
	requestOtp: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/otp/request"
	},
	verifyOtp: {
		m: "POST",
		b: BASE_PATH$7,
		s: "/otp/verify"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-orders-v1.operations.ts
/**
* Auto-generated operation map for shopper-orders-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~532 bytes
* - Abbreviated keys: Saves ~182 bytes (m=method, b=base, s=suffix)
* - Total savings: ~714 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$6 = "/organizations/{organizationId}/orders";
const operations$11 = {
	createOrder: {
		m: "POST",
		b: BASE_PATH$6,
		s: ""
	},
	getOmsMetaData: {
		m: "GET",
		b: BASE_PATH$6,
		s: "/oms-meta-data"
	},
	getOrder: {
		m: "GET",
		b: BASE_PATH$6,
		s: "/{orderNo}"
	},
	guestOrderLookup: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/lookup"
	},
	failOrder: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/actions/fail"
	},
	attemptOrderTransition: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/actions/attempt-transition"
	},
	cancelOmsOrder: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/actions/oms-cancel-order"
	},
	returnOmsOrder: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/actions/oms-return-order"
	},
	requestOrderAccessCode: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/actions/request-access-code"
	},
	createPaymentInstrumentForOrder: {
		m: "POST",
		b: BASE_PATH$6,
		s: "/{orderNo}/payment-instruments"
	},
	removePaymentInstrumentFromOrder: {
		m: "DELETE",
		b: BASE_PATH$6,
		s: "/{orderNo}/payment-instruments/{paymentInstrumentId}"
	},
	updatePaymentInstrumentForOrder: {
		m: "PATCH",
		b: BASE_PATH$6,
		s: "/{orderNo}/payment-instruments/{paymentInstrumentId}"
	},
	getPaymentMethodsForOrder: {
		m: "GET",
		b: BASE_PATH$6,
		s: "/{orderNo}/payment-methods"
	},
	getTaxesFromOrder: {
		m: "GET",
		b: BASE_PATH$6,
		s: "/{orderNo}/taxes"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-payments-v1.operations.ts
/**
* Auto-generated operation map for shopper-payments-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~80 bytes
* - Abbreviated keys: Saves ~26 bytes (m=method, b=base, s=suffix)
* - Total savings: ~106 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$5 = "/organizations/{organizationId}/payment-";
const operations$12 = {
	getPaymentConfiguration: {
		m: "GET",
		b: BASE_PATH$5,
		s: "configuration"
	},
	getPaymentInstrumentBalance: {
		m: "POST",
		b: BASE_PATH$5,
		s: "instruments/balance"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-products-v1.operations.ts
/**
* Auto-generated operation map for shopper-products-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~217 bytes
* - Abbreviated keys: Saves ~91 bytes (m=method, b=base, s=suffix)
* - Total savings: ~308 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$4 = "/organizations/{organizationId}";
const operations$13 = {
	getProducts: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/products"
	},
	getProduct: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/products/{id}"
	},
	getProductImages: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/products/{productId}/images"
	},
	getProductPrices: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/products/{productId}/prices"
	},
	getProductPromotions: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/products/{productId}/promotions"
	},
	getCategories: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/categories"
	},
	getCategory: {
		m: "GET",
		b: BASE_PATH$4,
		s: "/categories/{id}"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-promotions-v1.operations.ts
/**
* Auto-generated operation map for shopper-promotions-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~84 bytes
* - Abbreviated keys: Saves ~26 bytes (m=method, b=base, s=suffix)
* - Total savings: ~110 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$3 = "/organizations/{organizationId}/promotions";
const operations$14 = {
	getPromotions: {
		m: "GET",
		b: BASE_PATH$3,
		s: ""
	},
	getPromotionsForCampaign: {
		m: "GET",
		b: BASE_PATH$3,
		s: "/campaigns/{campaignId}"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-search-v1.operations.ts
/**
* Auto-generated operation map for shopper-search-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~62 bytes
* - Abbreviated keys: Saves ~26 bytes (m=method, b=base, s=suffix)
* - Total savings: ~88 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$2 = "/organizations/{organizationId}";
const operations$15 = {
	productSearch: {
		m: "GET",
		b: BASE_PATH$2,
		s: "/product-search"
	},
	getSearchSuggestions: {
		m: "GET",
		b: BASE_PATH$2,
		s: "/search-suggestions"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-seo-v1.operations.ts
/**
* Auto-generated operation map for shopper-seo-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~62 bytes
* - Abbreviated keys: Saves ~26 bytes (m=method, b=base, s=suffix)
* - Total savings: ~88 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH$1 = "/organizations/{organizationId}";
const operations$16 = {
	getUrlMapping: {
		m: "GET",
		b: BASE_PATH$1,
		s: "/url-mapping"
	},
	getPageMetaTags: {
		m: "GET",
		b: BASE_PATH$1,
		s: "/page-meta-tags/{scope}"
	}
};

//#endregion
//#region src/scapi-client/generated/shopper-stores-v1.operations.ts
/**
* Auto-generated operation map for shopper-stores-v1
*
* This file maps operation names to their HTTP method and path template.
* Generated by scripts/generate-operation-maps.ts
*
* Optimizations applied:
* - Base path extraction: Saves ~74 bytes
* - Abbreviated keys: Saves ~26 bytes (m=method, b=base, s=suffix)
* - Total savings: ~100 bytes
*
* Property abbreviations:
* - m: HTTP method (GET, POST, PUT, PATCH, DELETE, etc.)
* - b: Base path shared across operations
* - s: Suffix path unique to this operation
*
* DO NOT EDIT MANUALLY - Changes will be overwritten on next generation
*/
const BASE_PATH = "/organizations/{organizationId}/store";
const operations$17 = {
	getStores: {
		m: "GET",
		b: BASE_PATH,
		s: "s"
	},
	searchStores: {
		m: "GET",
		b: BASE_PATH,
		s: "-search"
	}
};

//#endregion
//#region src/scapi-client/createClients.ts
function createCommerceApiClients(config) {
	const { baseUrl, fetch: customFetch, querySerializer, organizationId: rawOrganizationId, siteId, locale, clientId, clientSecret, redirectUri, onAuthTokenInvalid, proxyHost,...rest } = config;
	const registeredContext = getCloudflareContext$1();
	const effectiveFetch = resolvePlatformFetch(customFetch);
	const effectiveAuth = registeredContext || void 0;
	const effectiveClientSecret = registeredContext ? void 0 : clientSecret;
	const isWorkspace = !!proxyHost;
	const organizationId = isWorkspace ? getWorkspaceSlasOrgId(rawOrganizationId) : rawOrganizationId;
	const requiredParams = {
		baseUrl,
		organizationId,
		siteId,
		clientId,
		redirectUri
	};
	const missingParams = Object.entries(requiredParams).filter(([, value]) => !value).map(([key]) => key);
	if (missingParams.length > 0) throw new Error(`Missing required configuration: ${missingParams.join(", ")}. These parameters are required for creating Commerce API clients.`);
	const clientOptions = {
		...effectiveFetch ? { fetch: effectiveFetch } : {},
		querySerializer: querySerializer || defaultQuerySerializer,
		...rest
	};
	const globalParams = {
		organizationId,
		siteId,
		...locale ? { locale } : {}
	};
	const createClientOptions = onAuthTokenInvalid ? { onAuthTokenInvalid } : void 0;
	const globalParamsWithoutLocale = {
		organizationId,
		siteId
	};
	const paramsFor = (key) => BUILT_IN_CLIENT_DEFAULTS[key].supportsLocale ? globalParams : globalParamsWithoutLocale;
	const baseUrlFor = (key) => `${baseUrl}${BUILT_IN_CLIENT_DEFAULTS[key].basePath}`;
	const shopperAvailability = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperAvailability"),
		...clientOptions
	}), operations, paramsFor("shopperAvailability"), createClientOptions);
	const shopperBasketsV1 = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperBasketsV1"),
		...clientOptions
	}), operations$1, paramsFor("shopperBasketsV1"), createClientOptions);
	const shopperBasketsV2 = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperBasketsV2"),
		...clientOptions
	}), operations$2, paramsFor("shopperBasketsV2"), createClientOptions);
	const shopperConfigurations = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperConfigurations"),
		...clientOptions
	}), operations$3, paramsFor("shopperConfigurations"), createClientOptions);
	const shopperConsents = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperConsents"),
		...clientOptions
	}), operations$4, paramsFor("shopperConsents"), createClientOptions);
	const shopperContext = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperContext"),
		...clientOptions
	}), operations$5, paramsFor("shopperContext"), createClientOptions);
	const shopperCustomers = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperCustomers"),
		...clientOptions
	}), operations$6, paramsFor("shopperCustomers"), createClientOptions);
	const shopperDeliveryEstimates = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperDeliveryEstimates"),
		...clientOptions
	}), operations$7, paramsFor("shopperDeliveryEstimates"), createClientOptions);
	const shopperExperience = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperExperience"),
		...clientOptions
	}), operations$8, paramsFor("shopperExperience"), createClientOptions);
	const shopperGiftCertificates = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperGiftCertificates"),
		...clientOptions
	}), operations$9, paramsFor("shopperGiftCertificates"), createClientOptions);
	const shopperLogin = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperLogin"),
		...clientOptions
	}), operations$10, paramsFor("shopperLogin"), createClientOptions);
	const shopperOrders = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperOrders"),
		...clientOptions
	}), operations$11, paramsFor("shopperOrders"), createClientOptions);
	const shopperPayments = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperPayments"),
		...clientOptions
	}), operations$12, paramsFor("shopperPayments"), createClientOptions);
	const shopperProducts = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperProducts"),
		...clientOptions
	}), operations$13, paramsFor("shopperProducts"), createClientOptions);
	const shopperPromotions = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperPromotions"),
		...clientOptions
	}), operations$14, paramsFor("shopperPromotions"), createClientOptions);
	const shopperSearch = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperSearch"),
		...clientOptions
	}), operations$15, paramsFor("shopperSearch"), createClientOptions);
	const shopperSeo = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperSeo"),
		...clientOptions
	}), operations$16, paramsFor("shopperSeo"), createClientOptions);
	const shopperStores = createClient(createBaseClient({
		baseUrl: baseUrlFor("shopperStores"),
		...clientOptions
	}), operations$17, paramsFor("shopperStores"), createClientOptions);
	const allClients = [
		shopperAvailability,
		shopperBasketsV1,
		shopperBasketsV2,
		shopperConfigurations,
		shopperConsents,
		shopperContext,
		shopperCustomers,
		shopperDeliveryEstimates,
		shopperExperience,
		shopperGiftCertificates,
		shopperLogin,
		shopperOrders,
		shopperPayments,
		shopperProducts,
		shopperPromotions,
		shopperSearch,
		shopperSeo,
		shopperStores
	];
	if (isWorkspace && organizationId !== rawOrganizationId) {
		const workspaceOrgIdMiddleware = { onRequest({ request }) {
			const url = new URL(request.url);
			if (!SLAS_AUTH_ENDPOINTS.some((path) => url.pathname.includes(path))) {
				url.pathname = url.pathname.replace(`/organizations/${organizationId}/`, `/organizations/${rawOrganizationId}/`);
				return new Request(url, request);
			}
			return request;
		} };
		allClients.forEach((client) => client.use(workspaceOrgIdMiddleware));
	}
	const standardAuth = createAuthHelpers({
		shopperLoginClient: shopperLogin,
		clientId,
		clientSecret: effectiveClientSecret,
		redirectUri,
		organizationId,
		siteId,
		baseUrl,
		proxyHost
	});
	return {
		shopperAvailability,
		shopperBasketsV1,
		shopperBasketsV2,
		shopperConfigurations,
		shopperConsents,
		shopperContext,
		shopperCustomers,
		shopperDeliveryEstimates,
		shopperExperience,
		shopperGiftCertificates,
		shopperLogin,
		shopperOrders,
		shopperPayments,
		shopperProducts,
		shopperPromotions,
		shopperSearch,
		shopperSeo,
		shopperStores,
		auth: effectiveAuth ? createAdapterAuthHelpers(effectiveAuth, {
			redirectUri,
			siteId,
			webAuthn: standardAuth.webAuthn
		}) : standardAuth,
		basket: createBasketHelpers({ shopperBasketsClient: shopperBasketsV2 }),
		use: (middleware) => {
			allClients.forEach((client) => client.use(middleware));
		}
	};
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
//#region src/cloudflare/cache-key.ts
const PRIVATE_FAMILIES = new Set([
	"shopper-baskets",
	"shopper-customers",
	"shopper-orders",
	"shopper-context",
	"shopper-payments",
	"shopper-consents"
]);
/** Extract the API family (e.g. `shopper-products`) from a SCAPI path. */
function getApiFamily(scapiPath) {
	const match = scapiPath.match(/\/([^/]+\/[^/]+)\//);
	if (!match) return null;
	return match[1].split("/")[1] ?? null;
}
/** Whether a SCAPI path belongs to a private (user-scoped) family. */
function isPrivateFamily(scapiPath) {
	const family = getApiFamily(scapiPath);
	return family ? PRIVATE_FAMILIES.has(family) : false;
}
/**
* Normalize the query string so keys sort stably and irrelevant noise
* (cache-busters etc.) doesn't fragment the cache. Same shape used by
* platform's `normalizeSearch()` so the local and prod cache keys match.
*/
function normalizeSearch(search) {
	if (!search || search === "?") return "";
	const raw = search.startsWith("?") ? search.slice(1) : search;
	const sorted = [...new URLSearchParams(raw).entries()].sort(([a], [b]) => a.localeCompare(b));
	const rebuilt = new URLSearchParams(sorted).toString();
	return rebuilt ? `?${rebuilt}` : "";
}
/**
* Compute the SCAPI cache key for a given path (with query string).
* Stable across local dev and production so keys can be cross-referenced.
*/
function computeScapiCacheKey(scapiPath) {
	const [path, query] = scapiPath.split("?");
	return `scapi:${path}${normalizeSearch(query ? `?${query}` : "")}`;
}
/**
* Per-family defaults — kept in lockstep with the platform's
* `FAMILY_DEFAULTS` in `storefront-next-edge-platform/src/scapi/ttl.ts`.
* Local dev only ships a single regional bucket (no `group` segmentation),
* so `'group'` is collapsed onto the regional cache here.
*
* Customers can override per-family TTLs / cacheability via
* `config.server.ts` → `commerce.api.scapiCache.familyDefaults`. The override is
* registered once at request init (see `cache-config.ts`) and merged
* here at policy-resolve time.
*/
const FAMILY_DEFAULTS = {
	"shopper-products": {
		freshMs: 10 * 6e4,
		staleMs: 60 * 6e4,
		cacheable: true
	},
	"shopper-search": {
		freshMs: 5 * 6e4,
		staleMs: 30 * 6e4,
		cacheable: true
	},
	"shopper-promotions": {
		freshMs: 5 * 6e4,
		staleMs: 15 * 6e4,
		cacheable: true
	},
	"shopper-stores": {
		freshMs: 30 * 6e4,
		staleMs: 120 * 6e4,
		cacheable: true
	},
	"shopper-experience": {
		freshMs: 10 * 6e4,
		staleMs: 60 * 6e4,
		cacheable: true
	},
	"shopper-seo": {
		freshMs: 30 * 6e4,
		staleMs: 120 * 6e4,
		cacheable: true
	},
	"shopper-discovery": {
		freshMs: 5 * 6e4,
		staleMs: 30 * 6e4,
		cacheable: true
	},
	"shopper-baskets": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	},
	"shopper-customers": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	},
	"shopper-orders": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	},
	"shopper-context": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	},
	"shopper-payments": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	},
	"shopper-consents": {
		freshMs: 0,
		staleMs: 0,
		cacheable: false
	}
};
const DEFAULT_FALLBACK = {
	freshMs: 5 * 6e4,
	staleMs: 30 * 6e4,
	cacheable: true
};
const STALE_MULTIPLIER = 6;
/** Negative-cache window: 404/410 cached briefly so storefront recovers fast on admin edits. */
const NEGATIVE_FRESH_MS = 3e4;
const NEGATIVE_STALE_MS = 3e4;
/** Whether a status code is negatively cacheable (404/410 only). */
function isNegativelyCacheable(status) {
	return status === 404 || status === 410;
}
/**
* Decide how to cache a SCAPI response. Reads the same `x-sfdc-cache-*`
* headers the platform uses, with the same fallback to per-family
* defaults. Honors the `private` scope (skip cache), the `group` scope
* (treat as regional locally — single bucket), and `sfdc_customization:
* HOOK` (a modifyResponse hook fired → treat as private since the response
* is no longer SCAPI-canonical).
*
* Negative cache: 404/410 get a short window (`NEGATIVE_FRESH_MS`).
* Other 4xx and 5xx are not cached.
*/
function resolveCachePolicy(scapiPath, response) {
	if (response.status >= 400) {
		if (isNegativelyCacheable(response.status)) return {
			cacheable: true,
			freshMs: NEGATIVE_FRESH_MS,
			staleMs: NEGATIVE_STALE_MS
		};
		return {
			cacheable: false,
			freshMs: 0,
			staleMs: 0
		};
	}
	const scopeHeader = response.headers.get("x-sfdc-cache-scope");
	const hookFired = response.headers.get("sfdc_customization")?.toUpperCase() === "HOOK";
	const family = getApiFamily(scapiPath);
	const familyOverride = family ? getCacheFamilyOverride(family) : void 0;
	const familyDefault = {
		...(family ? FAMILY_DEFAULTS[family] : void 0) ?? DEFAULT_FALLBACK,
		...familyOverride ?? {}
	};
	let scope;
	if (scopeHeader === "regional" || scopeHeader === "group" || scopeHeader === "private") scope = scopeHeader;
	else if (hookFired) scope = "private";
	else scope = familyDefault.cacheable ? "regional" : "private";
	if (scope === "private") return {
		cacheable: false,
		freshMs: 0,
		staleMs: 0
	};
	const cacheTtlHeader = response.headers.get("x-sfdc-cache-ttl");
	const cacheAgeHeader = response.headers.get("x-sfdc-cache-age");
	let freshMs;
	let staleMs;
	if (cacheTtlHeader !== null) {
		const ttlSeconds = parseInt(cacheTtlHeader, 10) || 0;
		const ageSeconds = parseInt(cacheAgeHeader || "0", 10) || 0;
		freshMs = Math.max(ttlSeconds - ageSeconds, 0) * 1e3;
		staleMs = freshMs * STALE_MULTIPLIER;
	} else {
		freshMs = familyDefault.freshMs;
		staleMs = familyDefault.staleMs;
	}
	if (freshMs === 0) return {
		cacheable: false,
		freshMs: 0,
		staleMs: 0
	};
	return {
		cacheable: true,
		freshMs,
		staleMs
	};
}

//#endregion
//#region src/cloudflare/local.ts
/**
* Local-dev implementation of `CloudflarePlatformContext`. Lives in the runtime SDK so
* the SDK-hosted Cloudflare entry can use it for its dev branch.
*
* Intentionally small:
* 1. `fetchScapi` — direct HTTPS to SCAPI (no proxy transport in local
*    dev, no Cloudflare cache for now).
* 2. Getters — site/locale/currency/org/domain/shortCode from env+request.
*
* Auth is NOT owned here. Template's `auth.server.ts` handles SLAS guest
* minting / refresh / cookie persistence directly; LocalCloudflarePlatformContext only
* carries the current request's access token for `fetchScapi` to forward
* as a bearer header. Production's `EdgeRpcTarget` pre-mints through the
* platform's SLAS token pool; that optimization is a prod-only path and
* not mirrored locally.
*/
var LocalCloudflarePlatformContext = class LocalCloudflarePlatformContext {
	init;
	constructor(init) {
		this.init = init;
		markLocalCloudflareContext(this);
	}
	/**
	* Whether the local SCAPI cache is engaged this request. Surfaced
	* by the dev Cloudflare entry via `x-sfnext-local-cache-status` on the
	* outgoing page / `.data` response so a developer can confirm the
	* flag from browser DevTools without scraping the dev console.
	*
	* Local-dev only — production has its own observability for cache state.
	*/
	isLocalCacheEnabled() {
		return isLocalCacheEnabled(this.init.env);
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
			appConfig: args.appConfig ?? null,
			accessToken: null
		});
	}
	/**
	* Templates build SCAPI clients via `createApiClients(context)` at the
	* loader layer, not through this getter. Prod's `EdgeRpcTarget` assembles
	* clients on the platform side before dispatch; the local path keeps
	* the existing template shape and does not re-assemble.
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
	/**
	* Build a per-request SDK auth client the way the template would have
	* built one before the Cloudflare refactor. In local dev we have
	* `process.env.COMMERCE_API_SLAS_SECRET` in scope (a plain local Cloudflare
	* emulator run propagates the host shell's env), so the SDK path works exactly
	* like MRT: no pool, no credential stub, direct SLAS over HTTPS.
	*
	* This helper exists so every `CloudflarePlatformContext` auth RPC in local dev
	* shares one client and consistent config — mirroring the platform's
	* credential-stub hand-off on a single line of code here.
	*
	* `siteId` is the per-call resolved site (mirrors the platform's
	* `EdgeRpcTarget`, which uses the caller-supplied `siteId` — not a
	* fixed instance value — for the SLAS `channel_id`).
	*
	* @env COMMERCE_API_SLAS_SECRET - optional. SLAS client secret.
	*   Required when `app.commerce.api.privateKeyEnabled === true`.
	*   Read via `process.env` through `nodejs_compat`.
	*/
	buildSdkAuthClient(siteId) {
		const appConfig = this.init.appConfig;
		const clientId = appConfig?.commerce?.api?.clientId ?? this.init.scapi.slasClientId;
		if (!clientId) {
			console.error("LocalCloudflarePlatformContext.buildSdkAuthClient: missing clientId");
			return null;
		}
		const slasSecret = appConfig?.commerce?.api?.privateKeyEnabled === true ? globalThis.process?.env?.COMMERCE_API_SLAS_SECRET : void 0;
		const baseUrl = this.init.scapi.baseUrl;
		return createCommerceApiClients({
			baseUrl,
			organizationId: this.init.scapi.orgId,
			siteId,
			locale: this.init.locale,
			clientId,
			clientSecret: slasSecret,
			redirectUri: appConfig?.commerce?.api?.callback ?? "/callback"
		});
	}
	/**
	* Mint a SLAS guest token. In local dev this delegates to the SDK
	* (`clients.auth.loginAsGuest`) — same path the MRT runtime uses.
	* Production routes through the platform's SLAS token pool; local dev
	* has no pool.
	*/
	async loginGuestUser(options) {
		const clients = this.buildSdkAuthClient(options.siteId);
		if (!clients) return null;
		try {
			return await clients.auth.loginAsGuest(options.usid ? { usid: options.usid } : {});
		} catch (error) {
			console.error("LocalCloudflarePlatformContext.loginGuestUser: SDK call failed", { error: error instanceof Error ? error.message : String(error) });
			return null;
		}
	}
	async refreshToken(refreshToken, options) {
		const clients = this.buildSdkAuthClient(options.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.refreshToken: missing clientId");
		return clients.auth.refreshToken({
			refreshToken,
			...options.dnt !== void 0 && { dnt: options.dnt }
		});
	}
	async loginRegisteredUser(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.loginRegisteredUser: missing clientId");
		params.redirectUri;
		return clients.auth.loginWithCredentials({
			username: params.username,
			password: params.password,
			...params.usid && { usid: params.usid },
			...params.dnt !== void 0 && { dnt: params.dnt }
		});
	}
	async getSocialAuthorizationUrl(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.getSocialAuthorizationUrl: missing clientId");
		return clients.auth.social.getAuthorizationUrl({
			hint: params.hint,
			redirectUri: params.redirectUri,
			...params.usid && { usid: params.usid }
		});
	}
	async exchangeSocialCode(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.exchangeSocialCode: missing clientId");
		return clients.auth.social.exchangeCode({
			code: params.code,
			codeVerifier: params.codeVerifier,
			redirectUri: params.redirectUri,
			...params.usid && { usid: params.usid },
			...params.dnt !== void 0 && { dnt: params.dnt }
		});
	}
	async authorizePasswordless(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.authorizePasswordless: missing clientId");
		return clients.auth.passwordless.authorize(params);
	}
	async exchangePasswordlessToken(params) {
		const clients = this.buildSdkAuthClient(this.init.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.exchangePasswordlessToken: missing clientId");
		return clients.auth.passwordless.exchangeToken(params);
	}
	async requestPasswordReset(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.requestPasswordReset: missing clientId");
		return clients.auth.password.requestReset(params);
	}
	async resetPassword(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.resetPassword: missing clientId");
		return clients.auth.password.reset(params);
	}
	async logout(params) {
		const clients = this.buildSdkAuthClient(params.siteId);
		if (!clients) throw new Error("LocalCloudflarePlatformContext.logout: missing clientId");
		return clients.auth.logout(params);
	}
	/**
	* SCAPI fetch with the same cache policy shape as the platform.
	*
	* Reads the upstream `x-sfdc-cache-scope`, `x-sfdc-cache-ttl`,
	* `x-sfdc-cache-age`, and `sfdc_customization` headers via
	* `resolveCachePolicy()` — same parsing the production platform
	* uses, so cache hit/miss behavior in local dev tracks prod for
	* SCAPI calls served by the same realm.
	*
	* Skipped automatically:
	*   - Non-GET methods (write paths must always go upstream).
	*   - Private API families (`shopper-baskets`, `shopper-customers`,
	*     etc. — listed in `cache-key.ts`).
	*   - Responses with `x-sfdc-cache-scope: private`,
	*     `sfdc_customization: HOOK`, or no cacheable scope/TTL.
	*   - Bearer-bound responses (Authorization header set by upstream
	*     resolver) — skipped because the cache key doesn't include
	*     the bearer; matches the platform's regional-only behavior.
	*
	* Stale-while-revalidate: when a stored response is past its fresh
	* window but inside its stale window, we serve it immediately and
	* kick off a background revalidation via `ctx.waitUntil(...)`.
	*
	* `options.tier` is accepted for API parity with `EdgeRpcTarget`
	* but isn't consulted locally — header-driven TTLs win, and the
	* single regional bucket has no per-tier segmentation.
	*/
	async fetchScapi(path, options) {
		const method = (options?.method ?? "GET").toUpperCase();
		const enabled = isLocalCacheEnabled(this.init.env);
		const tierBypass = options?.tier === "realtime" || options?.tier === "session";
		if (!(method === "GET" && !isPrivateFamily(path) && enabled && !tierBypass)) return stampLocalCacheHeaders(await fetchScapiRaw(this.init.scapi, path, {
			method,
			headers: options?.headers,
			body: options?.body,
			accessToken: this.init.accessToken
		}), {
			status: !enabled ? "disabled" : "bypass",
			key: path
		});
		const cache = this.getCacheStub();
		const cacheKey = computeScapiCacheKey(path);
		if (cache) {
			const cached = await cache.getScapiResponse(cacheKey);
			if (cached) {
				console.log(`[scapi-cache] ${cached.stale ? "STALE" : "HIT "} ${path}`);
				if (cached.stale) this.init.ctx.waitUntil(this.revalidate(path, options, cacheKey, cache));
				return stampLocalCacheHeaders(new Response(cached.body, {
					status: 200,
					headers: { "content-type": "application/json" }
				}), {
					status: cached.stale ? "stale" : "hit",
					key: cacheKey,
					ageMs: cached.ageMs
				});
			}
		}
		console.log(`[scapi-cache] MISS  ${path}`);
		const response = await fetchScapiRaw(this.init.scapi, path, {
			method,
			headers: options?.headers,
			body: options?.body,
			accessToken: this.init.accessToken
		});
		if (cache) this.init.ctx.waitUntil(this.maybeStore(path, response.clone(), cacheKey, cache, {
			freshMs: options?.freshMs,
			staleMs: options?.staleMs
		}));
		return stampLocalCacheHeaders(response, {
			status: "miss",
			key: cacheKey
		});
	}
	/**
	* Resolve the bound `LOCAL_SCAPI_CACHE` stateful store stub for this
	* request, or `null` when the binding isn't present (e.g. a unit
	* test that constructs `LocalCloudflarePlatformContext` without a real env).
	*/
	getCacheStub() {
		const ns = this.init.env.LOCAL_SCAPI_CACHE;
		if (!ns || typeof ns.idFromName !== "function") return null;
		const id = ns.idFromName("local-scapi-cache");
		return ns.get(id);
	}
	/**
	* Fetch a SCAPI response and write it through if the cache policy
	* permits. Used as both the foreground store path and the
	* background revalidation fired off when a stale response served.
	*/
	async maybeStore(path, response, cacheKey, cache, overrides) {
		const policy = resolveCachePolicy(path, response);
		if (!policy.cacheable) return;
		const freshMs = overrides?.freshMs ?? policy.freshMs;
		const staleMs = overrides?.staleMs ?? policy.staleMs;
		const body = await response.text();
		await cache.cacheScapiResponse(cacheKey, body, freshMs, staleMs);
	}
	async revalidate(path, options, cacheKey, cache) {
		try {
			const fresh = await fetchScapiRaw(this.init.scapi, path, {
				method: options?.method ?? "GET",
				headers: options?.headers,
				body: options?.body,
				accessToken: this.init.accessToken
			});
			await this.maybeStore(path, fresh, cacheKey, cache, {
				freshMs: options?.freshMs,
				staleMs: options?.staleMs
			});
		} catch {}
	}
};
function detectLocaleFromPath(pathname) {
	const segment = pathname.split("/").filter(Boolean)[0];
	if (!segment) return null;
	return /^[a-z]{2}[-_][A-Z]{2}$/.test(segment) ? segment.replace("_", "-") : null;
}
/**
* Local Cloudflare cache opt-in.
*
* The local SCAPI cache is **disabled by default** — every call hits
* SCAPI fresh. Template developers opt in by setting
* `SFNEXT_CLOUDFLARE_LOCAL_CACHE=true` in their `.env`. Useful when:
*  - simulating production cache behavior locally
*  - tuning per-family TTLs against real SCAPI traffic
*  - exercising stale-while-revalidate paths during dev
*
* Production caching is platform-side and unaffected by this flag —
* it only governs the local dev SQLite cache fronting `LocalCloudflarePlatformContext`.
*
* The flag is read from the Cloudflare bundle's `env` (stamped into the config `vars`
* by `loadWorkerConfig`) — the Cloudflare runtime's `process.env` is a separate empty
* bag from the parent Node process, so reading directly from `env`
* is the only path that works.
*
* @env SFNEXT_CLOUDFLARE_LOCAL_CACHE - optional. `'true'` or `'1'` engages
*   the local SCAPI cache. Anything else (default) keeps it off.
*/
function isLocalCacheEnabled(env) {
	const value = env.SFNEXT_CLOUDFLARE_LOCAL_CACHE;
	return value === "true" || value === "1";
}
/**
* Stamp local-dev SCAPI cache disposition on a `Response`. Non-mutating —
* returns a fresh `Response` because some `Response` instances (e.g.
* cached bodies built from a string) have read-only header bags. Headers:
*
*   - `x-sfnext-local-cache-status`: hit | stale | miss | bypass | disabled
*   - `x-sfnext-local-cache-key`: cache key (or SCAPI path for bypass/disabled)
*   - `x-sfnext-local-cache-age`: ms since the entry was written (hit/stale only)
*
* Local-dev only — production has its own platform-side observability.
*/
function stampLocalCacheHeaders(response, info) {
	const headers = new Headers(response.headers);
	headers.set("x-sfnext-local-cache-status", info.status);
	headers.set("x-sfnext-local-cache-key", info.key);
	if (typeof info.ageMs === "number") headers.set("x-sfnext-local-cache-age", String(Math.round(info.ageMs)));
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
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
* On MRT this function is never invoked — `createCloudflareWorker` is the
* Cloudflare-only entry — so MRT consumers always see `getCloudflareContext()`
* return `undefined`.
*/
function runWithCloudflareContext(platformContext, fn) {
	return storage.run(platformContext, fn);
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
	return storage.getStore();
}
registerCloudflareContextGetter(getCloudflareContext);

//#endregion
export { LocalCloudflarePlatformContext, cloudflareContextKey, computeScapiCacheKey, fetchScapiRaw, getApiFamily, getCacheFamilyOverride, getCacheOperationOverride, getCloudflareContext, isPrivateFamily, isRealmConfigError, normalizeSearch, runWithCloudflareContext, setCacheFamilyOverrides, setCacheOverrides };
//# sourceMappingURL=cloudflare.js.map