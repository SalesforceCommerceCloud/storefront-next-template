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
 * Proxy client factory for operation-based API calls
 *
 * This module creates a proxied version of an openapi-fetch client that
 * allows calling operations by their operation name instead of using
 * HTTP methods and path strings.
 *
 * Example transformation:
 *   Before: client.GET('/organizations/{organizationId}/categories', options)
 *   After:  client.getCategories(options)
 *
 * The proxy maintains full type safety and has minimal runtime overhead.
 */
import type { Client } from 'openapi-fetch';
import type { OperationAuthorizationPolicy, OperationMap, ProxyClient } from './proxy-types';
import { ApiError, type ErrorDetail } from './ApiError';
import { AuthTokenInvalidError } from './AuthTokenInvalidError';
import { SLAS_AUTH_ENDPOINTS } from './constants';
import type { ClientContextTokenManager, ClientContextTokenSnapshot, SCAPIRequestAuth } from './auth/types';
import { createTieredPromise, type TieredPromise, type ScapiCacheTier, type TierOverride } from './tiered-promise';
import { getCacheOperationOverride } from './cache-config';
import { createTierChannelMiddleware } from './tier-channel';

const CLIENT_CONTEXT_TOKEN_SECURITY_SCHEME = 'ShopperClientContextToken';
const RUNTIME_OWNED_AUTH_HEADERS = new Set(['authorization', 'sfdc_usid', 'sfdc_dw_dnt', 'dnt']);

/** Server-only authentication state resolved for an individual SCAPI request. */
export type RequestAuth = SCAPIRequestAuth;

/** Resolves trusted request auth state without exposing credentials to callers. */
export type RequestAuthAccessor = () => Promise<RequestAuth | undefined>;

/**
 * Optional hooks for client behavior.
 */
export interface CreateClientOptions {
    /** Callback invoked when an auth token is deemed invalid */
    onAuthTokenInvalid?: (response: Response) => void;
    /** Server-only request auth used by the operation dispatcher. */
    getRequestAuth?: RequestAuthAccessor;
    /** Preserve endpoint-owned SLAS credentials except where the operation requires a shopper token. */
    shopperTokenOperationsOnly?: boolean;
    /** Server-only CCT lifecycle manager used for client-context guest requests. */
    clientContextTokenManager?: ClientContextTokenManager;
    /**
     * Client family key — qualifies operation names for cache-config
     * lookup. The runtime builds the operation cache key as
     * `${clientKey}.${operationName}` and consults
     * `getCacheOperationOverride()` for it. Built-in clients pass the
     * SCAPI family (`'shopper-products'`); custom clients pass their
     * registry key (`'loyalty'` etc.). Omit when no operation-level
     * cache overrides should apply (legacy callers).
     */
    clientKey?: string;
}

/** Raised before a CCT request calls an operation without a CCT security alternative. */
export class ClientContextAuthorizationError extends Error {
    constructor() {
        super('The requested operation does not allow client-context authorization');
        this.name = 'ClientContextAuthorizationError';
    }
}

/**
 * Global request parameters that are automatically merged into every API call.
 *
 * When provided to createClient, these values will be merged into every
 * operation call, eliminating the need to pass them manually each time.
 */
export interface GlobalRequestParameters {
    /** Organization ID to merge into path parameters */
    organizationId: string;
    /** Site ID to merge into query parameters */
    siteId: string;
    /** Locale to merge into query parameters (optional) */
    locale?: string;
}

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
function buildRequestOptions(
    // oxlint-disable-next-line @typescript-eslint/no-explicit-any
    options: any,
    globalParams?: GlobalRequestParameters
    // oxlint-disable-next-line @typescript-eslint/no-explicit-any
): any {
    if (!globalParams) return options;

    return {
        ...options,
        params: {
            ...options?.params,
            path: {
                organizationId: globalParams.organizationId, // Global default
                ...options?.params?.path, // Caller-provided overrides
            },
            query: {
                siteId: globalParams.siteId, // Global default
                ...(globalParams.locale ? { locale: globalParams.locale } : {}), // Global default (if provided)
                ...options?.params?.query, // Caller-provided overrides
            },
        },
    };
}

function allowsSecurityScheme(policy: OperationAuthorizationPolicy | undefined, scheme: string): boolean {
    return policy?.some((alternative) => alternative.includes(scheme)) ?? false;
}

// oxlint-disable-next-line @typescript-eslint/no-explicit-any
function removeCallerHeaders(options: any, headerNames: ReadonlySet<string>): any {
    if (!options) return options;

    const headers = new Headers(options.headers);
    for (const headerName of headerNames) {
        headers.delete(headerName);
    }

    const parameterHeaders = options.params?.header;
    if (!parameterHeaders) {
        return { ...options, headers };
    }

    const rest = { ...parameterHeaders };
    for (const key of Object.keys(rest)) {
        if (headerNames.has(key.toLowerCase())) {
            delete rest[key];
        }
    }
    return {
        ...options,
        headers,
        params: {
            ...options.params,
            header: rest,
        },
    };
}

// oxlint-disable-next-line @typescript-eslint/no-explicit-any -- openapi-fetch request options vary by generated operation.
function removeCallerOwnedCCTHeaders(options: any): any {
    return removeCallerHeaders(options, RUNTIME_OWNED_AUTH_HEADERS);
}

// oxlint-disable-next-line @typescript-eslint/no-explicit-any -- openapi-fetch request options vary by generated operation.
function removeCallerAuthorizationHeader(options: any): any {
    return removeCallerHeaders(options, new Set(['authorization']));
}

/* oxlint-disable @typescript-eslint/no-explicit-any -- openapi-fetch request options vary by generated operation. */
function withShopperToken(options: any, accessToken: string): any {
    const authorized = removeCallerAuthorizationHeader(options) ?? { headers: new Headers() };
    (authorized.headers as Headers).set('Authorization', `Bearer ${accessToken}`);
    return authorized;
}
/* oxlint-enable @typescript-eslint/no-explicit-any */

// `/oauth2/webauthn/passkey/*` is Bearer-authenticated (unlike register/authenticate, which use
// Basic auth), so a 401 there is a real expired/invalid token that must go through the normal
// refresh flow. It's excluded here even though it matches the broader SLAS_AUTH_ENDPOINTS entry
// used elsewhere to skip Bearer auto-injection.
const isSlasAuthResponse = (pathname: string): boolean =>
    !pathname.includes('/oauth2/webauthn/passkey') && SLAS_AUTH_ENDPOINTS.some((path) => pathname.includes(path));

const isTokenInvalidExemptResponse = (url: string): boolean => {
    try {
        return isSlasAuthResponse(new URL(url).pathname);
    } catch {
        return isSlasAuthResponse(url);
    }
};

const isOtpEndpoint = (url: string): boolean => {
    try {
        const parsedUrl = new URL(url);
        return parsedUrl.pathname.includes('/oauth2/otp/');
    } catch {
        return url.includes('/oauth2/otp/');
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
// oxlint-disable-next-line @typescript-eslint/no-explicit-any
export function createClient<TClient extends Client<any, any>, TOperations extends OperationMap>(
    client: TClient,
    operations: TOperations,
    globalParams?: GlobalRequestParameters,
    options?: CreateClientOptions
): ProxyClient<TClient, TOperations> {
    // Create and return the proxy
    return new Proxy(client, {
        /**
         * Proxy get trap - intercepts property access
         *
         * When a property is accessed on the proxy client:
         * 1. Check if it's an operation method name
         * 2. If yes, return a function that calls the appropriate HTTP method
         * 3. If no, return the original client property
         *
         * @param target - The original client instance
         * @param prop - The property being accessed
         * @returns The property value or operation method function
         */
        get(target, prop) {
            // Check if this is an operation method
            if (typeof prop === 'string' && prop in operations) {
                const operationInfo = operations[prop];

                // Extract operation info with abbreviated keys
                // m: HTTP method, b: base path, s: suffix path
                const { m: method, b: base, s: suffix } = operationInfo;

                // Reconstruct the full path from base + suffix
                const path = base + suffix;

                // Per-operation cache config (config.server.ts →
                // commerce.api.scapiCache.operationDefaults). Looked up by qualified
                // `clientKey.operationName` key — `clientKey` is the
                // SCAPI family for built-ins, the customClients
                // registry key for custom APIs. Per-call chainable
                // (`.shared()`, `.realtime()`, etc.) wins over this
                // default; this op default wins over the family
                // default.
                const operationKey = options?.clientKey ? `${options.clientKey}.${prop}` : undefined;

                // Return a function that produces a TieredPromise. The
                // fetch is DEFERRED inside the launcher — calling
                // `clients.x.y({...}).realtime()` must reach the tier
                // method BEFORE the outbound request has been
                // dispatched, otherwise the tier/TTL override would
                // have nothing left to attach itself to.
                // oxlint-disable-next-line @typescript-eslint/no-explicit-any
                return function (this: any, callOptions?: any): TieredPromise<unknown> {
                    return createTieredPromise(
                        async (tier: ScapiCacheTier | undefined, tierOverrides?: TierOverride) => {
                            // Apply op-level override only when the
                            // caller didn't chain. Per-call chainable
                            // wins.
                            const opOverride = operationKey ? getCacheOperationOverride(operationKey) : undefined;
                            const effectiveTier = tier ?? opOverride?.tier;
                            const effectiveOverrides =
                                tier !== undefined || tierOverrides !== undefined
                                    ? tierOverrides
                                    : opOverride
                                      ? { freshMs: opOverride.freshMs, staleMs: opOverride.staleMs }
                                      : undefined;

                            return executeOperation({
                                target,
                                method,
                                path,
                                operationInfo,
                                callOptions,
                                globalParams,
                                options,
                                tier: effectiveTier,
                                tierOverrides: effectiveOverrides,
                            });
                        }
                    );
                };
            }

            // Only pass through middleware methods (use, eject)
            // All other properties (GET, POST, etc.) are intentionally hidden
            if (prop === 'use' || prop === 'eject') {
                // oxlint-disable-next-line @typescript-eslint/no-explicit-any
                const value = (target as any)[prop];
                if (typeof value === 'function') {
                    return value.bind(target);
                }
                return value;
            }

            // Undefined for any other property access
            return undefined;
        },
    }) as ProxyClient<TClient, TOperations>;
}

/**
 * Execute one operation call. Extracted from the proxy `get` trap so
 * the per-call TieredPromise launcher can defer the fetch and attach
 * the tier/TTL override onto the tier channel (see `tier-channel.ts`)
 * before dispatch.
 */

async function executeOperation(args: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    target: any;
    method: string;
    path: string;
    operationInfo: OperationMap[string];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    callOptions: any;
    globalParams?: GlobalRequestParameters;
    options?: CreateClientOptions;
    tier: ScapiCacheTier | undefined;
    tierOverrides?: TierOverride;
}): Promise<{ data: unknown; response: Response }> {
    const { target, method, path, operationInfo, callOptions, globalParams, options, tier, tierOverrides } = args;

    // Get the HTTP method function (GET, POST, etc.)
    const httpMethod = method.toUpperCase();

    const clientMethod = target[httpMethod];

    if (typeof clientMethod !== 'function') {
        throw new Error(`Client method ${httpMethod} not found. This is likely a bug in the proxy client.`);
    }

    // Build request options with global params (organizationId, siteId)
    // applied as defaults, then attach a request-level middleware that
    // stamps the chosen tier/TTL onto the tier channel when the caller
    // chose one. This never touches a header or the SCAPI wire — see
    // `tier-channel.ts` for why.
    let mergedOptions = buildRequestOptions(callOptions, globalParams);
    if (tier !== undefined || tierOverrides !== undefined) {
        const channelMiddleware = createTierChannelMiddleware({
            ...(tier !== undefined && { tier }),
            ...(tierOverrides?.freshMs !== undefined && { freshMs: tierOverrides.freshMs }),
            ...(tierOverrides?.staleMs !== undefined && { staleMs: tierOverrides.staleMs }),
        });
        mergedOptions = {
            ...(mergedOptions ?? {}),
            middleware: [...(mergedOptions?.middleware ?? []), channelMiddleware],
        };
    }

    // Older generated SLAS overrides lack security metadata; preserve their prior endpoint behavior.
    const needsShopperAuth =
        !options?.shopperTokenOperationsOnly ||
        (operationInfo.a === undefined
            ? !SLAS_AUTH_ENDPOINTS.some((endpoint) => path.includes(endpoint))
            : allowsSecurityScheme(operationInfo.a, 'ShopperToken'));
    const requestAuth = needsShopperAuth ? await options?.getRequestAuth?.() : undefined;
    let cctRequest: { usid: string; dnt: '0' | '1' | undefined; snapshot: ClientContextTokenSnapshot } | undefined;
    let authorizedOptions = mergedOptions;

    if (requestAuth?.type === 'client-context-token') {
        if (!allowsSecurityScheme(operationInfo.a, CLIENT_CONTEXT_TOKEN_SECURITY_SCHEME)) {
            throw new ClientContextAuthorizationError();
        }
        const manager = options?.clientContextTokenManager;
        if (!manager) {
            throw new Error('Client context token manager is required for client-context guest requests');
        }
        const auth = requestAuth;
        const cleanedOptions = removeCallerOwnedCCTHeaders(mergedOptions) ?? {};
        // Run after client middleware so local responses do not acquire a CCT.
        authorizedOptions = {
            ...cleanedOptions,
            middleware: [
                ...(cleanedOptions.middleware ?? []),
                {
                    async onRequest({ request }: { request: Request }) {
                        const snapshot = cctRequest?.snapshot ?? (await manager.getToken());
                        cctRequest = { usid: auth.usid, dnt: auth.dnt, snapshot };
                        request.headers.set('Authorization', `Bearer ${snapshot.clientContextToken}`);
                        request.headers.set('sfdc_usid', auth.usid);
                        request.headers.delete('sfdc_dw_dnt');
                        request.headers.delete('DNT');
                        if (auth.dnt !== undefined) request.headers.set('DNT', auth.dnt);
                        return request;
                    },
                },
            ],
        };
    } else if (requestAuth) {
        // Preserve existing shopper-token behavior for registered and pre-enable guest sessions.
        // Security metadata still determines CCT eligibility, but legacy sessions retain their
        // established SCAPI behavior while migration is rolled out separately.
        authorizedOptions = withShopperToken(mergedOptions, requestAuth.accessToken);
    }

    const invoke = (
        // oxlint-disable-next-line @typescript-eslint/no-explicit-any
        requestOptions: any
        // oxlint-disable-next-line @typescript-eslint/no-explicit-any
    ): Promise<any> =>
        requestOptions !== undefined
            ? clientMethod.call(target, path, requestOptions)
            : clientMethod.call(target, path);

    // Call the HTTP method with the path and authorized options. openapi-fetch returns
    // { data, error, response }; a CCT 401 gets one version-guarded recovery attempt.
    let result = await invoke(authorizedOptions);
    if (cctRequest && result.error !== undefined && result.response.status === 401) {
        const manager = options?.clientContextTokenManager;
        if (!manager) {
            throw new Error('Client context token manager is required for client-context guest requests');
        }
        const replacement = await manager.recoverToken(cctRequest.snapshot.cacheVersion);
        cctRequest.snapshot = replacement;
        result = await invoke(authorizedOptions);
    }

    // If there's an error, throw ApiError with the parsed error from openapi-fetch
    // openapi-fetch classifies non-2xx responses as errors, but OAuth authorize
    // operations explicitly return 303. Manual navigation must remain observable
    // by server auth helpers rather than following Account Manager or throwing.
    const manualAuthorizationRedirect =
        mergedOptions?.redirect === 'manual' &&
        result.response.status === 303 &&
        /\/oauth2\/(?:authorize|login|trusted-agent\/authorize)$/.test(path);
    if (result.error !== undefined && !manualAuthorizationRedirect) {
        const response = result.response;

        // OTP and WebAuthn register/authenticate endpoints return 401 for invalid
        // OTP/credential, not invalid tokens. Don't treat those 401s as auth token
        // invalidation.
        if (response.status === 401 && !isTokenInvalidExemptResponse(response.url) && !isOtpEndpoint(response.url)) {
            if (requestAuth?.type !== 'client-context-token') {
                options?.onAuthTokenInvalid?.(response);
                throw new AuthTokenInvalidError();
            }
        }

        // openapi-fetch has already parsed the response body into result.error
        // Don't try to clone/read the response again as the body is already consumed
        const parsedError = result.error;

        // Convert to ErrorDetail structure
        let body: ErrorDetail;
        if (
            parsedError &&
            typeof parsedError === 'object' &&
            'type' in parsedError &&
            'title' in parsedError &&
            'detail' in parsedError
        ) {
            body = parsedError as ErrorDetail;
        } else {
            body = {
                type: 'Unknown Error',
                title: response.statusText || 'API Error',
                detail: `The API returned a ${response.status} error. See rawBody for details.`,
            };
        }

        let rawBody: string;
        try {
            rawBody = typeof parsedError === 'string' ? parsedError : JSON.stringify(parsedError);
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
            method: httpMethod,
        });
    }

    // On success, return { data, response } without the error property
    return {
        data: result.data,
        response: result.response,
    };
}
