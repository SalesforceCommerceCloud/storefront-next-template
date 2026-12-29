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
import createBaseClient, { type Middleware, type ClientOptions, type Client } from 'openapi-fetch';
import type {
    ShopperAvailability,
    ShopperBasketsV1,
    ShopperBasketsV2,
    ShopperConfigurations,
    ShopperConsents,
    ShopperContext,
    ShopperCustomers,
    ShopperDeliveryEstimates,
    ShopperExperience,
    ShopperGiftCertificates,
    ShopperLogin,
    ShopperOrders,
    ShopperPayments,
    ShopperProducts,
    ShopperPromotions,
    ShopperSearch,
    ShopperSeo,
    ShopperStores,
} from './types';
import { createClient, type GlobalRequestParameters, type RequestAuthAccessor } from './createClient';
import { defaultQuerySerializer } from './defaultQuerySerializer';
import type { OperationMap, ProxyClient } from './proxy-types';
import { createAuthHelpers, type AuthNamespace } from './auth';
import { createBasketHelpers, type BasketHelpersNamespace } from './basket';
import { SLAS_AUTH_ENDPOINTS } from './constants';
import { BUILT_IN_CLIENT_DEFAULTS } from './built-in-clients';
import { getWorkspaceSlasOrgId } from '../workspace';
import { createClientContextTokenManager } from './auth/client-context';
import type { ClientContextTokenManager } from './auth/types';
import type { Logger } from '../logger';
import { isPlatformBasedFetch, resolvePlatformFetch } from './cloudflare-scapi-fetch';

/**
 * Configuration for creating Commerce API clients.
 *
 * Extends openapi-fetch ClientOptions with required organizationId and siteId
 * which will be automatically merged into all API calls as global request parameters.
 */
export interface CommerceApiClientConfig extends ClientOptions {
    /** Base URL for Commerce API (required for building auth URLs) */
    baseUrl: string;
    /** Organization ID - automatically merged into path parameters */
    organizationId: string;
    /** Site ID - automatically merged into query parameters */
    siteId: string;
    /** Locale - automatically merged into query parameters (optional) */
    locale?: string;
    /** SLAS client ID - required for auth operations */
    clientId: string;
    /** SLAS client secret - required for private client auth operations */
    clientSecret?: string;
    /** OAuth redirect URI - must be registered in SLAS configuration */
    redirectUri: string;
    /** Optional callback when access token is invalidated */
    onAuthTokenInvalid?: (response: Response) => void;
    /** Request-scoped logger used for authentication lifecycle events. */
    authLogger?: Logger;
    /** Enables client-context authorization for trusted client-context guest request state. */
    clientContextTokenEnabled?: boolean;
    /** Resolves server-only auth state immediately before a generated SCAPI operation is sent. */
    getRequestAuth?: RequestAuthAccessor;
    /**
     * Direct SCAPI proxy URL for workspace environments (e.g., 'https://scw:25010').
     * When set, the SDK automatically:
     * - Strips 'f_ecom_' prefix from organizationId for SLAS auth endpoints
     * - Rewrites org IDs back to full form for product/search API endpoints
     * - Uses client_credentials grant for guest login (no PKCE)
     */
    proxyHost?: string;
}

/**
 * Creates a SCAPI client that uses the enclosing Commerce client's server-only
 * authorization dispatcher. The dispatcher selects legacy guest, registered
 * shopper, or CCT authorization from request state.
 */
// oxlint-disable-next-line @typescript-eslint/no-explicit-any
export type SCAPIClientFactory = <TClient extends Client<any, any>, TOperations extends OperationMap>(
    client: TClient,
    operations: TOperations,
    globalParams?: GlobalRequestParameters,
    options?: { serviceAccount?: boolean }
) => ProxyClient<TClient, TOperations>;

/**
 * Creates a SLAS client that preserves endpoint-owned credentials and applies
 * shopper authorization only to operations that require a shopper token.
 */
// oxlint-disable-next-line @typescript-eslint/no-explicit-any
export type SLASClientFactory = <TClient extends Client<any, any>, TOperations extends OperationMap>(
    client: TClient,
    operations: TOperations,
    globalParams?: GlobalRequestParameters,
    options?: { serviceAccount?: boolean }
) => ProxyClient<TClient, TOperations>;

// Import operation maps for all APIs
import { operations as shopperAvailabilityOps } from './generated/shopper-availability-v1.operations';
import { operations as shopperBasketsV1Ops } from './generated/shopper-baskets-v1.operations';
import { operations as shopperBasketsV2Ops } from './generated/shopper-baskets-v2.operations';
import { operations as shopperConfigurationsOps } from './generated/shopper-configurations-v1.operations';
import { operations as shopperConsentsOps } from './generated/shopper-consents-v1.operations';
import { operations as shopperContextOps } from './generated/shopper-context-v1.operations';
import { operations as shopperCustomersOps } from './generated/shopper-customers-v1.operations';
import { operations as shopperDeliveryEstimatesOps } from './generated/shopper-delivery-estimates-v1.operations';
import { operations as shopperExperienceOps } from './generated/shopper-experience-v1.operations';
import { operations as shopperGiftCertificatesOps } from './generated/shopper-gift-certificates-v1.operations';
// May 2026 - The shopper login has been renamed to auth but we continue to ship the client namespace as `shopperLogin` for backwards compatibility
import { operations as shopperLoginOps } from './generated/auth-v1.operations';
import { operations as shopperOrdersOps } from './generated/shopper-orders-v1.operations';
import { operations as shopperPaymentsOps } from './generated/shopper-payments-v1.operations';
import { operations as shopperProductsOps } from './generated/shopper-products-v1.operations';
import { operations as shopperPromotionsOps } from './generated/shopper-promotions-v1.operations';
import { operations as shopperSearchOps } from './generated/shopper-search-v1.operations';
import { operations as shopperSeoOps } from './generated/shopper-seo-v1.operations';
import { operations as shopperStoresOps } from './generated/shopper-stores-v1.operations';

export type Clients = {
    shopperAvailability: ProxyClient<Client<ShopperAvailability.endpoints>, typeof shopperAvailabilityOps>;
    shopperBasketsV1: ProxyClient<Client<ShopperBasketsV1.endpoints>, typeof shopperBasketsV1Ops>;
    shopperBasketsV2: ProxyClient<Client<ShopperBasketsV2.endpoints>, typeof shopperBasketsV2Ops>;
    shopperConfigurations: ProxyClient<Client<ShopperConfigurations.endpoints>, typeof shopperConfigurationsOps>;
    shopperConsents: ProxyClient<Client<ShopperConsents.endpoints>, typeof shopperConsentsOps>;
    shopperContext: ProxyClient<Client<ShopperContext.endpoints>, typeof shopperContextOps>;
    shopperCustomers: ProxyClient<Client<ShopperCustomers.endpoints>, typeof shopperCustomersOps>;
    shopperDeliveryEstimates: ProxyClient<
        Client<ShopperDeliveryEstimates.endpoints>,
        typeof shopperDeliveryEstimatesOps
    >;
    shopperExperience: ProxyClient<Client<ShopperExperience.endpoints>, typeof shopperExperienceOps>;
    shopperGiftCertificates: ProxyClient<Client<ShopperGiftCertificates.endpoints>, typeof shopperGiftCertificatesOps>;
    shopperLogin: ProxyClient<Client<ShopperLogin.endpoints>, typeof shopperLoginOps>;
    shopperOrders: ProxyClient<Client<ShopperOrders.endpoints>, typeof shopperOrdersOps>;
    shopperPayments: ProxyClient<Client<ShopperPayments.endpoints>, typeof shopperPaymentsOps>;
    shopperProducts: ProxyClient<Client<ShopperProducts.endpoints>, typeof shopperProductsOps>;
    shopperPromotions: ProxyClient<Client<ShopperPromotions.endpoints>, typeof shopperPromotionsOps>;
    shopperSearch: ProxyClient<Client<ShopperSearch.endpoints>, typeof shopperSearchOps>;
    shopperSeo: ProxyClient<Client<ShopperSeo.endpoints>, typeof shopperSeoOps>;
    shopperStores: ProxyClient<Client<ShopperStores.endpoints>, typeof shopperStoresOps>;
    /** Authentication helpers for SLAS operations */
    auth: AuthNamespace;
    /** Basket helper utilities */
    basket: BasketHelpersNamespace;
    /**
     * Creates a generated SCAPI client with this instance's server-only authorization dispatcher.
     * The dispatcher selects legacy guest, registered shopper, or CCT authorization per request.
     */
    createSCAPIClient: SCAPIClientFactory;
    /** Creates a generated SLAS client that preserves SLAS endpoint authentication. */
    createSLASClient: SLASClientFactory;
    use: (middleware: Middleware) => void;
};

export function createCommerceApiClients(config: CommerceApiClientConfig): Clients {
    const {
        baseUrl,
        fetch: customFetch,
        querySerializer,
        organizationId: rawOrganizationId,
        siteId,
        locale,
        clientId,
        clientSecret,
        redirectUri,
        onAuthTokenInvalid,
        clientContextTokenEnabled,
        authLogger,
        getRequestAuth,
        proxyHost,
        ...rest
    } = config;

    // On Cloudflare, `resolvePlatformFetch` routes SCAPI through the platform's `scapi.fetch` and SLAS directly to
    // SLAS, so the client secret below never reaches the platform. Auth itself is the same on every runtime.
    // openapi-fetch's `ClientOptions.fetch` is typed narrower (`(input: Request) => ...`) than the `typeof fetch` that
    // `resolvePlatformFetch` and `isPlatformBasedFetch` expect, but every real caller supplies a full fetch-compatible
    // function (the narrower type only exists because openapi-fetch always calls it with a `Request`), so widening it
    // here is safe.
    const platformBasedFetch = customFetch && isPlatformBasedFetch(customFetch as typeof fetch);
    // On Cloudflare, a `fetch` that is not built on the platform transport (see `wrapPlatformFetch`) would reach the
    // SCAPI host directly, so the platform's transport is used instead.
    const effectiveFetch = platformBasedFetch
        ? (customFetch as typeof fetch)
        : resolvePlatformFetch(customFetch as typeof fetch | undefined);

    // In workspace environments (proxyHost set), SLAS auth endpoints use the org ID
    // without the 'f_ecom_' prefix, but product/search APIs need the full org ID.
    // We pass the stripped org ID to the SDK and use middleware to rewrite for non-SLAS endpoints.
    const isWorkspace = !!proxyHost;
    const organizationId = isWorkspace ? getWorkspaceSlasOrgId(rawOrganizationId) : rawOrganizationId;

    // Validate required parameters
    const requiredParams = { baseUrl, organizationId, siteId, clientId, redirectUri } as const;
    const missingParams = Object.entries(requiredParams)
        .filter(([, value]) => !value)
        .map(([key]) => key);
    if (missingParams.length > 0) {
        throw new Error(
            `Missing required configuration: ${missingParams.join(', ')}. These parameters are required for creating Commerce API clients.`
        );
    }

    const clientOptions = {
        ...(effectiveFetch ? { fetch: effectiveFetch } : {}),
        querySerializer: querySerializer || defaultQuerySerializer,
        ...rest,
    };

    // Global request parameters to merge organizationId, siteId, and locale into all calls
    const globalParams: GlobalRequestParameters = {
        organizationId,
        siteId,
        ...(locale ? { locale } : {}),
    };

    let clientContextTokenManager: ClientContextTokenManager | undefined;
    const shopperLoginClientOptions = {
        ...(onAuthTokenInvalid ? { onAuthTokenInvalid } : {}),
        ...(getRequestAuth ? { getRequestAuth } : {}),
        shopperTokenOperationsOnly: true,
        get clientContextTokenManager() {
            return clientContextTokenManager;
        },
    };
    const createClientOptions =
        onAuthTokenInvalid || getRequestAuth
            ? {
                  ...(onAuthTokenInvalid ? { onAuthTokenInvalid } : {}),
                  ...(getRequestAuth ? { getRequestAuth } : {}),
                  get clientContextTokenManager() {
                      return clientContextTokenManager;
                  },
              }
            : undefined;

    // Some APIs don't support locale parameter - exclude it for those clients
    const globalParamsWithoutLocale: GlobalRequestParameters = {
        organizationId,
        siteId,
    };

    // Per-client basePath and locale-awareness come from BUILT_IN_CLIENT_DEFAULTS so
    // that the dev CLI's `sfnext scapi add` can read the same map and produce overrides
    // that behave identically to the SDK client they replace. Calls are written out
    // explicitly (rather than via a helper) so each client's ops literal type is
    // preserved through to the returned proxy — that drives the per-method type-safe
    // surface on `Clients`.
    const paramsFor = (key: keyof typeof BUILT_IN_CLIENT_DEFAULTS): GlobalRequestParameters =>
        BUILT_IN_CLIENT_DEFAULTS[key].supportsLocale ? globalParams : globalParamsWithoutLocale;
    const baseUrlFor = (key: keyof typeof BUILT_IN_CLIENT_DEFAULTS): string =>
        `${baseUrl}${BUILT_IN_CLIENT_DEFAULTS[key].basePath}`;

    const shopperAvailability = createClient(
        createBaseClient<ShopperAvailability.endpoints>({
            baseUrl: baseUrlFor('shopperAvailability'),
            ...clientOptions,
        }),
        shopperAvailabilityOps,
        paramsFor('shopperAvailability'),
        createClientOptions
    );
    const shopperBasketsV1 = createClient(
        createBaseClient<ShopperBasketsV1.endpoints>({ baseUrl: baseUrlFor('shopperBasketsV1'), ...clientOptions }),
        shopperBasketsV1Ops,
        paramsFor('shopperBasketsV1'),
        createClientOptions
    );
    const shopperBasketsV2 = createClient(
        createBaseClient<ShopperBasketsV2.endpoints>({ baseUrl: baseUrlFor('shopperBasketsV2'), ...clientOptions }),
        shopperBasketsV2Ops,
        paramsFor('shopperBasketsV2'),
        createClientOptions
    );
    const shopperConfigurations = createClient(
        createBaseClient<ShopperConfigurations.endpoints>({
            baseUrl: baseUrlFor('shopperConfigurations'),
            ...clientOptions,
        }),
        shopperConfigurationsOps,
        paramsFor('shopperConfigurations'),
        createClientOptions
    );
    const shopperConsents = createClient(
        createBaseClient<ShopperConsents.endpoints>({ baseUrl: baseUrlFor('shopperConsents'), ...clientOptions }),
        shopperConsentsOps,
        paramsFor('shopperConsents'),
        createClientOptions
    );
    const shopperContext = createClient(
        createBaseClient<ShopperContext.endpoints>({ baseUrl: baseUrlFor('shopperContext'), ...clientOptions }),
        shopperContextOps,
        paramsFor('shopperContext'),
        createClientOptions
    );
    const shopperCustomers = createClient(
        createBaseClient<ShopperCustomers.endpoints>({ baseUrl: baseUrlFor('shopperCustomers'), ...clientOptions }),
        shopperCustomersOps,
        paramsFor('shopperCustomers'),
        createClientOptions
    );
    const shopperDeliveryEstimates = createClient(
        createBaseClient<ShopperDeliveryEstimates.endpoints>({
            baseUrl: baseUrlFor('shopperDeliveryEstimates'),
            ...clientOptions,
        }),
        shopperDeliveryEstimatesOps,
        paramsFor('shopperDeliveryEstimates'),
        createClientOptions
    );
    const shopperExperience = createClient(
        createBaseClient<ShopperExperience.endpoints>({ baseUrl: baseUrlFor('shopperExperience'), ...clientOptions }),
        shopperExperienceOps,
        paramsFor('shopperExperience'),
        createClientOptions
    );
    const shopperGiftCertificates = createClient(
        createBaseClient<ShopperGiftCertificates.endpoints>({
            baseUrl: baseUrlFor('shopperGiftCertificates'),
            ...clientOptions,
        }),
        shopperGiftCertificatesOps,
        paramsFor('shopperGiftCertificates'),
        createClientOptions
    );
    const shopperLogin = createClient(
        createBaseClient<ShopperLogin.endpoints>({ baseUrl: baseUrlFor('shopperLogin'), ...clientOptions }),
        shopperLoginOps,
        paramsFor('shopperLogin'),
        shopperLoginClientOptions
    );
    if (clientContextTokenEnabled) {
        if (!clientSecret) {
            throw new Error('Client-context authorization requires a private SLAS client secret');
        }
        clientContextTokenManager = createClientContextTokenManager({
            shopperLoginClient: shopperLogin,
            baseUrl,
            organizationId,
            clientId,
            clientSecret,
            siteId,
            logger: authLogger,
        });
    }
    const shopperOrders = createClient(
        createBaseClient<ShopperOrders.endpoints>({ baseUrl: baseUrlFor('shopperOrders'), ...clientOptions }),
        shopperOrdersOps,
        paramsFor('shopperOrders'),
        createClientOptions
    );
    const shopperPayments = createClient(
        createBaseClient<ShopperPayments.endpoints>({ baseUrl: baseUrlFor('shopperPayments'), ...clientOptions }),
        shopperPaymentsOps,
        paramsFor('shopperPayments'),
        createClientOptions
    );
    const shopperProducts = createClient(
        createBaseClient<ShopperProducts.endpoints>({ baseUrl: baseUrlFor('shopperProducts'), ...clientOptions }),
        shopperProductsOps,
        paramsFor('shopperProducts'),
        createClientOptions
    );
    const shopperPromotions = createClient(
        createBaseClient<ShopperPromotions.endpoints>({ baseUrl: baseUrlFor('shopperPromotions'), ...clientOptions }),
        shopperPromotionsOps,
        paramsFor('shopperPromotions'),
        createClientOptions
    );
    const shopperSearch = createClient(
        createBaseClient<ShopperSearch.endpoints>({ baseUrl: baseUrlFor('shopperSearch'), ...clientOptions }),
        shopperSearchOps,
        paramsFor('shopperSearch'),
        createClientOptions
    );
    const shopperSeo = createClient(
        createBaseClient<ShopperSeo.endpoints>({ baseUrl: baseUrlFor('shopperSeo'), ...clientOptions }),
        shopperSeoOps,
        paramsFor('shopperSeo'),
        createClientOptions
    );
    const shopperStores = createClient(
        createBaseClient<ShopperStores.endpoints>({ baseUrl: baseUrlFor('shopperStores'), ...clientOptions }),
        shopperStoresOps,
        paramsFor('shopperStores'),
        createClientOptions
    );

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
        shopperStores,
    ];

    // In workspace environments, automatically register middleware to rewrite org IDs.
    // SLAS auth endpoints use the stripped org ID (e.g., 'zzzz_s01') while
    // product/search APIs need the full org ID (e.g., 'f_ecom_zzzz_s01').
    if (isWorkspace && organizationId !== rawOrganizationId) {
        const workspaceOrgIdMiddleware: Middleware = {
            onRequest({ request }) {
                const url = new URL(request.url);
                const isSlasAuthEndpoint = SLAS_AUTH_ENDPOINTS.some((path) => url.pathname.includes(path));

                // Only rewrite non-SLAS endpoints (product, search, etc.)
                if (!isSlasAuthEndpoint) {
                    url.pathname = url.pathname.replace(
                        `/organizations/${organizationId}/`,
                        `/organizations/${rawOrganizationId}/`
                    );
                    return new Request(url, request);
                }

                return request;
            },
        };
        allClients.forEach((client) => client.use(workspaceOrgIdMiddleware));
    }

    const standardAuth = createAuthHelpers({
        shopperLoginClient: shopperLogin,
        clientId,
        clientSecret,
        redirectUri,
        organizationId,
        siteId,
        baseUrl,
        proxyHost,
        logger: authLogger,
    });
    const auth: AuthNamespace = standardAuth;
    if (!clientSecret && authLogger) {
        shopperLogin.use(createPublicClientMisconfigurationLogger(authLogger));
    }
    const basket = createBasketHelpers({ shopperBasketsClient: shopperBasketsV2 });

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
        auth,
        basket,
        createSCAPIClient: (client, operations, params, customOptions) =>
            createClient(
                client,
                operations,
                params,
                customOptions?.serviceAccount
                    ? {}
                    : {
                          ...createClientOptions,
                          get clientContextTokenManager() {
                              return clientContextTokenManager;
                          },
                      }
            ),
        createSLASClient: (client, operations, params) =>
            createClient(client, operations, params, shopperLoginClientOptions),
        use: (middleware: Middleware) => {
            allClients.forEach((client) => client.use(middleware));
        },
    };
}

/** SLAS rejects a private client used without its secret as an invalid OAuth client. */
const INVALID_CLIENT_PATTERN = /invalid[_ ]client/i;

/**
 * With no client secret the SDK runs as a public SLAS client. If the SLAS client is actually private, SLAS
 * rejects every public flow, which looks like a generic auth failure. Log one line naming the likely cause.
 * The line never contains the secret: there is none.
 */
function createPublicClientMisconfigurationLogger(logger: Logger): Middleware {
    return {
        async onResponse({ response }) {
            if (response.status !== 400 && response.status !== 401) return undefined;
            let body: string;
            try {
                body = await response.clone().text();
            } catch {
                return undefined;
            }
            if (INVALID_CLIENT_PATTERN.test(body)) {
                logger.error(
                    '[SLAS] SLAS rejected the client as invalid and no COMMERCE_API_SLAS_SECRET is set, so the storefront is running as a public SLAS client. If the SLAS client is private, set COMMERCE_API_SLAS_SECRET.',
                    { status: response.status }
                );
            }
            return undefined;
        },
    };
}
