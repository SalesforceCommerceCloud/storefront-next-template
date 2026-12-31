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
import {
    getCookieNameWithSiteId as staticGetCookieNameWithSiteId,
    parseAllCookies as staticParseAllCookies,
} from '@/lib/cookie-utils.server';
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { commerceContextRecoveryResponse } from '@/lib/auth/commerce-context-recovery.server';
import type { SessionData as AuthData } from '@/lib/api/types';
import {
    type AuthStorageData,
    AUTH_TOKEN_INVALID_ERROR,
    type AuthRequestPolicy,
    authRequestPolicyContext,
    authStorageContext,
    MAX_GUEST_SESSION_EXPIRY,
    authTokenInvalidApiContext,
    signedUsidContext,
    supersededCredentialsContext,
} from '@/middlewares/auth.utils';
import { fingerprintCredential } from '@/lib/auth/credential-fingerprint';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { authRecoveryReturnContext } from '@/lib/auth/auth-recovery.server';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { setRecoveryManifest } from '@/test-utils/__mocks__/compiled-routes';
import { performanceTimerContext } from '@/middlewares/performance-metrics';
import { shopperSpecificErrorContext } from '@/middlewares/error-cache-control.server';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { AppConfig } from '@/types/config';
import { getSitePrefix, mockAltSiteObject, mockConfig, mockSiteObject } from '@/test-utils/config';
import { buildMockAccessToken, buildMockTokenResponse } from '@/test-utils/auth';
import { TrackingConsent } from '@/types/tracking-consent';
import { getBasePath } from '@/lib/utils';
import { advanceAuthGeneration } from '@/lib/auth/auth-generation.server';
// @sfdc-extension-line SFDC_EXT_AUTH_SESSIONS
import sessionGuardMiddleware from '@/extensions/auth-sessions/lib/session-guard.server';
// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import graphqlGuardMiddleware from '@/extensions/graphql-transport-http/lib/graphql-guard.server';
import authMiddleware, {
    refreshAccessToken,
    loginGuestUser,
    loginRegisteredUser,
    authorizePasswordless,
    getPasswordResetToken,
    requestOtp,
    verifyOtp,
    resetPasswordWithToken,
    getPasswordLessAccessToken,
    getAuth,
    updateAuth,
    destroyAuth,
    flashAuth,
    clearInvalidSessionAndRestoreGuest,
    startPasskeyAuthentication,
    finishPasskeyAuthentication,
    authorizePasskeyRegistration,
    getSlasLocale,
} from './auth.server';
import { ApiError, type ShopperLogin } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';

const mockLogger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
};

const mockCreateClientContextTokenResolver = vi.hoisted(() => vi.fn());

vi.mock('@/scapi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/scapi')>();
    return {
        ...actual,
        createClientContextTokenResolver: mockCreateClientContextTokenResolver,
    };
});

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => mockLogger),
    loggerContext: {},
}));

// Mock createApiClients to return mocked auth namespace
const mockAuth = {
    resolveClientContextToken: vi.fn(),
    migrateLegacyGuest: vi.fn(),
    usid: { verify: vi.fn() },
    refreshToken: vi.fn(),
    loginAsGuest: vi.fn(),
    logout: vi.fn(),
    loginWithCredentials: vi.fn(),
    passwordless: {
        authorize: vi.fn(),
        exchangeToken: vi.fn(),
    },
    password: {
        requestReset: vi.fn(),
        reset: vi.fn(),
    },
    otp: {
        request: vi.fn(),
        verify: vi.fn(),
    },
    webAuthn: {
        authorizeRegistration: vi.fn(),
        startRegistration: vi.fn(),
        finishRegistration: vi.fn(),
        startAuthentication: vi.fn(),
        finishAuthentication: vi.fn(),
    },
};
const mockGetBasket = vi.fn();

vi.mock('@/lib/api-clients.server', () => ({
    // Loading the actual client module here also loads the commerce guards and
    // re-enters auth before this mock is installed. Keep this auth-unit fixture
    // isolated from real clients and their network transport.
    BEARER_CONTEXT_HEADERS: ['sfdc_usid', 'sfdc_dw_dnt', 'sfdc_shopper_context'] as const,
    createApiClients: vi.fn(() => ({
        auth: mockAuth,
        shopperBasketsV2: { getBasket: mockGetBasket },
        use: vi.fn(),
    })),
    getSlasClientSecret: vi.fn(() => 'test-secret'),
}));

// Mock cookie-utils
vi.mock('@/lib/cookie-utils.server', () => ({
    createCookie: vi.fn(),
    getCookieConfig: vi.fn((overrides = {}) => ({
        httpOnly: false,
        secure: true,
        sameSite: 'lax' as const,
        path: '/',
        ...overrides,
    })),
    getCookieNameWithSiteId: vi.fn((name: string) => name),
    parseAllCookies: vi.fn(),
}));

// Mock performance metrics
const mockPerformanceTimer = {
    mark: vi.fn(),
};

vi.mock('@/middlewares/performance-metrics', () => ({
    performanceTimerContext: Symbol('performanceTimerContext'),
    PERFORMANCE_MARKS: {
        authRefreshAccessToken: 'authRefreshAccessToken',
        authLoginGuestUser: 'authLoginGuestUser',
        authLoginRegisteredUser: 'authLoginRegisteredUser',
        authAuthorizePasswordless: 'authAuthorizePasswordless',
        authGetPasswordResetToken: 'authGetPasswordResetToken',
        authRequestOtp: 'authRequestOtp',
        authVerifyOtp: 'authVerifyOtp',
        authResetPasswordWithToken: 'authResetPasswordWithToken',
        authGetPasswordLessAccessToken: 'authGetPasswordLessAccessToken',
        authRefreshToken: 'authRefreshToken',
        authGuestLogin: 'authGuestLogin',
    },
}));

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({
        t: (key: string) => key,
    })),
    // Keep translation and commerce locales different so auth requests cannot
    // accidentally regress to using the i18next language.
    getLocale: vi.fn(() => mockSiteObject.defaultLocale),
    mockI18nContext: vi.fn(),
}));

const { getBasePath: realGetBasePath } = await vi.importActual<typeof import('@/lib/utils')>('@/lib/utils');

// Mock utils
vi.mock('@/lib/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/utils')>()),
    extractResponseError: vi.fn().mockResolvedValue({
        responseMessage: 'Default error message',
        status_code: '500',
    }),
    // Reads MRT_ENV_BASE_PATH like production; individual tests override with mockReturnValue.
    getBasePath: vi.fn((await importOriginal<typeof import('@/lib/utils')>()).getBasePath),
    isAbsoluteURL: vi.fn((url: string) => url.startsWith('http')),
    stringToBase64: vi.fn((str: string) => Buffer.from(str).toString('base64')),
}));

vi.mock('@/lib/auth/auth-generation.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/auth/auth-generation.server')>();
    return { ...actual, advanceAuthGeneration: vi.fn(actual.advanceAuthGeneration) };
});

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://example.com'),
}));

// Use the shared `buildMockTokenResponse` helper so fixtures stay in sync with the
// middleware's JWT-validation expectations. Wrapped here as a zero-arg function for
// test ergonomics (matches the previous local helper signature).
function getMockTokenResponse(): ShopperLogin.schemas['TokenResponse'] {
    return buildMockTokenResponse();
}

/**
 * Creates a mock AuthResponse (token data with dwsid included).
 * This matches the SDK's new simplified API that extracts dwsid internally.
 */
function getMockAuthResponse(tokenResponse?: ShopperLogin.schemas['TokenResponse'], dwsid?: string) {
    return {
        ...(tokenResponse ?? getMockTokenResponse()),
        dwsid,
    };
}

function createAuthTokenInvalidError() {
    const error = new Error('Access token is invalid or revoked');
    error.name = 'AuthTokenInvalidError';
    return error;
}

function mockContext(
    data: AuthStorageData = {},
    siteCtx?: SiteContext
): {
    provider: RouterContextProvider;
    storage: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>;
    appConfig: AppConfig;
} {
    const provider = new RouterContextProvider();
    const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>(
        Object.entries(data) as [keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]][]
    );

    // Create mock app config
    // Use structuredClone to create a deep copy of the mockConfig object to prevent test pollution
    const appConfig: AppConfig = structuredClone(mockConfig);

    // Mock provider.get to return storage, performance timer, site context, or appConfig based on context key
    vi.spyOn(provider, 'get').mockImplementation((key) => {
        if (key === performanceTimerContext) {
            return mockPerformanceTimer;
        }
        if (key === appConfigContext) {
            return appConfig;
        }
        if (key === siteContext) {
            return (siteCtx ?? {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            }) as SiteContext;
        }
        return storage;
    });

    return {
        provider,
        storage,
        appConfig,
    };
}

function getMockAuthData(): AuthData {
    return {
        accessToken: 'access_token',
        accessTokenExpiry: Date.now() + 1_000,
        refreshToken: 'refresh_token',
        refreshTokenExpiry: Date.now() + 10_000,
        userType: 'guest',
        usid: 'usid',
        customerId: 'customer_id',
        codeVerifier: 'codeVerifier',
        dwsid: 'dwsid',
        idpAccessToken: 'idp_access_token',
        idToken: 'id_token',
        idpRefreshToken: 'idp_refresh_token',
        trackingConsent: TrackingConsent.Declined,
    };
}

function getMockRegisteredAuthData(): AuthData {
    return {
        accessToken: 'access_token',
        accessTokenExpiry: Date.now() + 1_000,
        refreshToken: 'refresh_token',
        refreshTokenExpiry: Date.now() + 10_000,
        userType: 'registered',
        usid: 'usid',
        customerId: 'customer_id',
        codeVerifier: 'codeVerifier',
        dwsid: 'dwsid',
        idpAccessToken: 'idp_access_token',
        idToken: 'id_token',
        idpRefreshToken: 'idp_refresh_token',
        trackingConsent: TrackingConsent.Declined,
    };
}

describe('getSlasLocale', () => {
    test('falls back from a regionless commerce locale to the selected site default', () => {
        const { provider } = mockContext({}, {
            site: { ...mockAltSiteObject, defaultLocale: 'en-US' },
            locale: { id: 'default', preferredCurrency: 'USD' },
            currency: 'USD',
        } as SiteContext);

        expect(getSlasLocale(provider)).toBe('en-US');
    });
});

describe('auth middleware (server)', () => {
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    describe('explicit document recovery context', () => {
        beforeEach(() => {
            vi.stubGlobal('window', undefined);
            setRecoveryManifest();
        });
        afterEach(() => {
            vi.unstubAllGlobals();
            setRecoveryManifest();
        });
        async function recover(
            destination: string | null,
            basepath = '',
            preferenceReferer?: string,
            endpoint?: string,
            prefix?: string,
            registeredRefreshFails = false
        ) {
            const cookieUtils = await import('@/lib/cookie-utils.server');
            const mockParseAllCookies = vi.mocked(cookieUtils.parseAllCookies);
            const mockCreateCookie = vi.mocked(cookieUtils.createCookie);
            mockParseAllCookies.mockReturnValue(
                registeredRefreshFails
                    ? {
                          'cc-at': buildMockAccessToken({ rcid: 'reg-cust-1' }),
                          'cc-nx': 'expired-registered-refresh-token',
                      }
                    : { 'cc-at': buildMockAccessToken(), 'cc-nx-g': 'guest-refresh-token' }
            );
            if (registeredRefreshFails) mockAuth.refreshToken.mockRejectedValue(new Error('refresh token expired'));
            else mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse());
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse());
            mockCreateCookie.mockImplementation(
                () => ({ serialize: vi.fn().mockResolvedValue('mock=value') }) as never
            );
            const context = new RouterContextProvider();
            if (prefix) setRecoveryManifest({ prefix, excludeRoutes: [] });
            context.set(appConfigContext, {
                ...mockConfig,
                ...(prefix ? { url: { ...mockConfig.url, prefix, excludeRoutes: [] } } : {}),
                commerce: {
                    ...mockConfig.commerce,
                    sites: [...mockConfig.commerce.sites, { ...mockAltSiteObject, id: 'MarketStreet' }],
                },
            });
            context.set(performanceTimerContext, mockPerformanceTimer as never);
            const request = new Request(
                `https://example.com${basepath}${endpoint ?? (destination === null ? '/action/set-selected-store' : '/resource/auth-recovery')}`,
                {
                    method: destination === null ? 'POST' : 'GET',
                    headers: preferenceReferer ? { Referer: preferenceReferer } : {},
                }
            );
            return authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                async () => {
                    context.set(authRecoveryReturnContext, destination);
                    context.get(authStorageContext).set('error', AUTH_TOKEN_INVALID_ERROR);
                    return Promise.resolve(new Response('OK'));
                }
            );
        }
        it('redirects a registered shopper whose refresh token expired to login instead of failing recovery', async () => {
            const response = (await recover('/cart', '', undefined, undefined, undefined, true)) as Response;
            expect(mockAuth.refreshToken).toHaveBeenCalled();
            // A resource request is not a document: 303 to login, returning to the explicit destination.
            expect(response.status).toBe(303);
            const location = response.headers.get('Location') ?? '';
            expect(location).toContain('/login?');
            expect(location).toContain('error=session_expired');
            expect(new URL(location, 'https://example.com').searchParams.get('returnUrl')).toBe('/cart');
        });
        it.each([
            ['https://example.com/cart?q=shirt', '/cart?q=shirt'],
            [undefined, '/'],
        ])('returns a failed preferred-store write to the document after login (Referer %s)', async (referer, expected) => {
            const response = (await recover(null, '', referer, undefined, undefined, true)) as Response;
            expect(response.status).toBe(303);
            const location = response.headers.get('Location') ?? '';
            expect(location).toContain('error=session_expired');
            expect(new URL(location, 'https://example.com').searchParams.get('returnUrl')).toBe(expected);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
        });
        it('omits the MRT base path and keeps the query when a failed preferred-store write returns to login', async () => {
            vi.mocked(getBasePath).mockReturnValue('/site-a');
            try {
                const response = (await recover(
                    null,
                    '/site-a',
                    'https://example.com/site-a/MarketStreet/en-US/cart?q=shirt',
                    undefined,
                    undefined,
                    true
                )) as Response;
                expect(response.status).toBe(303);
                const location = response.headers.get('Location') ?? '';
                expect(new URL(location, 'https://example.com').searchParams.get('returnUrl')).toBe(
                    '/MarketStreet/en-US/cart?q=shirt'
                );
            } finally {
                vi.mocked(getBasePath).mockImplementation(realGetBasePath);
            }
        });
        it.each([
            [undefined, '/site-a/'],
            ['https://public.example/cart', '/site-a/'],
            ['https://example.com/action/set-selected-store', '/site-a/'],
            ['https://example.com/site-a/MarketStreet/en-US/cart?q=shirt', '/site-a/MarketStreet/en-US/cart?q=shirt'],
        ])('never replays a preferred-store POST with Referer %s', async (referer, expected) => {
            vi.stubEnv('MRT_ENV_BASE_PATH', '/site-a');
            try {
                const response = (await recover(null, '/site-a', referer)) as Response;
                expect(response.status).toBe(303);
                expect(response.headers.get('Location')).toBe(expected);
                expect(response.headers.get('Cache-Control')).toBe('no-store');
                expect(mockAuth.refreshToken).toHaveBeenCalledOnce();
                expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
            } finally {
                vi.unstubAllEnvs();
            }
        });
        it.each([
            ['/shop/:merchant?/:siteId?', '/shop/action/set-selected-store'],
            ['/shop/:merchant?/:siteId?', '/shop/acme/global/action/set-selected-store'],
            ['/shop/:merchant.json?/:siteId?', '/shop/action/set-selected-store'],
            ['/shop/:merchant.json?/:siteId?', '/shop/acme.json/global/action/set-selected-store'],
            ['/shop/:merchant?.json/:siteId?', '/shop/.json/action/set-selected-store'],
            ['/shop/:merchant?.json/:siteId?', '/shop/0.json/global/action/set-selected-store'],
        ])('never replays compiled optional-prefix preference POST %s %s', async (prefix, endpoint) => {
            const response = (await recover(null, '', undefined, endpoint, prefix)) as Response;
            expect(response.status).toBe(303);
            expect(response.headers.get('Location')).toBe('/');
            expect(mockAuth.refreshToken).toHaveBeenCalledOnce();
        });
        it('falls back to the root when neither the Referer nor the root resolves to a document', async () => {
            const recoveryRouting = await import('@/lib/auth/recovery-routes.server');
            const spy = vi
                .spyOn(recoveryRouting, 'matchRecoveryRoute')
                .mockImplementation((pathname) =>
                    pathname === '/cart' || pathname === '/'
                        ? null
                        : ({ metadata: { id: 'x', path: 'action/set-selected-store' }, params: {} } as never)
                );
            try {
                const response = (await recover(null, '', 'https://example.com/cart')) as Response;
                expect(response.status).toBe(303);
                expect(response.headers.get('Location')).toBe('/');
            } finally {
                spy.mockRestore();
            }
        });
        it('propagates programming errors when validating a preference Referer', async () => {
            const recoveryRouting = await import('@/lib/auth/recovery-routes.server');
            const match = recoveryRouting.matchRecoveryRoute;
            const failure = new Error('compiled matcher failed');
            const spy = vi.spyOn(recoveryRouting, 'matchRecoveryRoute').mockImplementation((pathname) => {
                if (pathname === '/cart') throw failure;
                return match(pathname);
            });
            try {
                await expect(recover(null, '', 'https://example.com/cart')).rejects.toBe(failure);
            } finally {
                spy.mockRestore();
            }
        });
        it.each([
            'https://elsewhere.example/',
            '//example.com/cart',
            '///example.com/cart',
            '/AcTiOn/login',
            '/MarketStreet/en-US/%61ction/login',
            '/%72esource/basket',
            '/category/%ZZ',
            '/cart.data',
            '/cart%2edata',
        ])('rejects unsafe explicit context %s', async (destination) => {
            await expect(recover(destination)).rejects.toMatchObject({ status: 400 });
            expect(mockAuth.refreshToken).not.toHaveBeenCalled();
        });
        it('canonicalizes a same-origin explicit context to a GET document redirect', async () => {
            const response = await recover('https://example.com/MarketStreet/en-US/cart?q=red%20shirt');
            expect(response).toBeInstanceOf(Response);
            expect((response as Response).status).toBe(303);
            expect((response as Response).headers.get('Location')).toBe('/MarketStreet/en-US/cart?q=red%20shirt');
            expect((response as Response).headers.get('Cache-Control')).toBe('no-store');
        });
        it.each([
            '/MarketStreet/en-US/cart',
            '/site-a/MarketStreet/en-US/cart',
        ])('restores physical basename once: %s', async (destination) => {
            vi.stubEnv('MRT_ENV_BASE_PATH', '/site-a');
            try {
                const response = (await recover(destination, '/site-a')) as Response;
                expect(response.headers.get('Location')).toBe('/site-a/MarketStreet/en-US/cart');
                expect(response.headers.get('Cache-Control')).toBe('no-store');
                expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
            } finally {
                vi.unstubAllEnvs();
            }
        });
        it.each([
            '/resource/auth-recovery',
            '/%72esource/auth-recovery',
            '/resource/auth-recovery/',
            '/resource/auth-recovery//',
            '/resource/auth-recovery///',
            '/site-a/resource/auth-recovery/',
            '/site-a/resource/auth-recovery//',
            '/site-a/resource/auth-recovery///',
        ])('rejects invalid request input before initial expired-token refresh or downstream work: %s', async (endpoint) => {
            vi.stubEnv('MRT_ENV_BASE_PATH', endpoint.startsWith('/site-a') ? '/site-a' : '');
            const cookieUtils = await import('@/lib/cookie-utils.server');
            vi.mocked(cookieUtils.parseAllCookies).mockReturnValue({ 'cc-nx-g': 'single-use-refresh-token' });
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse());
            const context = new RouterContextProvider();
            context.set(appConfigContext, mockConfig);
            const request = new Request(`https://example.com${endpoint}?returnTo=%2Faction%2Flogin`);
            const next = vi.fn();
            await expect(
                authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next)
            ).rejects.toMatchObject({ status: 400 });
            expect(mockAuth.refreshToken).not.toHaveBeenCalled();
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            expect(next).not.toHaveBeenCalled();
            vi.unstubAllEnvs();
        });
        it.each([
            ['/:siteId/:localeId', '/unknown/xx/resource/auth-recovery///'],
            ['/:siteId/:localeId?', '/unknown/resource/auth-recovery//'],
            ['/shop/:localeId/:siteId', '/shop/xx/unknown/resource/auth-recovery///'],
            ['/:siteId/:localeId', '/%ZZ/en-US/resource/auth-recovery'],
            ['/:siteId/:localeId?', '/%ZZ/resource/auth-recovery//'],
            ['/shop/:localeId/:siteId', '/shop/en-US/%ZZ/resource/auth-recovery///'],
            ['/shop/:merchant?/:siteId?', '/shop/resource/auth-recovery'],
            ['/shop/:merchant?/:siteId?', '/shop/acme/global/resource/auth-recovery'],
            ['/shop/:merchant.json?/:siteId?', '/shop/resource/auth-recovery'],
            ['/shop/:merchant.json?/:siteId?', '/shop/acme.json/global/resource/auth-recovery'],
            ['/shop/:merchant?.json/:siteId?', '/shop/.json/resource/auth-recovery'],
            ['/shop/:merchant?.json/:siteId?', '/shop/0.json/global/resource/auth-recovery'],
        ])('rejects an invalid destination before refresh on configured recovery route %s %s', async (prefix, path) => {
            vi.stubEnv('MRT_ENV_BASE_PATH', '/site-a');
            try {
                const cookieUtils = await import('@/lib/cookie-utils.server');
                vi.mocked(cookieUtils.parseAllCookies).mockReturnValue({ 'cc-nx-g': 'single-use-refresh-token' });
                const context = new RouterContextProvider();
                setRecoveryManifest({ prefix, excludeRoutes: [] });
                const { matchRecoveryRoute } = await import('@/lib/auth/recovery-routes.server');
                expect(matchRecoveryRoute(`/site-a${path}`)?.metadata.path).toBe('resource/auth-recovery');
                context.set(appConfigContext, { ...mockConfig, url: { ...mockConfig.url, prefix, excludeRoutes: [] } });
                const request = new Request(
                    `https://example.com/site-a${path}?returnTo=https%3A%2F%2Felsewhere.example%2F`
                );
                const next = vi.fn();
                await expect(
                    authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next)
                ).rejects.toMatchObject({ status: 400 });
                expect(mockAuth.refreshToken).not.toHaveBeenCalled();
                expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                expect(next).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
            }
        });
    });
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getBasePath).mockImplementation(realGetBasePath);

        // Set required environment variables
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'test-secret');

        // Reset mock implementations
        mockAuth.refreshToken.mockReset();
        mockAuth.resolveClientContextToken.mockReset();
        mockAuth.migrateLegacyGuest.mockReset();
        mockAuth.usid.verify.mockReset();
        mockGetBasket.mockReset();
        mockCreateClientContextTokenResolver.mockReset();
        mockCreateClientContextTokenResolver.mockReturnValue({ resolve: mockAuth.resolveClientContextToken });
        mockAuth.loginAsGuest.mockReset();
        mockAuth.loginWithCredentials.mockReset();
        mockAuth.passwordless.authorize.mockReset();
        mockAuth.passwordless.exchangeToken.mockReset();
        mockAuth.password.requestReset.mockReset();
        mockAuth.password.reset.mockReset();
        mockAuth.otp.request.mockReset();
        mockAuth.otp.verify.mockReset();
        mockAuth.webAuthn.authorizeRegistration.mockReset();
        mockAuth.webAuthn.startRegistration.mockReset();
        mockAuth.webAuthn.finishRegistration.mockReset();
        mockAuth.webAuthn.startAuthentication.mockReset();
        mockAuth.webAuthn.finishAuthentication.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
    });
    describe('getAuth()', () => {
        test('should retrieve auth data from context', () => {
            const data = getMockAuthData();
            const { provider } = mockContext(data);

            const result = getAuth(provider);

            expect(result).toEqual(data);
        });

        test('should return empty object for empty storage', () => {
            const { provider } = mockContext();

            const result = getAuth(provider);

            expect(result).toEqual({});
        });
    });

    describe('updateAuth()', () => {
        test('a login token response advances the auth generation', () => {
            const { provider } = mockContext(getMockAuthData());
            vi.mocked(advanceAuthGeneration).mockClear();

            updateAuth(provider, getMockTokenResponse());

            expect(advanceAuthGeneration).toHaveBeenCalledWith(provider, 'shopper');
        });

        test('a refresh token response keeps the captured auth generation', () => {
            const { provider, storage } = mockContext(getMockAuthData());
            vi.mocked(advanceAuthGeneration).mockClear();
            const tokenResponse = getMockTokenResponse();

            updateAuth(provider, tokenResponse, { isRefresh: true });

            expect(advanceAuthGeneration).not.toHaveBeenCalled();
            expect(storage.get('accessToken')).toBe(tokenResponse.access_token);
        });

        test('should update storage and mark as updated', () => {
            const data = getMockAuthData();
            const { provider, storage } = mockContext(data);

            const tokenResponse = getMockTokenResponse();
            updateAuth(provider, tokenResponse);

            expect(storage.get('accessToken')).toBe(tokenResponse.access_token);
            expect(storage.get('isUpdated')).toBe(true);
        });

        test('post-login session state matches registered token claims (in-request, no second call)', () => {
            // Acceptance criterion (bug-fix proof): after updateAuth() with a registered token
            // response, getAuth(context).customerId must equal the JWT's rcid (NOT the previous
            // guest gcid) and userType must be 'registered' — within the same request, before
            // any post-login basket/wishlist/customer SCAPI call. Prior to this refactor a
            // follow-up `updateAuth(s => ({ ...s, userType: 'registered' }))` call was needed
            // to flip userType, and crucially that follow-up did NOT re-derive customerId, so
            // session.customerId stayed stuck on the guest gcid for the rest of the request.
            const guestData = getMockAuthData();
            guestData.customerId = 'guest-cust-1';
            guestData.userType = 'guest';
            const { provider, storage } = mockContext(guestData);

            const registeredTokenResponse = buildMockTokenResponse({
                accessToken: { customerId: 'guest-cust-1', rcid: 'reg-cust-1', usid: 'usid-2' },
                customer_id: 'reg-cust-1',
                usid: 'usid-2',
            });

            updateAuth(provider, registeredTokenResponse);

            expect(storage.get('userType')).toBe('registered');
            expect(storage.get('customerId')).toBe('reg-cust-1');
            expect(storage.get('usid')).toBe('usid-2');
        });
    });

    describe('destroyAuth()', () => {
        test('should mark storage as destroyed', () => {
            const data = getMockAuthData();
            const { provider, storage } = mockContext(data);

            destroyAuth(provider);

            expect(storage.get('isDestroyed')).toBe(true);
        });
    });

    describe('flashAuth()', () => {
        test('should set error message in storage', () => {
            const data = getMockAuthData();
            const { provider, storage } = mockContext(data);

            flashAuth(provider, 'Authentication failed');

            expect(storage.get('error')).toBe('Authentication failed');
        });

        test('should use empty string when no message provided', () => {
            const data = getMockAuthData();
            const { provider, storage } = mockContext(data);

            flashAuth(provider);

            expect(storage.get('error')).toBe('');
        });
    });
    describe('refreshAccessToken', () => {
        it('should refresh access token successfully', async () => {
            const { provider } = mockContext();
            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse, 'test-dwsid'));

            const result = await refreshAccessToken(provider, refreshToken);

            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: 'test-dwsid' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: refreshAccessToken starting', {
                hasTrackingConsent: false,
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: refreshAccessToken succeeded');
        });

        it('should include client secret when SLAS is private', async () => {
            const { provider } = mockContext({});
            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await refreshAccessToken(provider, refreshToken);

            // Note: clientSecret is now handled internally by createApiClients
            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should handle refresh token failure', async () => {
            const { provider } = mockContext();
            const refreshToken = 'invalid-refresh-token';
            const mockError = new Error('Invalid refresh token');

            mockAuth.refreshToken.mockRejectedValue(mockError);

            await expect(refreshAccessToken(provider, refreshToken)).rejects.toThrow('Invalid refresh token');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: refreshAccessToken failed', {
                category: 'token-refresh',
                status: undefined,
                name: 'Error',
            });
        });

        it('should include DNT value when provided in options', async () => {
            const { provider } = mockContext();
            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await refreshAccessToken(provider, refreshToken, {
                trackingConsent: TrackingConsent.Declined,
            });

            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
                dnt: true, // TrackingConsent.Declined converts to true
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should include DNT value from auth context when feature is enabled and not provided in options', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Declined; // DNT enabled (TrackingConsent enum)
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await refreshAccessToken(provider, refreshToken);

            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
                dnt: true, // TrackingConsent.Declined converts to true
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should prioritize DNT from options over auth context', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Declined; // DNT enabled in context
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Pass Accepted in options, should override context value
            const result = await refreshAccessToken(provider, refreshToken, {
                trackingConsent: TrackingConsent.Accepted,
            });

            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
                dnt: false, // TrackingConsent.Accepted converts to false
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should not include DNT when feature is disabled', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Declined;
            const { provider, appConfig } = mockContext(authData);
            // Ensure tracking consent is disabled
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: undefined,
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const refreshToken = 'refresh-token-456';

            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await refreshAccessToken(provider, refreshToken);

            expect(mockAuth.refreshToken).toHaveBeenCalledWith({
                refreshToken,
                // No dnt parameter when feature is disabled
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });
    });

    describe('loginGuestUser', () => {
        it('should login guest user without usid', async () => {
            const { provider } = mockContext();
            const mockTokenResponse = getMockTokenResponse();

            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse, 'guest-dwsid'));

            const result = await loginGuestUser(provider);

            expect(mockAuth.loginAsGuest).toHaveBeenCalledWith({
                usid: undefined,
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: 'guest-dwsid' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: loginGuestUser starting', {
                hasUsid: false,
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: loginGuestUser succeeded');
        });

        it('should login guest user with usid', async () => {
            const { provider } = mockContext();
            const mockTokenResponse = getMockTokenResponse();
            const usid = 'existing-usid';

            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginGuestUser(provider, { usid });

            expect(mockAuth.loginAsGuest).toHaveBeenCalledWith({
                usid,
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should record guest login timing when delegating to the SDK', async () => {
            const { provider } = mockContext({});
            const mockTokenResponse = getMockTokenResponse();

            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginGuestUser(provider);

            // Note: private vs public client is now handled internally by createApiClients
            expect(mockAuth.loginAsGuest).toHaveBeenCalledWith({
                usid: undefined,
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authLoginGuestUser', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authLoginGuestUser', 'end');
        });

        it('should handle guest login failure', async () => {
            const { provider } = mockContext();
            const mockError = new Error('Guest login failed');

            mockAuth.loginAsGuest.mockRejectedValue(mockError);

            await expect(loginGuestUser(provider)).rejects.toThrow('Guest login failed');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: loginGuestUser failed', {
                error: mockError,
            });
        });
    });

    describe('loginRegisteredUser', () => {
        it('binds the SCAPI clients to the given signal and surfaces its abort reason', async () => {
            const { provider } = mockContext(getMockRegisteredAuthData());
            const controller = new AbortController();
            const reason = new Error('cancelled');
            controller.abort(reason);
            mockAuth.loginWithCredentials.mockRejectedValue(reason);

            await expect(
                loginRegisteredUser(provider, 'test@example.com', 'password', { signal: controller.signal })
            ).rejects.toBe(reason);

            expect(createApiClients).toHaveBeenCalledWith(provider, { signal: controller.signal });
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: loginRegisteredUser failed', { error: reason });
        });

        it('should login registered user successfully', async () => {
            const authData = getMockRegisteredAuthData();
            // Remove trackingConsent so dnt is not included by default
            delete authData.trackingConsent;
            const { provider } = mockContext(authData);
            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse, 'registered-dwsid'));

            const result = await loginRegisteredUser(provider, email, password);

            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: 'registered-dwsid' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: loginRegisteredUser starting', {
                hasUsid: true,
                hasTrackingConsent: false,
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: loginRegisteredUser succeeded');
        });

        it('should login registered user with custom parameters', async () => {
            const authData = getMockRegisteredAuthData();
            // Remove trackingConsent so dnt is not included by default
            delete authData.trackingConsent;
            const { provider } = mockContext(authData);
            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';
            const customParameters = { c_customField: 'value' };

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginRegisteredUser(provider, email, password, { customParameters });

            // Note: customParameters are no longer passed to the new auth namespace
            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should include client secret when SLAS is private', async () => {
            const authData = getMockRegisteredAuthData();
            // Remove trackingConsent so dnt is not included by default
            delete authData.trackingConsent;
            const { provider } = mockContext(authData);
            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginRegisteredUser(provider, email, password);

            // Note: clientSecret is now handled internally by createApiClients
            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should handle login failure with invalid credentials', async () => {
            const { provider } = mockContext();
            const email = 'test@example.com';
            const password = 'wrong-password';
            const mockError = new Error('Invalid credentials');

            mockAuth.loginWithCredentials.mockRejectedValue(mockError);

            await expect(loginRegisteredUser(provider, email, password)).rejects.toThrow('Invalid credentials');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: loginRegisteredUser failed', {
                error: mockError,
            });
        });

        it('should include DNT value when feature is enabled and DNT exists in auth context', async () => {
            const authData = getMockRegisteredAuthData();
            authData.trackingConsent = TrackingConsent.Declined; // DNT enabled (TrackingConsent enum)
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginRegisteredUser(provider, email, password);

            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
                dnt: true, // TrackingConsent.Declined converts to true
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should not include DNT when feature is disabled', async () => {
            const authData = getMockRegisteredAuthData();
            authData.trackingConsent = TrackingConsent.Declined;
            const { provider, appConfig } = mockContext(authData);
            // Ensure tracking consent is disabled
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: undefined,
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginRegisteredUser(provider, email, password);

            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
                // No dnt parameter when feature is disabled
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should use DNT value false when provided', async () => {
            const authData = getMockRegisteredAuthData();
            authData.trackingConsent = TrackingConsent.Accepted; // DNT set to false (tracking accepted)
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const email = 'test@example.com';
            const password = 'password123';

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await loginRegisteredUser(provider, email, password);

            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith({
                username: email,
                password,
                usid: 'usid',
                dnt: false, // TrackingConsent.Accepted converts to false
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it.each([
            {
                label: 'skipUsid=true omits usid so SLAS issues a fresh session',
                skipUsid: true,
                expectedUsid: undefined,
            },
            {
                label: 'skipUsid=false passes existing usid to preserve session',
                skipUsid: false,
                expectedUsid: 'usid',
            },
        ])('$label', async ({ skipUsid, expectedUsid }) => {
            const authData = getMockRegisteredAuthData();
            delete authData.trackingConsent;
            const { provider } = mockContext(authData);
            const mockTokenResponse = getMockTokenResponse();

            mockAuth.loginWithCredentials.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            await loginRegisteredUser(provider, 'test@example.com', 'password123', { skipUsid });

            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith(expect.objectContaining({ usid: expectedUsid }));
        });
    });

    describe('authorizePasswordless', () => {
        it('uses the resolved commerce locale when authorizing passwordless login', async () => {
            const { provider } = mockContext(getMockAuthData());
            const userid = 'test@example.com';

            const mockResponse = {
                data: 'success',
                response: new Response(null, { status: 200 }),
            };

            mockAuth.passwordless.authorize.mockResolvedValue(mockResponse);

            const result = await authorizePasswordless(provider, {
                userid,
            });

            expect(result).toBe(mockResponse);
            expect(result.response.status).toBe(200);
            expect(mockAuth.passwordless.authorize).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: userid,
                    usid: 'usid',
                    callbackUri: expect.any(String),
                    locale: mockAltSiteObject.defaultLocale,
                })
            );
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: authorizePasswordless starting', {
                mode: 'email',
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: authorizePasswordless succeeded');
        });

        it('should authorize passwordless with redirect path', async () => {
            const { provider } = mockContext();
            const userid = 'test@example.com';
            const redirectPath = '/dashboard';

            const mockResponse = {
                data: 'success',
                response: new Response(null, { status: 200 }),
            };

            mockAuth.passwordless.authorize.mockResolvedValue(mockResponse);

            const result = await authorizePasswordless(provider, {
                userid,
                redirectPath,
            });

            expect(result).toBe(mockResponse);
            expect(result.response.status).toBe(200);
            expect(mockAuth.passwordless.authorize).toHaveBeenCalledWith(
                expect.objectContaining({
                    callbackUri: expect.stringContaining('redirectUrl=%2Fdashboard'),
                })
            );
        });

        it('should throw error on passwordless authorization failure', async () => {
            const { provider } = mockContext();
            const userid = 'test@example.com';
            const mockError = new Error('Authorization failed');

            mockAuth.passwordless.authorize.mockRejectedValue(mockError);

            await expect(authorizePasswordless(provider, { userid })).rejects.toThrow('Authorization failed');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: authorizePasswordless failed', {
                error: mockError,
            });
        });

        it('should return response with non-200 status', async () => {
            const { provider } = mockContext();
            const userid = 'test@example.com';

            const mockResponse = {
                data: 'error',
                response: new Response(JSON.stringify({ message: 'Bad request' }), { status: 400 }),
            };

            mockAuth.passwordless.authorize.mockResolvedValue(mockResponse);

            const result = await authorizePasswordless(provider, { userid });

            expect(result.response.status).toBe(400);
        });

        it('should pass registration fields when registerCustomer is true', async () => {
            const { provider } = mockContext(getMockAuthData());
            const mockResponse = {
                data: 'success',
                response: new Response(null, { status: 200 }),
            };

            mockAuth.passwordless.authorize.mockResolvedValue(mockResponse);

            await authorizePasswordless(provider, {
                userid: 'test@example.com',
                registerCustomer: true,
                firstName: 'John',
                lastName: 'Doe',
            });

            expect(mockAuth.passwordless.authorize).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'test@example.com',
                    registerCustomer: true,
                    firstName: 'John',
                    lastName: 'Doe',
                    email: 'test@example.com',
                })
            );
        });

        it('should not include registration fields when registerCustomer is not set', async () => {
            const { provider } = mockContext(getMockAuthData());
            const mockResponse = {
                data: 'success',
                response: new Response(null, { status: 200 }),
            };

            mockAuth.passwordless.authorize.mockResolvedValue(mockResponse);

            await authorizePasswordless(provider, {
                userid: 'test@example.com',
                firstName: 'John',
                lastName: 'Doe',
            });

            expect(mockAuth.passwordless.authorize).toHaveBeenCalledWith(
                expect.not.objectContaining({
                    registerCustomer: expect.anything(),
                    firstName: expect.anything(),
                    lastName: expect.anything(),
                    email: expect.anything(),
                })
            );
        });
    });

    describe('startPasskeyAuthentication', () => {
        it('should start passkey authentication without a userId', async () => {
            const { provider } = mockContext();
            const mockPublicKey = { challenge: 'challenge-1' };

            mockAuth.webAuthn.startAuthentication.mockResolvedValue({
                data: { publicKey: mockPublicKey },
                response: {},
            });

            const result = await startPasskeyAuthentication(provider);

            expect(result).toEqual({ publicKey: mockPublicKey });
            expect(mockAuth.webAuthn.startAuthentication).toHaveBeenCalledWith({ userId: undefined });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: startPasskeyAuthentication starting');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: startPasskeyAuthentication succeeded');
        });

        it('should pass userId through when provided', async () => {
            const { provider } = mockContext();
            const mockPublicKey = { challenge: 'challenge-2' };

            mockAuth.webAuthn.startAuthentication.mockResolvedValue({
                data: { publicKey: mockPublicKey },
                response: {},
            });

            await startPasskeyAuthentication(provider, { userId: 'shopper@example.com' });

            expect(mockAuth.webAuthn.startAuthentication).toHaveBeenCalledWith({ userId: 'shopper@example.com' });
        });

        it('should throw and log on failure', async () => {
            const { provider } = mockContext();
            const mockError = new Error('SLAS unavailable');

            mockAuth.webAuthn.startAuthentication.mockRejectedValue(mockError);

            await expect(startPasskeyAuthentication(provider)).rejects.toThrow('SLAS unavailable');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: startPasskeyAuthentication failed', {
                error: mockError,
            });
        });
    });

    describe('finishPasskeyAuthentication', () => {
        it('should finish passkey authentication and pass the current usid', async () => {
            const { provider } = mockContext(getMockAuthData());
            const mockCredential = { id: 'cred-1', type: 'public-key' };
            const mockTokenResponse = getMockAuthResponse();

            mockAuth.webAuthn.finishAuthentication.mockResolvedValue(mockTokenResponse);

            const result = await finishPasskeyAuthentication(provider, { credential: mockCredential });

            expect(result).toBe(mockTokenResponse);
            expect(mockAuth.webAuthn.finishAuthentication).toHaveBeenCalledWith({
                credential: mockCredential,
                usid: 'usid',
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: finishPasskeyAuthentication starting');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: finishPasskeyAuthentication succeeded');
        });

        it('should omit usid when there is no existing session', async () => {
            const { provider } = mockContext();
            const mockCredential = { id: 'cred-2', type: 'public-key' };
            const mockTokenResponse = getMockAuthResponse();

            mockAuth.webAuthn.finishAuthentication.mockResolvedValue(mockTokenResponse);

            await finishPasskeyAuthentication(provider, { credential: mockCredential });

            expect(mockAuth.webAuthn.finishAuthentication).toHaveBeenCalledWith({
                credential: mockCredential,
                usid: undefined,
            });
        });

        it('should throw and log on failure', async () => {
            const { provider } = mockContext(getMockAuthData());
            const mockCredential = { id: 'cred-3', type: 'public-key' };
            const mockError = new Error('Invalid assertion');

            mockAuth.webAuthn.finishAuthentication.mockRejectedValue(mockError);

            await expect(finishPasskeyAuthentication(provider, { credential: mockCredential })).rejects.toThrow(
                'Invalid assertion'
            );
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: finishPasskeyAuthentication failed', {
                error: mockError,
            });
        });
    });

    describe('authorizePasskeyRegistration', () => {
        function getMockRegisteredAuthDataWithLoginEmail(): AuthData {
            return {
                ...getMockRegisteredAuthData(),
                accessToken: buildMockAccessToken({ rcid: 'reg-cust-1' }),
            };
        }

        it('uses the resolved commerce locale when authorizing passkey registration', async () => {
            const { provider } = mockContext(getMockRegisteredAuthDataWithLoginEmail());

            mockAuth.webAuthn.authorizeRegistration.mockResolvedValue(undefined);

            await authorizePasskeyRegistration(provider);

            expect(mockAuth.webAuthn.authorizeRegistration).toHaveBeenCalledWith({
                userId: 'user@example.com',
                mode: 'email',
                callbackUri: undefined,
                locale: mockAltSiteObject.defaultLocale,
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: authorizePasskeyRegistration starting', {
                mode: 'email',
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: authorizePasskeyRegistration succeeded');
        });

        it('should use mode and callbackUri from config in callback mode', async () => {
            const { provider, appConfig } = mockContext(getMockRegisteredAuthDataWithLoginEmail());
            appConfig.features.passkey = {
                enabled: true,
                mode: 'callback',
                callbackUri: 'https://custom-domain.com/passkey-callback',
            };

            mockAuth.webAuthn.authorizeRegistration.mockResolvedValue(undefined);

            await authorizePasskeyRegistration(provider);

            expect(mockAuth.webAuthn.authorizeRegistration).toHaveBeenCalledWith({
                userId: 'user@example.com',
                mode: 'callback',
                callbackUri: 'https://custom-domain.com/passkey-callback',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should resolve a relative callbackUri to an absolute URL', async () => {
            const { provider, appConfig } = mockContext(getMockRegisteredAuthDataWithLoginEmail());
            appConfig.features.passkey = {
                enabled: true,
                mode: 'callback',
                callbackUri: '/passkey-callback',
            };

            mockAuth.webAuthn.authorizeRegistration.mockResolvedValue(undefined);

            await authorizePasskeyRegistration(provider);

            expect(mockAuth.webAuthn.authorizeRegistration).toHaveBeenCalledWith(
                expect.objectContaining({
                    callbackUri: 'https://example.com/passkey-callback',
                })
            );
        });

        it('should omit callbackUri when not configured', async () => {
            const { provider, appConfig } = mockContext(getMockRegisteredAuthDataWithLoginEmail());
            appConfig.features.passkey = { enabled: true, mode: 'email', callbackUri: '' };

            mockAuth.webAuthn.authorizeRegistration.mockResolvedValue(undefined);

            await authorizePasskeyRegistration(provider);

            expect(mockAuth.webAuthn.authorizeRegistration).toHaveBeenCalledWith(
                expect.objectContaining({ callbackUri: undefined })
            );
        });

        it('should throw when no login email can be resolved from the access token', async () => {
            const { provider } = mockContext(getMockRegisteredAuthData());

            await expect(authorizePasskeyRegistration(provider)).rejects.toThrow(
                'Could not resolve login email from access token for passkey authorization'
            );
            expect(mockAuth.webAuthn.authorizeRegistration).not.toHaveBeenCalled();
        });

        it('should throw and log on SLAS failure', async () => {
            const { provider } = mockContext(getMockRegisteredAuthDataWithLoginEmail());
            const mockError = new Error('SLAS unavailable');

            mockAuth.webAuthn.authorizeRegistration.mockRejectedValue(mockError);

            await expect(authorizePasskeyRegistration(provider)).rejects.toThrow('SLAS unavailable');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: authorizePasskeyRegistration failed', {
                error: mockError,
            });
        });
    });

    describe('getPasswordLessAccessToken', () => {
        it('should get passwordless access token successfully', async () => {
            const authData = getMockAuthData();
            // Remove trackingConsent so dnt is not included by default
            delete authData.trackingConsent;
            const { provider } = mockContext(authData);
            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(
                getMockAuthResponse(mockTokenResponse, 'pwdless-dwsid')
            );

            const result = await getPasswordLessAccessToken(provider, token, 'user@example.com');

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith({
                pwdlessLoginToken: token,
                loginId: 'user@example.com',
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: 'pwdless-dwsid' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: getPasswordLessAccessToken starting', {
                hasUsid: true,
            });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: getPasswordLessAccessToken succeeded');
        });

        it('should include DNT value when feature is enabled and DNT exists in auth context', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Declined; // DNT enabled (TrackingConsent enum)
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await getPasswordLessAccessToken(provider, token, 'user@example.com');

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith({
                pwdlessLoginToken: token,
                loginId: 'user@example.com',
                dnt: true, // TrackingConsent.Declined converts to true
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should not include DNT when feature is disabled', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Declined;
            const { provider, appConfig } = mockContext(authData);
            // Ensure tracking consent is disabled
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: undefined,
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await getPasswordLessAccessToken(provider, token, 'user@example.com');

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith({
                pwdlessLoginToken: token,
                loginId: 'user@example.com',
                // No dnt parameter when feature is disabled
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should not include DNT when it does not exist in auth context', async () => {
            const authData = getMockAuthData();
            delete authData.trackingConsent; // No tracking consent value
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await getPasswordLessAccessToken(provider, token, 'user@example.com');

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith({
                pwdlessLoginToken: token,
                loginId: 'user@example.com',
                // No dnt parameter when trackingConsent is not set
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should use DNT value false when trackingConsent is Accepted', async () => {
            const authData = getMockAuthData();
            authData.trackingConsent = TrackingConsent.Accepted; // DNT disabled (tracking accepted)
            const { provider, appConfig } = mockContext(authData);
            // Enable tracking consent feature
            appConfig.engagement = {
                ...appConfig.engagement,
                analytics: {
                    ...appConfig.engagement.analytics,
                    trackingConsent: {
                        enabled: true,
                        defaultTrackingConsent: TrackingConsent.Accepted,
                    },
                },
            };

            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const result = await getPasswordLessAccessToken(provider, token, 'user@example.com');

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith({
                pwdlessLoginToken: token,
                loginId: 'user@example.com',
                dnt: false, // TrackingConsent.Accepted converts to false
            });
            expect(result).toEqual({ ...mockTokenResponse, dwsid: undefined });
        });

        it('should pass loginId through unchanged, with no case/trim normalization', async () => {
            const { provider } = mockContext(getMockAuthData());
            const mockTokenResponse = getMockTokenResponse();
            const token = 'passwordless-token-123';
            const rawLoginId = '  Samantha.Sampleson@Example.com  ';

            mockAuth.passwordless.exchangeToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            await getPasswordLessAccessToken(provider, token, rawLoginId);

            expect(mockAuth.passwordless.exchangeToken).toHaveBeenCalledWith(
                expect.objectContaining({ loginId: rawLoginId })
            );
        });

        it('should handle invalid passwordless token', async () => {
            const { provider } = mockContext(getMockAuthData());
            const token = 'invalid-token';
            const mockError = new Error('Invalid token');

            mockAuth.passwordless.exchangeToken.mockRejectedValue(mockError);

            await expect(getPasswordLessAccessToken(provider, token, 'user@example.com')).rejects.toThrow(
                'Invalid token'
            );
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: getPasswordLessAccessToken failed', {
                error: mockError,
            });
        });
    });

    describe('getPasswordResetToken', () => {
        it('uses the resolved commerce locale when requesting a password reset token', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });

            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: 'https://example.com/reset-password-callback',
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });

            // Verify performance timer was called
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authGetPasswordResetToken', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authGetPasswordResetToken', 'end');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: getPasswordResetToken starting', { mode: 'email' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: getPasswordResetToken succeeded');
        });

        it('should request password reset token with private SLAS and include authorization header', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });

            // Note: Authorization header is now handled internally by createApiClients
            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: 'https://example.com/reset-password-callback',
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should request password reset token with callback mode', async () => {
            const { provider, appConfig } = mockContext({});
            appConfig.features.resetPassword.mode = 'callback';
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });

            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: 'https://example.com/reset-password-callback',
                mode: 'callback',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should handle absolute callback URI', async () => {
            const { provider, appConfig } = mockContext({});
            appConfig.features.resetPassword.callbackUri = 'https://custom-domain.com/reset';
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });

            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: 'https://custom-domain.com/reset',
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should handle undefined callback URI', async () => {
            const { provider, appConfig } = mockContext({});
            delete appConfig.features.resetPassword.callbackUri;
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });
            // When callbackUri is undefined, it should be passed as undefined to requestReset
            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: undefined,
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should handle relative callback URI and prepend app origin', async () => {
            const { provider, appConfig } = mockContext({});
            appConfig.features.resetPassword.callbackUri = '/reset-password';
            const email = 'test@example.com';

            mockAuth.password.requestReset.mockResolvedValue(undefined);

            await getPasswordResetToken(provider, { email });

            expect(mockAuth.password.requestReset).toHaveBeenCalledWith({
                userId: email,
                callbackUri: 'https://example.com/reset-password',
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });
        });

        it('should handle password reset token request failure', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const mockError = new Error('Failed to send reset email');

            mockAuth.password.requestReset.mockRejectedValue(mockError);

            await expect(getPasswordResetToken(provider, { email })).rejects.toThrow('Failed to send reset email');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: getPasswordResetToken failed', {
                error: mockError,
            });
        });

        it('should call performance timer even on failure', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const mockError = new Error('Failed to send reset email');

            mockAuth.password.requestReset.mockRejectedValue(mockError);

            await expect(getPasswordResetToken(provider, { email })).rejects.toThrow();

            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authGetPasswordResetToken', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authGetPasswordResetToken', 'end');
        });
    });

    describe('requestOtp', () => {
        it('uses the resolved commerce locale when requesting an OTP', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';

            mockAuth.otp.request.mockResolvedValue(undefined);

            await requestOtp(provider, { email });

            expect(mockAuth.otp.request).toHaveBeenCalledWith({
                userId: email,
                email,
                mode: 'email',
                locale: mockAltSiteObject.defaultLocale,
            });

            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authRequestOtp', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authRequestOtp', 'end');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: requestOtp starting', { mode: 'email' });
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: requestOtp succeeded');
        });

        it('should use mode from config', async () => {
            const { provider, appConfig } = mockContext({});
            appConfig.features.otpRequest.mode = 'callback';

            mockAuth.otp.request.mockResolvedValue(undefined);

            await requestOtp(provider, { email: 'test@example.com' });

            expect(mockAuth.otp.request).toHaveBeenCalledWith(
                expect.objectContaining({
                    mode: 'callback',
                })
            );
        });

        it('should pass callbackUri to SLAS', async () => {
            const { provider, appConfig } = mockContext({});
            appConfig.features.otpRequest.callbackUri = 'https://custom-domain.com/otp-callback';

            mockAuth.otp.request.mockResolvedValue(undefined);

            await requestOtp(provider, { email: 'test@example.com' });

            expect(mockAuth.otp.request).toHaveBeenCalledWith(
                expect.objectContaining({ callbackUri: 'https://custom-domain.com/otp-callback' })
            );
        });

        it('should omit callbackUri when not configured', async () => {
            const { provider, appConfig } = mockContext({});
            delete appConfig.features.otpRequest.callbackUri;

            mockAuth.otp.request.mockResolvedValue(undefined);

            await requestOtp(provider, { email: 'test@example.com' });

            expect(mockAuth.otp.request).toHaveBeenCalledWith(
                expect.not.objectContaining({ callbackUri: expect.anything() })
            );
        });

        it('should handle OTP request failure and still call performance timer', async () => {
            const { provider } = mockContext({});
            const mockError = new Error('OTP service unavailable');

            mockAuth.otp.request.mockRejectedValue(mockError);

            await expect(requestOtp(provider, { email: 'test@example.com' })).rejects.toThrow(
                'OTP service unavailable'
            );
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: requestOtp failed', {
                error: mockError,
            });
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authRequestOtp', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authRequestOtp', 'end');
        });
    });

    describe('verifyOtp', () => {
        it('should verify OTP successfully', async () => {
            const { provider } = mockContext({});

            mockAuth.otp.verify.mockResolvedValue(undefined);

            await verifyOtp(provider, { pwdActionToken: '12345678', email: 'test@example.com' });

            expect(mockAuth.otp.verify).toHaveBeenCalledWith({
                pwdActionToken: '12345678',
                userId: 'test@example.com',
            });

            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authVerifyOtp', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authVerifyOtp', 'end');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: verifyOtp starting');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: verifyOtp succeeded');
        });

        it('should handle OTP verification failure and still call performance timer', async () => {
            const { provider } = mockContext({});
            const mockError = new Error('Invalid OTP');

            mockAuth.otp.verify.mockRejectedValue(mockError);

            await expect(
                verifyOtp(provider, { pwdActionToken: '00000000', email: 'test@example.com' })
            ).rejects.toThrow('Invalid OTP');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: verifyOtp failed', {
                error: mockError,
            });
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authVerifyOtp', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authVerifyOtp', 'end');
        });
    });

    describe('resetPasswordWithToken', () => {
        it('should reset password successfully with public SLAS', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'reset-token-123';
            const newPassword = 'NewSecurePassword123!';

            mockAuth.password.reset.mockResolvedValue(undefined);

            await resetPasswordWithToken(provider, { email, token, newPassword });

            expect(mockAuth.password.reset).toHaveBeenCalledWith({
                userId: email,
                token,
                newPassword,
            });

            // Verify performance timer was called
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authResetPasswordWithToken', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authResetPasswordWithToken', 'end');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: resetPasswordWithToken starting');
            expect(mockLogger.debug).toHaveBeenCalledWith('Auth: resetPasswordWithToken succeeded');
        });

        it('should reset password with private SLAS and include authorization header', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'reset-token-123';
            const newPassword = 'NewSecurePassword123!';

            mockAuth.password.reset.mockResolvedValue(undefined);

            await resetPasswordWithToken(provider, { email, token, newPassword });

            // Note: Authorization header is now handled internally by createApiClients
            expect(mockAuth.password.reset).toHaveBeenCalledWith({
                userId: email,
                token,
                newPassword,
            });
        });

        it('should encode client credentials correctly for private SLAS', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'reset-token-123';
            const newPassword = 'NewSecurePassword123!';

            mockAuth.password.reset.mockResolvedValue(undefined);

            await resetPasswordWithToken(provider, { email, token, newPassword });

            // Note: Client credential encoding is now handled internally by createApiClients
            expect(mockAuth.password.reset).toHaveBeenCalledWith({
                userId: email,
                token,
                newPassword,
            });
        });

        it('should handle password reset failure with invalid token', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'invalid-token';
            const newPassword = 'NewSecurePassword123!';
            const mockError = new Error('Invalid or expired token');

            mockAuth.password.reset.mockRejectedValue(mockError);

            await expect(resetPasswordWithToken(provider, { email, token, newPassword })).rejects.toThrow(
                'Invalid or expired token'
            );
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: resetPasswordWithToken failed', {
                error: mockError,
            });
        });

        it('should handle password reset failure due to weak password', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'reset-token-123';
            const newPassword = 'weak';
            const mockError = new Error('Password does not meet requirements');

            mockAuth.password.reset.mockRejectedValue(mockError);

            await expect(resetPasswordWithToken(provider, { email, token, newPassword })).rejects.toThrow(
                'Password does not meet requirements'
            );
        });

        it('should call performance timer even on failure', async () => {
            const { provider } = mockContext({});
            const email = 'test@example.com';
            const token = 'reset-token-123';
            const newPassword = 'NewSecurePassword123!';
            const mockError = new Error('Reset failed');

            mockAuth.password.reset.mockRejectedValue(mockError);

            await expect(resetPasswordWithToken(provider, { email, token, newPassword })).rejects.toThrow();

            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authResetPasswordWithToken', 'start');
            expect(mockPerformanceTimer.mark).toHaveBeenCalledWith('authResetPasswordWithToken', 'end');
        });

        it('should handle all parameters correctly', async () => {
            const { provider } = mockContext({});
            const email = 'user+test@example.com'; // Email with special chars
            const token = 'token-with-special-chars_123==';
            const newPassword = 'P@ssw0rd!2024#Complex';

            mockAuth.password.reset.mockResolvedValue(undefined);

            await resetPasswordWithToken(provider, { email, token, newPassword });

            expect(mockAuth.password.reset).toHaveBeenCalledWith({
                userId: email,
                token,
                newPassword,
            });
        });
    });

    describe('authMiddleware', () => {
        let mockParseAllCookies: any;
        let mockCreateCookie: any;
        let mockGetCookieConfig: any;
        let mockgetCookieNameWithSiteId: any;

        beforeEach(async () => {
            // Get mocked modules
            const cookieUtils = await import('@/lib/cookie-utils.server');

            mockParseAllCookies = cookieUtils.parseAllCookies;
            mockCreateCookie = cookieUtils.createCookie;
            mockGetCookieConfig = cookieUtils.getCookieConfig;
            mockgetCookieNameWithSiteId = cookieUtils.getCookieNameWithSiteId;

            // Default mock implementations
            mockParseAllCookies.mockReturnValue({});
            mockgetCookieNameWithSiteId.mockImplementation((name: string) => name);
            mockGetCookieConfig.mockImplementation((overrides = {}) => ({
                httpOnly: false,
                secure: true,
                sameSite: 'lax' as const,
                path: '/',
                ...overrides,
            }));

            // Mock createCookie to return a cookie object with serialize method
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));
        });

        it.each([
            'GET',
            'POST',
        ])('persists committed auth cookies when a %s route renders reconciliation recovery', async (method) => {
            const guestToken = buildMockTokenResponse();
            const registeredToken = buildMockTokenResponse({ accessToken: { rcid: 'registered-customer' } });
            mockParseAllCookies.mockReturnValue({
                'cc-at': guestToken.access_token,
                'cc-nx-g': guestToken.refresh_token,
            });
            mockCreateCookie.mockImplementation((name: string) => ({
                serialize: (value: string) => Promise.resolve(`${name}=${encodeURIComponent(value)}`),
            }));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(guestToken));
            const context = new RouterContextProvider();
            context.set(appConfigContext, structuredClone(mockConfig));
            const get = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) =>
                key === performanceTimerContext ? mockPerformanceTimer : get(key)
            );
            const request = new Request('https://example.com/login', { method });
            const failAfterLogin = () => {
                updateAuth(context, registeredToken);
                // oxlint-disable-next-line typescript/only-throw-error -- Exercise React Router's thrown response path.
                throw commerceContextRecoveryResponse(
                    new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409),
                    context
                );
            };
            const router = createStaticHandler([
                {
                    id: 'login',
                    path: '/login',
                    hasErrorBoundary: true,
                    middleware: [
                        (args, next) =>
                            authMiddleware(args, async () => {
                                const response = await next();
                                if (!(response instanceof Response)) throw new Error('Expected server response');
                                return response;
                            }),
                    ],
                    loader: failAfterLogin,
                    action: failAfterLogin,
                },
            ]);
            const result = await router.query(request, {
                requestContext: context,
                generateMiddlewareResponse: async (query) => {
                    const document = await query(request);
                    if (document instanceof Response) return document;
                    return new Response('Recovery page', {
                        status: document.statusCode,
                        headers: { 'Content-Type': 'text/html' },
                    });
                },
            });
            if (!(result instanceof Response)) throw new Error('Expected document response');
            expect(result.status).toBe(409);
            expect(result.headers.get('Content-Type')).toBe('text/html');
            expect(result.headers.getSetCookie()).toContain(
                `cc-at=${encodeURIComponent(registeredToken.access_token)}`
            );
            expect(getAuth(context).userType).toBe('registered');
        });

        it('should parse cookies and reconstruct auth data from separate cookies', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Create valid JWT with expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800; // 30 min from now
            const mockAccessToken = buildMockAccessToken({ exp });

            // Mock parseAllCookies to return split cookies
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token; cc-at=access-token',
                },
            });

            const context = new RouterContextProvider();
            const appConfig = { ...mockConfig };
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return appConfig;
                if (key === authRequestPolicyContext) return {};
                return undefined;
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify parseAllCookies was called
            expect(mockParseAllCookies).toHaveBeenCalledWith('cc-nx-g=guest-refresh-token; cc-at=access-token');

            // Verify next was called
            expect(next).toHaveBeenCalled();
        });

        it('should derive userType=guest from a guest-shaped JWT (gcid only)', async () => {
            // JWT-shaped guest token returned by guest login → userType derived from claims.
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Cold start: only the guest refresh-cookie present; ingest will fall back to
            // guest login, and updateAuthStorageDataByTokenResponse will set userType from the
            // (guest-shaped) JWT.
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                // Return storage when asked for authStorageContext
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    // Copy entries from the middleware's storage to our test storage
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(storage.get('userType')).toBe('guest');
            expect(mockAuth.migrateLegacyGuest).not.toHaveBeenCalled();
        });

        it('should derive userType=registered from a registered-shaped JWT (gcid+rcid)', async () => {
            // The access-token JWT is the source of truth — having the cc-nx cookie alone is
            // not sufficient. Build a registered-shaped JWT and verify userType derives from it.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp, rcid: 'reg-cust-1' });

            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx=registered-refresh-token; cc-at=access-token',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(storage.get('userType')).toBe('registered');
            expect(storage.get('customerId')).toBe('reg-cust-1');
        });

        it('should extract access token expiry from JWT during middleware initialization', async () => {
            // Create JWT with specific expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800; // 30 min from now
            const mockAccessToken = buildMockAccessToken({ exp });

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify accessTokenExpiry was set from JWT
            const expiry = storage.get('accessTokenExpiry');
            expect(expiry).toBeDefined();
            expect(typeof expiry).toBe('number');
            expect(expiry).toBe(exp * 1000); // Should be in milliseconds
        });

        it('should destroy all 14 cookies when isDestroyed is set', async () => {
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
            });

            // Mock guest login for when middleware falls back to guest auth
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
            storage.set('isDestroyed', true);

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            // Bidirectional sync: copy authStorage entries to test storage AND copy test
            // storage entries (e.g. preset `isDestroyed`) back into authStorage so the
            // middleware's destroy-block check (`authStorage.has('isDestroyed')`) sees it.
            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                    storage.forEach((v, k) => value.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=deleted');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify all 14 cookies were deleted:
            // cc-nx-g, cc-nx, cc-at, usid, customerId (legacy cleanup), encUserId, cc-idp-at,
            // id_token, idp_refresh_token, dwsid, cc-cv, tc, storefront-next-context_*, dwsourcecode_*
            expect(mockSerialize).toHaveBeenCalledTimes(14);
            expect(mockSerialize).toHaveBeenCalledWith(
                '',
                expect.objectContaining({
                    expires: expect.any(Date),
                    maxAge: undefined,
                })
            );
        });

        it('should set separate cookies when auth tokens are refreshed including IDP tokens', async () => {
            // Create expired JWT to trigger refresh flow
            const now = Math.floor(Date.now() / 1000);
            const exp = now - 100; // Expired token
            const expiredAccessToken = buildMockAccessToken({ exp });

            // Mock cookies with expired access token but valid refresh token
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'old-refresh-token',
                'cc-at': expiredAccessToken,
            });

            const request = new Request('https://example.com/test');

            const context = new RouterContextProvider();
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return new Map();
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            // Mock token response to control what gets written after refresh
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse, 'refresh-dwsid'));

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(mockSerialize).toHaveBeenCalled();
            expect(mockSerialize.mock.calls.length).toBeGreaterThanOrEqual(4);

            expect(mockSerialize).toHaveBeenCalledWith(mockTokenResponse.access_token, expect.any(Object));
            expect(mockSerialize).toHaveBeenCalledWith('idp-access-token-123', expect.any(Object));
            expect(mockSerialize).toHaveBeenCalledWith('id-token-123', expect.any(Object));
            expect(mockSerialize).toHaveBeenCalledWith('idp-refresh-token-789', expect.any(Object));
            expect(mockSerialize).toHaveBeenCalledWith('refresh-dwsid', expect.any(Object));
        });

        describe('refresh skew window', () => {
            const run = async (
                secondsLeft: number,
                cookies: Record<string, string> = { 'cc-nx-g': 'refresh-token' }
            ) => {
                const accessToken = buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) + secondsLeft });
                mockParseAllCookies.mockReturnValue({ ...cookies, 'cc-at': accessToken });
                const request = new Request('https://example.com/test');
                const context = new RouterContextProvider();
                vi.spyOn(context, 'get').mockImplementation((key) => {
                    if (key === performanceTimerContext) return mockPerformanceTimer;
                    if (key === appConfigContext) return mockConfig;
                    return new Map();
                });
                mockCreateCookie.mockReturnValue({ serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value') });
                const next = vi.fn().mockResolvedValue(new Response('OK'));
                const response = await authMiddleware(
                    { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                    next
                );
                return { response, next };
            };

            it('refreshes a token that expires within the skew window before the request runs', async () => {
                mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));
                await run(30);
                expect(mockAuth.refreshToken).toHaveBeenCalledTimes(1);
            });

            it('does not refresh a token with more than the skew window left', async () => {
                await run(600);
                expect(mockAuth.refreshToken).not.toHaveBeenCalled();
            });

            it('keeps using a still-valid token when the early refresh fails', async () => {
                mockAuth.refreshToken.mockRejectedValue(new Error('SLAS unavailable'));
                const { response, next } = await run(30);
                expect(mockAuth.refreshToken).toHaveBeenCalledTimes(1);
                expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                expect(next).toHaveBeenCalledTimes(1);
                expect((response as Response).status).toBe(200);
            });

            it('keeps an unexpired token inside the window when there is no refresh token to use', async () => {
                const { response, next } = await run(30, {});
                expect(mockAuth.refreshToken).not.toHaveBeenCalled();
                expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                expect(next).toHaveBeenCalledTimes(1);
                expect((response as Response).status).toBe(200);
            });
        });

        it('should delete other refresh token cookie when switching user types', async () => {
            mockParseAllCookies.mockReturnValue({});

            // Mock guest login for when middleware falls back to guest auth
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');

            const now = Date.now();
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
            storage.set('isUpdated', true);
            storage.set('userType', 'registered'); // Switching from guest to registered
            storage.set('refreshToken', 'registered-refresh-token');
            storage.set('refreshTokenExpiry', now + 3600000);
            storage.set('accessToken', 'access-token');
            storage.set('accessTokenExpiry', now + 1800000);

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify the "other" refresh token cookie (guest in this case) was deleted
            // One call should be to delete the guest cookie with empty string
            const deleteCallsWithEmptyString = mockSerialize.mock.calls.filter(
                (call) => call[0] === '' && call[1]?.expires instanceof Date
            );
            expect(deleteCallsWithEmptyString.length).toBeGreaterThan(0);
        });

        it('should handle error in storage and destroy cookies', async () => {
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
            });

            // Mock guest login for when middleware falls back to guest auth
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
            storage.set('error', 'Authentication error');

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            // Bidirectional sync so the preset `error` key is visible to the middleware's
            // local authStorage (which the destroy-block check reads).
            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                    storage.forEach((v, k) => value.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=deleted');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify all 14 cookies were deleted due to error
            // cc-nx-g, cc-nx, cc-at, usid, customerId (legacy cleanup), encUserId, cc-idp-at,
            // id_token, idp_refresh_token, dwsid, cc-cv, tc, storefront-next-context_*, dwsourcecode_*
            expect(mockSerialize).toHaveBeenCalledTimes(14);
        });

        it('should use getCookieNameWithSiteId to get cookie names', async () => {
            mockParseAllCookies.mockReturnValue({});
            mockgetCookieNameWithSiteId.mockImplementation((name: string) => `namespace_${name}`);

            // Mock guest login for when middleware falls back to guest auth
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'namespace_cc-nx-g=guest-token',
                },
            });

            const context = new RouterContextProvider();
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return new Map();
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify getCookieNameWithSiteId was called for each cookie that the middleware
            // reads from the request. `customerId` is intentionally absent: the middleware
            // no longer reads it; its namespacing only happens inside the (mocked here)
            // createCookie call for the destroy-path deletion-only instance.
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('cc-nx-g', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('cc-nx', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('cc-at', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('usid', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('enc_user_id', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('idp_access_token', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('id_token', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('idp_refresh_token', context);
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('cc-cv', context);
        });

        it('should handle missing cookies gracefully', async () => {
            // No cookies present
            mockParseAllCookies.mockReturnValue({});

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');

            const context = new RouterContextProvider();
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return new Map();
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Should fall back to guest login when no cookies present
            expect(mockAuth.loginAsGuest).toHaveBeenCalled();
            expect(next).toHaveBeenCalled();
        });

        it('uses the guest session override instead of the legacy refresh-token override for CCT', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestRefreshTokenExpirySeconds = 3_600;
            appConfig.commerce.api.guestSessionExpirySeconds = 1_800;
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
            });
            const request = new Request('https://example.com/test');
            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );
            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.objectContaining({ lifetimeSeconds: 1_800 })
            );
        });

        it('publishes the signed USID of a renewed client-context guest', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
                cookieAction: { value: 'v1.renewed.signature', expiresAt: Date.now() + 3_600_000 },
            });
            const set = vi.spyOn(context, 'set');
            const request = new Request('https://example.com/test');

            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(set).toHaveBeenCalledWith(signedUsidContext, 'v1.renewed.signature');
        });

        it('publishes the signed USID cookie of a client-context guest whose USID stays valid', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            mockParseAllCookies.mockReturnValue({ usid: 'v1.signed.value' });
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
            });
            const set = vi.spyOn(context, 'set');
            const request = new Request('https://example.com/test');

            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(set).toHaveBeenCalledWith(signedUsidContext, 'v1.signed.value');
        });

        it('publishes no signed USID when client-context tokens are off', async () => {
            const { provider: context } = mockContext({});
            mockParseAllCookies.mockReturnValue({ usid: 'v1.signed.value' });
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));
            const set = vi.spyOn(context, 'set');
            const request = new Request('https://example.com/test');

            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(set.mock.calls.map(([key]) => key)).not.toContain(signedUsidContext);
        });

        it('caps the guest session override at the existing 30-day limit', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestSessionExpirySeconds = MAX_GUEST_SESSION_EXPIRY + 1;
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
            });
            const request = new Request('https://example.com/test');
            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );
            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.objectContaining({ lifetimeSeconds: MAX_GUEST_SESSION_EXPIRY })
            );
        });

        it('uses the default signed USID lifetime independently of the legacy refresh-token setting', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestRefreshTokenExpirySeconds = 3_600;
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
                cookieAction: { value: 'v1.payload.signature', expiresAt: Date.now() + 3_600_000 },
            });

            const request = new Request('https://example.com/test');
            const next = vi.fn().mockResolvedValue(new Response('OK'));

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith({
                enabled: true,
                hasShopperAccessToken: false,
                hasShopperRefreshToken: false,
                usidCookieValue: null,
                lifetimeSeconds: 2_592_000,
            });
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            const serialize = mockCreateCookie.mock.results[3].value.serialize;
            expect(serialize).toHaveBeenCalledWith(
                'v1.payload.signature',
                expect.objectContaining({ expires: expect.any(Date) })
            );
        });

        it('upgrades a legacy guest and clears legacy tokens without overwriting the signed USID', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestRefreshTokenExpirySeconds = 3600;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            const next = vi.fn(() => Promise.resolve(new Response('OK')));
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );
            expect(next).not.toHaveBeenCalled();
            expect((response as Response).status).toBe(307);
            expect((response as Response).headers.get('Location')).toBe('/test');
            expect((response as Response).headers.get('Cache-Control')).toBe('no-store');
            expect(getAuth(context)).toMatchObject({ authMode: 'client-context-token', usid: 'guest-usid' });
            expect(mockAuth.migrateLegacyGuest).toHaveBeenCalledWith({
                refreshToken: 'legacy-refresh',
                lifetimeSeconds: 2_592_000,
            });
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[0].value.serialize).toHaveBeenCalledWith(
                '',
                expect.objectContaining({ expires: new Date(0) })
            );
            expect(mockCreateCookie.mock.results[2].value.serialize).toHaveBeenCalledWith(
                '',
                expect.objectContaining({ expires: new Date(0) })
            );
            expect(mockCreateCookie.mock.results[3].value.serialize).toHaveBeenCalledWith(
                'v1.signed.value',
                expect.objectContaining({ expires: expect.any(Date) })
            );
            expect(mockCreateCookie.mock.results[3].value.serialize).not.toHaveBeenCalledWith(
                'guest-usid',
                expect.anything()
            );
        });

        it.each([
            ['POST', '/action/cart', '*/*'],
            ['GET', '/category.data', '*/*'],
            ['GET', '/resource/example', 'text/html'],
        ])('continues a %s non-document request during guest migration', async (method, path, accept) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            const request = new Request(`https://example.com${path}`, {
                method,
                headers: { 'Sec-Fetch-Dest': 'empty', Accept: accept },
            });
            const next = vi.fn(() => Promise.resolve(new Response('OK')));
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );
            expect(next).toHaveBeenCalledOnce();
            expect((response as Response).status).toBe(200);
            expect(mockCreateCookie.mock.results[3].value.serialize).toHaveBeenCalledWith(
                'v1.signed.value',
                expect.anything()
            );
        });

        it.each([
            1, 0.75,
        ])('checks access to the existing basket with quantity %s before committing migration', async (quantity) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            mockGetBasket.mockImplementation(() => {
                expect(getAuth(context)).toMatchObject({ authMode: 'client-context-token', usid: 'guest-usid' });
                return Promise.resolve({ data: { basketId: 'basket-id' } });
            });
            const snapshot = btoa(
                JSON.stringify({ basketId: 'basket-id', totalItemCount: quantity, uniqueProductCount: 1 })
            );
            const request = new Request('https://example.com/test', {
                headers: { Cookie: `__sfdc_basket=${snapshot}`, Accept: 'text/html' },
            });
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn()
            );
            expect(mockGetBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'basket-id' } } });
            expect((response as Response).status).toBe(307);
        });

        it('does not clear legacy cookies if the basket cannot be verified', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            mockGetBasket.mockRejectedValue(new Error('Basket unavailable'));
            const snapshot = btoa(JSON.stringify({ basketId: 'basket-id', totalItemCount: 1, uniqueProductCount: 1 }));
            const request = new Request('https://example.com/test', {
                headers: { Cookie: `__sfdc_basket=${snapshot}`, Accept: 'text/html' },
            });
            await expect(
                authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, vi.fn())
            ).rejects.toThrow('Basket unavailable');
            expect(mockCreateCookie.mock.results[0].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[2].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[3].value.serialize).not.toHaveBeenCalled();
        });

        it.each([400, 404, 410])('clears a stale basket snapshot after a %s response', async (status) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            mockGetBasket.mockRejectedValue(
                new ApiError({
                    status,
                    statusText: 'Basket unavailable',
                    headers: new Headers(),
                    body: { type: '', title: '', detail: '' },
                    rawBody: '',
                    url: 'https://example.com/baskets/id',
                    method: 'GET',
                })
            );
            const snapshot = btoa(JSON.stringify({ basketId: 'basket-id', totalItemCount: 1, uniqueProductCount: 1 }));
            const request = new Request('https://example.com/test', {
                headers: { Cookie: `__sfdc_basket=${snapshot}`, Accept: 'text/html' },
            });
            const next = vi.fn();
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );
            expect((response as Response).status).toBe(307);
            expect(next).not.toHaveBeenCalled();
            expect((response as Response).headers.getSetCookie()).toEqual(
                expect.arrayContaining([
                    expect.stringMatching(/^__sfdc_basket=.*Expires=Thu, 01 Jan 1970 00:00:00 GMT/i),
                ])
            );
            expect(mockCreateCookie.mock.results[3].value.serialize).toHaveBeenCalledWith(
                'v1.signed.value',
                expect.anything()
            );
        });

        it.each([
            401, 403, 429, 500,
        ])('preserves legacy cookies when basket verification returns %s', async (status) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            const error = new ApiError({
                status,
                statusText: 'Request failed',
                headers: new Headers(),
                body: { type: '', title: '', detail: '' },
                rawBody: '',
                url: 'https://example.com/baskets/id',
                method: 'GET',
            });
            mockGetBasket.mockRejectedValue(error);
            const snapshot = btoa(JSON.stringify({ basketId: 'basket-id', totalItemCount: 1, uniqueProductCount: 1 }));
            const request = new Request('https://example.com/test', {
                headers: { Cookie: `__sfdc_basket=${snapshot}`, Accept: 'text/html' },
            });
            await expect(
                authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, vi.fn())
            ).rejects.toBe(error);
            expect(mockCreateCookie.mock.results[0].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[2].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[3].value.serialize).not.toHaveBeenCalled();
        });

        it('retains legacy cookies when the migration service is unavailable', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'guest-usid' });
            mockAuth.migrateLegacyGuest.mockRejectedValue(new Error('SLAS unavailable'));
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            const next = vi.fn();
            await expect(
                authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next)
            ).rejects.toThrow('SLAS unavailable');
            expect(next).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[0].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[2].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[3].value.serialize).not.toHaveBeenCalled();
        });

        it.each([
            { 'cc-nx-g': 'invalid-refresh', usid: 'untrusted-usid' },
            { 'cc-at': 'invalid-access', usid: 'untrusted-usid' },
        ])('clears the basket when replacing an untrusted legacy identity: %o', async (cookies) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue(cookies);
            mockAuth.migrateLegacyGuest.mockResolvedValue(undefined);
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'new-usid' },
                cookieAction: { value: 'v1.new.signed', expiresAt: Date.now() + 3600000 },
            });
            const snapshot = btoa(JSON.stringify({ basketId: 'old-basket', totalItemCount: 1, uniqueProductCount: 1 }));
            const request = new Request('https://example.com/test', {
                headers: { Cookie: `__sfdc_basket=${snapshot}`, Accept: 'text/html' },
            });
            const next = vi.fn();
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );
            expect((response as Response).status).toBe(307);
            expect(next).not.toHaveBeenCalled();
            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.not.objectContaining({ usidCookieValue: 'untrusted-usid' })
            );
            expect(getAuth(context).usid).toBe('new-usid');
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            expect((response as Response).headers.getSetCookie()).toEqual(
                expect.arrayContaining([
                    expect.stringMatching(/^__sfdc_basket=.*Expires=Thu, 01 Jan 1970 00:00:00 GMT/i),
                ])
            );
        });

        it.each([
            { downstreamCookie: '__sfdc_basket=new-snapshot; Path=/', expected: '__sfdc_basket=new-snapshot; Path=/' },
            {
                downstreamCookie: '__sfdc_basket=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
                expected: '__sfdc_basket=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
            },
            { downstreamCookie: '__sfdc_basket_other=value; Path=/', expected: undefined },
            { downstreamCookie: undefined, expected: undefined },
        ])('preserves downstream basket cookie during identity replacement: $downstreamCookie', async ({
            downstreamCookie,
            expected,
        }) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'invalid-refresh', usid: 'old-usid' });
            mockAuth.migrateLegacyGuest.mockResolvedValue(undefined);
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'new-usid' },
                cookieAction: { value: 'v1.new.signed', expiresAt: Date.now() + 3600000 },
            });
            const snapshot = btoa(JSON.stringify({ basketId: 'old-basket', totalItemCount: 1, uniqueProductCount: 1 }));
            const request = new Request('https://example.com/action/cart', {
                method: 'POST',
                headers: { Cookie: `__sfdc_basket=${snapshot}`, 'Sec-Fetch-Dest': 'empty' },
            });
            const downstream = new Response('OK');
            if (downstreamCookie) downstream.headers.append('Set-Cookie', downstreamCookie);
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(downstream)
            );
            const basketCookies = (response as Response).headers
                .getSetCookie()
                .filter((cookie) => cookie.startsWith('__sfdc_basket='));
            expect(basketCookies).toHaveLength(1);
            if (expected) expect(basketCookies[0]).toBe(expected);
            else expect(basketCookies[0]).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);
        });

        it('uses the refreshed identity when a signed USID and legacy refresh token coexist', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'v1.signed.value' });
            mockAuth.usid.verify.mockResolvedValue({ valid: true, usid: 'old-usid', expiresAt: Date.now() + 3600000 });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'refreshed-usid' },
                cookieAction: { value: 'v1.refreshed.signed', expiresAt: Date.now() + 3600000 },
            });
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn(() => Promise.resolve(new Response('OK')))
            );
            expect(mockAuth.migrateLegacyGuest).toHaveBeenCalledOnce();
            expect(mockAuth.usid.verify).not.toHaveBeenCalled();
            expect(getAuth(context).usid).toBe('refreshed-usid');
            expect((response as Response).status).toBe(307);
        });

        it('creates a new identity when the legacy refresh token is no longer usable', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'legacy-refresh', usid: 'v1.signed.value' });
            mockAuth.usid.verify.mockResolvedValue({
                valid: true,
                usid: 'guest-usid',
                expiresAt: Date.now() + 3600000,
            });
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'new-usid' },
                cookieAction: { value: 'v1.new.signed', expiresAt: Date.now() + 3600000 },
            });
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            const next = vi.fn(() => Promise.resolve(new Response('OK')));
            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );
            expect((response as Response).status).toBe(307);
            expect(next).not.toHaveBeenCalled();
            expect(mockAuth.migrateLegacyGuest).toHaveBeenCalledOnce();
            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.not.objectContaining({ usidCookieValue: 'v1.signed.value' })
            );
            expect(mockCreateCookie.mock.results[0].value.serialize).toHaveBeenCalledWith(
                '',
                expect.objectContaining({ expires: new Date(0) })
            );
            expect(mockCreateCookie.mock.results[3].value.serialize).toHaveBeenCalledWith(
                'v1.new.signed',
                expect.anything()
            );
        });

        it('preserves the consent cookie when a legacy guest token has a different DNT claim', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.engagement.analytics.trackingConsent = {
                ...appConfig.engagement.analytics.trackingConsent,
                enabled: true,
                defaultTrackingConsent: TrackingConsent.Accepted,
            };
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'legacy-refresh',
                'cc-at': buildMockAccessToken({ usid: 'guest-usid', extra: { dnt: '0' } }),
                usid: 'guest-usid',
                dw_dnt: TrackingConsent.Declined,
            });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
            });
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, vi.fn());
            expect(getAuth(context).trackingConsent).toBe(TrackingConsent.Declined);
        });

        it.each([
            [undefined, TrackingConsent.Declined, true, TrackingConsent.Declined],
            [undefined, TrackingConsent.Accepted, true, TrackingConsent.Accepted],
            [TrackingConsent.Accepted, TrackingConsent.Declined, true, TrackingConsent.Accepted],
            [undefined, undefined, true, undefined],
            [undefined, TrackingConsent.Declined, false, undefined],
        ])('uses the existing consent cookie or the refreshed DNT claim', async (cookie, refreshedConsent, enabled, expected) => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.engagement.analytics.trackingConsent = {
                ...appConfig.engagement.analytics.trackingConsent,
                enabled,
                defaultTrackingConsent: TrackingConsent.Accepted,
            };
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'legacy-refresh',
                ...(cookie !== undefined ? { dw_dnt: cookie } : {}),
            });
            mockAuth.migrateLegacyGuest.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.signed.value', expiresAt: Date.now() + 3600000 },
                trackingConsent: refreshedConsent,
            });
            const request = new Request('https://example.com/test', { headers: { Accept: 'text/html' } });
            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, vi.fn());
            expect(getAuth(context).trackingConsent).toBe(expected);
            if (expected !== undefined) {
                expect(
                    mockCreateCookie.mock.results.some((result: { value: { serialize: ReturnType<typeof vi.fn> } }) =>
                        result.value.serialize.mock.calls.some((call: unknown[]) => call[0] === expected)
                    )
                ).toBe(true);
            }
        });

        it('persists CCT tracking consent without rewriting the signed USID or issuing shopper tokens', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.engagement.analytics.trackingConsent = {
                ...appConfig.engagement.analytics.trackingConsent,
                enabled: true,
                defaultTrackingConsent: TrackingConsent.Accepted,
            };
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockParseAllCookies.mockReturnValue({ usid: 'v1.payload.signature' });
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
            });
            const request = new Request('https://example.com/test');
            const next = vi.fn(() => {
                updateAuth(context, (session) => ({ ...session, trackingConsent: TrackingConsent.Declined }));
                return Promise.resolve(new Response('OK'));
            });

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(mockCreateCookie.mock.results[3].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[0].value.serialize).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[2].value.serialize).not.toHaveBeenCalled();
            expect(
                mockCreateCookie.mock.results.some((result: { value: { serialize: ReturnType<typeof vi.fn> } }) =>
                    result.value.serialize.mock.calls.some((call: unknown[]) => call[0] === TrackingConsent.Declined)
                )
            ).toBe(true);
        });

        it('writes the registered USID when a CCT guest signs in during the request', async () => {
            const { appConfig } = mockContext({});
            const context = new RouterContextProvider();
            appConfig.auth.clientContextTokenEnabled = true;
            context.set(appConfigContext, appConfig);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.guest.signature', expiresAt: Date.now() + 3_600_000 },
            });
            const request = new Request('https://example.com/test');
            const next = vi.fn(() => {
                updateAuth(
                    context,
                    buildMockTokenResponse({ accessToken: { rcid: 'registered', usid: 'registered-usid' } })
                );
                return Promise.resolve(new Response('OK'));
            });
            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);
            const serialize = mockCreateCookie.mock.results[3].value.serialize;
            expect(serialize).toHaveBeenCalledWith(
                'registered-usid',
                expect.objectContaining({ expires: expect.any(Date) })
            );
            expect(serialize).not.toHaveBeenCalledWith('v1.guest.signature', expect.anything());
        });

        it('preserves CCT guest identity when registered login fails', async () => {
            const { appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            const context = new RouterContextProvider();
            context.set(appConfigContext, appConfig);
            context.set(performanceTimerContext, mockPerformanceTimer as never);
            context.set(siteContext, {
                site: mockAltSiteObject,
                locale: mockAltSiteObject.supportedLocales[0],
                currency: mockAltSiteObject.defaultCurrency,
            } as SiteContext);
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'guest-usid' },
                cookieAction: { value: 'v1.guest.signature', expiresAt: Date.now() + 3_600_000 },
            });
            mockAuth.loginWithCredentials.mockRejectedValue(new Error('Invalid credentials'));
            const request = new Request('https://example.com/test');
            const next = vi.fn(async () => {
                await expect(loginRegisteredUser(context, 'guest@example.com', 'wrong')).rejects.toThrow(
                    'Invalid credentials'
                );
                expect(getAuth(context)).toMatchObject({
                    authMode: 'client-context-token',
                    userType: 'guest',
                    usid: 'guest-usid',
                });
                return new Response('Invalid credentials', { status: 401 });
            });

            const response = await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            );

            expect(response).toBeInstanceOf(Response);
            expect((response as Response).status).toBe(401);
            expect(mockAuth.loginWithCredentials).toHaveBeenCalledWith(expect.objectContaining({ usid: 'guest-usid' }));
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            expect(mockCreateCookie.mock.results[3].value.serialize).toHaveBeenCalledWith(
                'v1.guest.signature',
                expect.objectContaining({ expires: expect.any(Date) })
            );
        });

        it('uses the default guest session lifetime when CCT has no expiry override', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
                cookieAction: {
                    value: 'v1.payload.signature',
                    expiresAt: Date.now() + MAX_GUEST_SESSION_EXPIRY * 1_000,
                },
            });

            const request = new Request('https://example.com/test');
            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith({
                enabled: true,
                hasShopperAccessToken: false,
                hasShopperRefreshToken: false,
                usidCookieValue: null,
                lifetimeSeconds: MAX_GUEST_SESSION_EXPIRY,
            });
        });

        it('does not replace a registered shopper session with CCT auth', async () => {
            const appConfig = structuredClone(mockConfig);
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestRefreshTokenExpirySeconds = 3_600;
            const mockAccessToken = buildMockAccessToken({ rcid: 'registered-customer' });
            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: { Cookie: 'cc-nx=registered-refresh-token; cc-at=access-token' },
            });
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return appConfig;
                if (key === siteContext) {
                    return {
                        site: mockAltSiteObject,
                        locale: mockAltSiteObject.supportedLocales[0],
                        currency: mockAltSiteObject.defaultCurrency,
                    } as SiteContext;
                }
                return storage;
            });
            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (value instanceof Map) value.forEach((entry, key) => storage.set(key, entry));
            });
            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(storage.get('userType')).toBe('registered');
            expect(storage.get('authMode')).toBeUndefined();
            expect(mockAuth.migrateLegacyGuest).not.toHaveBeenCalled();
            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.objectContaining({ hasShopperAccessToken: true, hasShopperRefreshToken: true })
            );
        });

        it('establishes CCT after an expired access token without a refresh token', async () => {
            const { provider: context, appConfig } = mockContext({});
            appConfig.auth.clientContextTokenEnabled = true;
            appConfig.commerce.api.guestRefreshTokenExpirySeconds = 3_600;
            mockParseAllCookies.mockReturnValue({
                'cc-at': buildMockAccessToken({ exp: Math.floor(Date.now() / 1_000) - 60 }),
            });
            mockAuth.resolveClientContextToken.mockResolvedValue({
                session: { authMode: 'client-context-token', userType: 'guest', usid: 'usid-a' },
                cookieAction: { value: 'v1.payload.signature', expiresAt: Date.now() + 3_600_000 },
            });

            const request = new Request('https://example.com/test');
            await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            );

            expect(mockAuth.resolveClientContextToken).toHaveBeenCalledWith(
                expect.objectContaining({ hasShopperAccessToken: false, hasShopperRefreshToken: false })
            );
            expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
        });

        it('should pick the registered refresh-cookie on cold start when both refresh-cookies exist', async () => {
            // Cold start (no access token, can't decode JWT) → cookie-name fallback. The
            // registered cookie wins, refresh runs against it, and the refreshed JWT (registered
            // shape) sets the final userType.
            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
                'cc-nx-g': 'guest-refresh-token',
            });

            const mockTokenResponse = buildMockTokenResponse({ accessToken: { rcid: 'reg-cust-1' } });
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx=registered-refresh-token; cc-nx-g=guest-refresh-token',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Refresh ran against the registered refresh-cookie; final JWT is registered-shaped
            expect(mockAuth.refreshToken).toHaveBeenCalledWith(
                expect.objectContaining({ refreshToken: 'registered-refresh-token' })
            );
            expect(storage.get('userType')).toBe('registered');
        });

        it('should read and reconstruct IDP access token from cookies', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Create valid JWT with expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            // Mock cookies including IDP access token
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                idp_access_token: 'idp-access-token',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token; cc-at=access-token; idp_access_token=idp-access-token',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify IDP access token was reconstructed from cookies
            expect(storage.get('idpAccessToken')).toBe('idp-access-token');
        });

        it('should read and reconstruct id_token from cookies', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                id_token: 'id-token-from-cookie',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token; cc-at=access-token; id_token=id-token-from-cookie',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(storage.get('idToken')).toBe('id-token-from-cookie');
        });

        it('should read and reconstruct idp_refresh_token from cookies', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                idp_refresh_token: 'idp-refresh-token-from-cookie',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token; cc-at=access-token; idp_refresh_token=idp-refresh-token-from-cookie',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(storage.get('idpRefreshToken')).toBe('idp-refresh-token-from-cookie');
        });

        it('should read and reconstruct code verifier from cookie', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Create valid JWT with expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            // Mock cookies including code verifier
            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                'cc-cv': 'code-verifier-abc123',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-nx-g=guest-refresh-token; cc-at=access-token; cc-cv=code-verifier-abc123',
                },
            });

            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify code verifier was reconstructed from cookie
            expect(storage.get('codeVerifier')).toBe('code-verifier-abc123');
        });

        it('should delete code verifier cookie when not present in storage', async () => {
            mockParseAllCookies.mockReturnValue({});

            // Mock guest login for when middleware falls back to guest auth
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');

            const now = Date.now();
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();
            storage.set('isUpdated', true);
            storage.set('userType', 'guest');
            storage.set('refreshToken', 'refresh-token');
            storage.set('refreshTokenExpiry', now + 3600000);
            storage.set('accessToken', 'access-token');
            storage.set('accessTokenExpiry', now + 1800000);
            // Note: codeVerifier is NOT in storage (e.g., after successful social login)

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=deleted');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify code verifier cookie was deleted (empty string with expired date)
            const deleteCodeVerifierCalls = mockSerialize.mock.calls.filter(
                (call) => call[0] === '' && call[1]?.httpOnly === true && call[1]?.expires instanceof Date
            );
            expect(deleteCodeVerifierCalls.length).toBeGreaterThan(0);
        });

        it('should recover and redirect when AuthTokenInvalidError is thrown', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Create valid JWT with expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                },
            });

            const context = new RouterContextProvider();
            const appConfig = { ...mockConfig };
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return appConfig;
                return originalGet(key);
            });

            const serializeCalls: Array<[string, unknown]> = [];
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockImplementation((value, options) => {
                    serializeCalls.push([value, options]);
                    return Promise.resolve('Set-Cookie: mock=value');
                }),
            }));

            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            expect(response.headers.get('Location')).toBe('https://example.com/test');
            expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
            expect(mockAuth.refreshToken).toHaveBeenCalled();
            expect(serializeCalls.some(([value]) => value === '1')).toBe(true);
        });

        it('answers with the request policy response instead of the redirect on recovery', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            const mockAccessToken = buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) + 1800 });
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'guest-refresh-token', 'cc-at': mockAccessToken });
            const request = new Request('https://example.com/test', {
                method: 'POST',
                headers: { Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}` },
            });
            const context = new RouterContextProvider();
            const recovered = vi.fn(() => new Response('retry', { status: 401 }));
            context.set(authRequestPolicyContext, { recovered });
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return { ...mockConfig };
                return originalGet(key);
            });
            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(recovered).toHaveBeenCalledOnce();
            expect(response.status).toBe(401);
            expect(await response.text()).toBe('retry');
            expect(response.headers.get('Location')).toBeNull();
        });

        it('should redirect to request.url for non-action routes on recovery', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const mockAccessToken = buildMockAccessToken({ exp: now + 1800 });
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'guest-refresh-token', 'cc-at': mockAccessToken });

            const request = new Request('https://example.com/order-lookup', {
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                    Referer: 'https://example.com/some-other-page',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));

            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            // Non-action route: use request.url, not the Referer
            expect(response.headers.get('Location')).toBe('https://example.com/order-lookup');
        });

        it('should redirect to Referer for action routes on recovery to avoid blank page', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const mockAccessToken = buildMockAccessToken({ exp: now + 1800 });
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'guest-refresh-token', 'cc-at': mockAccessToken });

            const request = new Request('https://example.com/action/order-lookup-request-code', {
                method: 'POST',
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                    Referer: 'https://example.com/order-lookup',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));

            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            // 303, not 307: a 307 would preserve the original POST and replay it against
            // /order-lookup, which has no action export and would 405. 303 forces the
            // browser to follow up with GET, matching the page's loader.
            expect(response.status).toBe(303);
            // Action route with Referer: redirect to the page that submitted the action,
            // not to the action URL itself (which has no component and renders a blank page).
            expect(response.headers.get('Location')).toBe('https://example.com/order-lookup');
        });

        it('should fall back to request.url for action routes when Referer is cross-origin', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const mockAccessToken = buildMockAccessToken({ exp: now + 1800 });
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'guest-refresh-token', 'cc-at': mockAccessToken });

            const request = new Request('https://example.com/action/order-lookup-request-code', {
                method: 'POST',
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                    // Attacker-controlled cross-origin Referer must not be trusted as a redirect target.
                    Referer: 'https://evil.example/phish',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));

            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            // Cross-origin Referer: fall back to request.url rather than redirecting off-site
            expect(response.headers.get('Location')).toBe('https://example.com/action/order-lookup-request-code');
        });

        it('should return 405 without the fix: replaying a POST via 307 against a page route with no action', async () => {
            // Regression guard for the original bug: confirms the fix's redirect target
            // (a page route) genuinely has no action export, so a 307 there would 405 —
            // proving 303 (forcing GET) is necessary, not just cosmetic.
            const orderLookupIndexModule = await import('../routes/_app.order-lookup._index');
            expect(orderLookupIndexModule).not.toHaveProperty('action');
        });

        it('should fall back to request.url for action routes when Referer is absent', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const now = Math.floor(Date.now() / 1000);
            const mockAccessToken = buildMockAccessToken({ exp: now + 1800 });
            mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'guest-refresh-token', 'cc-at': mockAccessToken });

            const request = new Request('https://example.com/action/order-lookup-request-code', {
                method: 'POST',
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                    // No Referer header
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));

            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            // No Referer: fall back to request.url
            expect(response.headers.get('Location')).toBe('https://example.com/action/order-lookup-request-code');
        });

        it('should clear stale error before recovery refresh', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            // Create valid JWT with expiry
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = buildMockAccessToken({ exp });

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: `cc-nx-g=guest-refresh-token; cc-at=${mockAccessToken}`,
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            let authStorageRef: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]> | undefined;
            const originalSet = context.set.bind(context);
            vi.spyOn(context, 'set').mockImplementation((key, value) => {
                if (key === authStorageContext && value instanceof Map) {
                    authStorageRef = value;
                }
                return originalSet(key, value);
            });

            const next = vi.fn().mockImplementation(() => {
                authStorageRef?.set('error', 'stale-error');
                throw createAuthTokenInvalidError();
            });

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            expect(mockAuth.refreshToken).toHaveBeenCalledTimes(1);
        });

        describe('two-stage recovery guard', () => {
            const run = async (
                guard: string | undefined,
                opts: {
                    next?: (
                        getStorage: () =>
                            | Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>
                            | undefined,
                        context: RouterContextProvider
                    ) => unknown;
                    url?: string;
                    method?: string;
                    headers?: Record<string, string>;
                } = {}
            ) => {
                let authStorageRef: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]> | undefined;
                mockParseAllCookies.mockReturnValue(guard ? { 'cc-auth-recover': guard } : {});
                mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));
                mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));

                const request = new Request(opts.url ?? 'https://example.com/test', {
                    method: opts.method,
                    headers: { ...(guard ? { Cookie: `cc-auth-recover=${guard}` } : {}), ...opts.headers },
                });
                const context = new RouterContextProvider();
                const originalGet = context.get.bind(context);
                vi.spyOn(context, 'get').mockImplementation((key) => {
                    if (key === performanceTimerContext) return mockPerformanceTimer;
                    if (key === appConfigContext) return mockConfig;
                    return originalGet(key);
                });
                const originalSet = context.set.bind(context);
                vi.spyOn(context, 'set').mockImplementation((key, value) => {
                    if (key === authStorageContext && value instanceof Map) authStorageRef = value;
                    return originalSet(key, value);
                });
                // One serialize mock per cookie name so assertions can tell the guard apart from session cookies.
                const serializeByCookie = new Map<string, ReturnType<typeof vi.fn>>();
                mockCreateCookie.mockImplementation(((name: string) => {
                    if (!serializeByCookie.has(name)) {
                        serializeByCookie.set(name, vi.fn().mockResolvedValue(`Set-Cookie: ${name}=mock`));
                    }
                    return { serialize: serializeByCookie.get(name) };
                }) as never);
                const callsFor = (name: string) => serializeByCookie.get(name)?.mock.calls ?? [];
                const isDelete = (call: unknown[]) =>
                    call[0] === '' && (call[1] as { expires?: unknown } | undefined)?.expires instanceof Date;
                const next = vi
                    .fn()
                    .mockImplementation(
                        opts.next
                            ? () => opts.next?.(() => authStorageRef, context)
                            : () => Promise.reject(createAuthTokenInvalidError())
                    );
                const result = await Promise.resolve(
                    authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next)
                ).then(
                    (response): { response?: Response; error?: unknown } => ({ response: response as Response }),
                    (error: unknown): { response?: Response; error?: unknown } => ({ error })
                );
                const guardCalls = callsFor('cc-auth-recover');
                const guardWriteCalls = guardCalls.filter((call) => !isDelete(call));
                const guardWrites = guardWriteCalls.map((call) => call[0]);
                const guardWriteOptions = guardWriteCalls.map(
                    (call) => call[1] as { maxAge?: number; httpOnly?: boolean }
                );
                const clearedGuard = guardCalls.some(isDelete);
                const deletedCookies = [...serializeByCookie.keys()].filter(
                    (name) => name !== 'cc-auth-recover' && callsFor(name).some(isDelete)
                );
                return { ...result, guardWrites, guardWriteOptions, clearedGuard, deletedCookies, context };
            };

            const registeredTokenRejected =
                (api?: string) =>
                (
                    getStorage: () => Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]> | undefined,
                    context: RouterContextProvider
                ) => {
                    getStorage()?.set('userType', 'registered');
                    if (api) context.set(authTokenInvalidApiContext, api);
                    throw createAuthTokenInvalidError();
                };

            it('stage 0: refreshes, redirects and sets guard 1', async () => {
                const { response, guardWrites, clearedGuard } = await run(undefined);
                expect(response?.status).toBe(307);
                expect(response?.headers.get('Location')).toBe('https://example.com/test');
                expect(response?.headers.get('Cache-Control')).toBe('no-store');
                expect(guardWrites).toEqual(['1']);
                expect(clearedGuard).toBe(false);
                // Initial token setup plus the recovery refresh.
                expect(mockAuth.refreshToken.mock.calls.length + mockAuth.loginAsGuest.mock.calls.length).toBe(2);
            });

            it.each([
                undefined,
                'https://evil.example/p/product',
                'https://example.com/shop/resource/basket-refresh',
                'https://example.com/another-app/p/product',
            ])('keeps successful refresh recovery inside the deployment with fallback Referer %s', async (referer) => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                try {
                    const { response } = await run(undefined, {
                        url: 'https://example.com/shop/en-US/resource/basket-refresh.data',
                        headers: referer ? { Referer: referer } : {},
                    });
                    expect(response?.headers.get('Location')).toBe('https://example.com/shop/');
                } finally {
                    vi.mocked(getBasePath).mockImplementation(realGetBasePath);
                }
            });
            it('stage 0: marks the rejected access token as superseded before the recovery refresh runs', async () => {
                let rejectedToken: unknown;
                let supersededDuringRefresh: readonly string[] = [];
                const { response } = await run(undefined, {
                    next: (getStorage, context) => {
                        rejectedToken = getStorage()?.get('accessToken');
                        const refreshed = getMockAuthResponse(getMockTokenResponse());
                        const recoveryRefresh = () => {
                            // Loaders still in flight with the rejected token 401 while this refresh runs.
                            supersededDuringRefresh = context.get(supersededCredentialsContext);
                            return Promise.resolve(refreshed);
                        };
                        mockAuth.refreshToken.mockImplementation(recoveryRefresh);
                        mockAuth.loginAsGuest.mockImplementation(recoveryRefresh);
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response?.status).toBe(307);
                expect(typeof rejectedToken).toBe('string');
                expect(supersededDuringRefresh).toEqual([
                    await fingerprintCredential(`Bearer ${String(rejectedToken)}`),
                ]);
            });

            it('stage 0: a registered shopper whose refresh and guest login both fail goes to login, not a 500', async () => {
                const { response, error, guardWrites, deletedCookies } = await run(undefined, {
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'registered');
                        mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
                        mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 409: Conflict'));
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(error).toBeUndefined();
                expect(response?.status).toBe(307);
                expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2Ftest&error=session_expired');
                expect(response?.headers.get('x-sfnext-auth-recovery')).toBe('1');
                expect(guardWrites).toEqual(['1']);
                // No usable token is left: every auth cookie (including the old usid) is cleared so /login starts clean.
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at', 'usid']));
            });

            it('stage 1: destroys the session without a refresh, redirects to the same URL and sets guard 2', async () => {
                const { response, guardWrites, clearedGuard, deletedCookies } = await run('1');
                expect(response?.status).toBe(307);
                expect(response?.headers.get('Location')).toBe('https://example.com/test');
                // Only the initial token setup ran; recovery does not retry the refresh.
                expect(mockAuth.refreshToken.mock.calls.length + mockAuth.loginAsGuest.mock.calls.length).toBe(1);
                expect(guardWrites).toEqual(['2']);
                // The session cookies are deleted, and the guard is never cleared (that would loop stages 0 and 1).
                expect(clearedGuard).toBe(false);
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at', 'cc-cv']));
                expect(response?.headers.get('x-sfnext-auth-recovery-guard')).toBe('1');
            });

            it.each(['1', '2'])('guard %s: a successful request clears the guard and reports the stage', async (g) => {
                const { response, guardWrites, clearedGuard } = await run(g, {
                    next: () => new Response('OK'),
                });
                expect(response?.status).toBe(200);
                expect(guardWrites).toEqual([]);
                expect(clearedGuard).toBe(true);
                expect(response?.headers.get('x-sfnext-auth-recovery-guard')).toBe(g);
            });

            it('stage 1: an action route with a same-origin Referer redirects back with 303', async () => {
                const { response, guardWrites } = await run('1', {
                    url: 'https://example.com/action/cart-add',
                    headers: { Referer: 'https://example.com/cart' },
                });
                expect(response?.status).toBe(303);
                expect(response?.headers.get('Location')).toBe('https://example.com/cart');
                expect(guardWrites).toEqual(['2']);
            });

            it('stage 1: the deferred token-invalid sentinel destroys the session and sets guard 2', async () => {
                const { response, guardWrites, clearedGuard, deletedCookies } = await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('error', AUTH_TOKEN_INVALID_ERROR);
                        return new Response('OK');
                    },
                });
                expect(response?.status).toBe(307);
                expect(guardWrites).toEqual(['2']);
                expect(clearedGuard).toBe(false);
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at']));
            });

            it('stage 1: a registered shopper is sent to the session_expired login and the session is destroyed', async () => {
                const { response, guardWrites, clearedGuard, deletedCookies } = await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'registered');
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response?.status).toBe(307);
                expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2Ftest&error=session_expired');
                expect(guardWrites).toEqual(['2']);
                expect(clearedGuard).toBe(false);
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at']));
            });

            it.each([
                ['a same-origin Referer', 'https://example.com/product/shirt?color=red'],
                ['a cross-origin Referer', 'https://evil.example/page'],
                ['no Referer', undefined],
            ])('stage 1: a registered shopper POSTing to an action gets a 303 to login at the root (%s)', async (_label, referer) => {
                const { response } = await run('1', {
                    url: 'https://example.com/action/add-to-cart',
                    method: 'POST',
                    headers: referer ? { Referer: referer } : {},
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'registered');
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response?.status).toBe(303);
                expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2F&error=session_expired');
            });

            it('stage 1: a guest is redirected back to the same URL without a login redirect', async () => {
                const { response } = await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'guest');
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response?.headers.get('Location')).toBe('https://example.com/test');
            });

            it('guard 2 with a session-expired refresh falls through to guest and clears the guard', async () => {
                const { response, clearedGuard, guardWrites } = await run('2', {
                    next: (getStorage) => {
                        getStorage()?.set('error', '__session_expired_redirect__');
                        return new Response('OK');
                    },
                });
                expect(response?.status).toBe(200);
                expect(guardWrites).toEqual([]);
                expect(clearedGuard).toBe(true);
            });

            it('ignores an unknown guard value and treats it as stage 0', async () => {
                const { response, guardWrites } = await run('planted');
                expect(response?.status).toBe(307);
                expect(guardWrites).toEqual(['1']);
                // Stage 0 behaviour: the recovery refresh ran (initial setup plus retry).
                expect(mockAuth.refreshToken.mock.calls.length + mockAuth.loginAsGuest.mock.calls.length).toBe(2);
            });

            it('stage 2: surfaces the error instead of redirecting again', async () => {
                const { response, error, guardWrites, clearedGuard, deletedCookies, context } = await run('2');
                expect(response).toBeUndefined();
                expect((error as Error).message).toBe('Access token is invalid or revoked');
                expect(guardWrites).toEqual([]);
                expect(clearedGuard).toBe(false);
                expect(deletedCookies).toEqual([]);
                // The error comes from this shopper's cookies, so it must not be cached for other shoppers.
                expect(context.get(shopperSpecificErrorContext)).toBe(true);
            });

            it('stage 0: flags the error as shopper-specific when the refresh and guest login both fail', async () => {
                const { response, error, context } = await run(undefined, {
                    next: () => {
                        mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
                        mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 503'));
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response).toBeUndefined();
                expect(error).toBeDefined();
                expect(context.get(shopperSpecificErrorContext)).toBe(true);
            });

            it('stage 0: a successful recovery does not flag a shopper-specific error', async () => {
                const { response, context } = await run(undefined);
                expect(response?.status).toBe(307);
                expect(context.get(shopperSpecificErrorContext)).toBe(false);
            });

            it('stage 0: the guard cookie expires after 30 seconds', async () => {
                const { guardWriteOptions } = await run(undefined);
                expect(guardWriteOptions).toEqual([expect.objectContaining({ maxAge: 30 })]);
            });

            describe('basket snapshot cookie', () => {
                // The recovery redirect replaces the response the basket middleware would expire its cookie on, and
                // BasketProvider prefers `__sfdc_basket`, so stage 1 must expire it or the new guest keeps the old cart.
                const basketCookies = (response?: Response) =>
                    (response?.headers.getSetCookie() ?? []).filter((value) => value.startsWith('__sfdc_basket='));
                const isExpired = (value: string) => /expires=Thu, 01 Jan 1970/i.test(value);

                it.each([
                    ['guest', 'guest'],
                    ['registered shopper', 'registered'],
                ] as const)('stage 1: expires the basket cookie for a %s', async (_label, userType) => {
                    const { response } = await run('1', {
                        next: (getStorage) => {
                            getStorage()?.set('userType', userType);
                            throw createAuthTokenInvalidError();
                        },
                    });
                    const cookies = basketCookies(response);
                    expect(cookies).toHaveLength(1);
                    expect(isExpired(cookies[0])).toBe(true);
                    expect(cookies[0]).toMatch(/^__sfdc_basket=;/);
                    // Same scope as the cookie the basket middleware writes, so the browser matches and removes it.
                    expect(cookies[0]).toContain('Path=/');
                    expect(cookies[0]).not.toMatch(/HttpOnly/i);
                });

                it('stage 1: expires the basket cookie when the deferred token-invalid sentinel triggers it', async () => {
                    const { response } = await run('1', {
                        next: (getStorage) => {
                            getStorage()?.set('error', AUTH_TOKEN_INVALID_ERROR);
                            return new Response('OK');
                        },
                    });
                    expect(basketCookies(response).map(isExpired)).toEqual([true]);
                });

                it('stage 0: keeps the basket cookie, the shopper keeps the same session', async () => {
                    const { response } = await run(undefined);
                    expect(basketCookies(response)).toEqual([]);
                });

                it('guard 2: the surfaced error does not touch the basket cookie', async () => {
                    const { response, error } = await run('2');
                    expect(error).toBeDefined();
                    expect(basketCookies(response)).toEqual([]);
                });

                it('a request that completes without recovery does not touch the basket cookie', async () => {
                    const { response } = await run('1', { next: () => new Response('OK') });
                    expect(basketCookies(response)).toEqual([]);
                });
            });

            it('stage 1: marks the redirect as session-cleared', async () => {
                const { response } = await run('1');
                expect(response?.headers.get('x-sfnext-auth-recovery')).toBe('session-cleared');
            });

            it('stage 1: a guest session is destroyed without a SLAS logout', async () => {
                const { guardWrites, deletedCookies } = await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'guest');
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(guardWrites).toEqual(['2']);
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at']));
                expect(mockAuth.logout).not.toHaveBeenCalled();
            });

            it('stage 1: revokes a registered session with SLAS logout before destroying it', async () => {
                // The mock JWT's `exp` derives from Date.now(); freeze it so the token minted by `run()` and the
                // expected token below cannot straddle a second boundary.
                vi.useFakeTimers({ toFake: ['Date'] });
                try {
                    const { response } = await run('1', { next: registeredTokenRejected() });
                    const tokens = getMockTokenResponse();
                    expect(mockAuth.logout).toHaveBeenCalledWith({
                        accessToken: tokens.access_token,
                        refreshToken: tokens.refresh_token,
                    });
                    expect(response?.headers.get('x-sfnext-auth-recovery')).toBe('session-cleared');
                } finally {
                    vi.useRealTimers();
                }
            });

            it('stage 1: a failed SLAS logout still destroys the session and redirects to login', async () => {
                mockAuth.logout.mockRejectedValueOnce(
                    new Error(
                        'API Error 401: Unauthorized (GET https://slas.example/oauth2/logout?refresh_token=secret-rt)'
                    )
                );
                const { response, guardWrites, deletedCookies } = await run('1', { next: registeredTokenRejected() });
                expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2Ftest&error=session_expired');
                expect(guardWrites).toEqual(['2']);
                expect(deletedCookies).toEqual(expect.arrayContaining(['cc-nx', 'cc-at']));
                const logoutWarn = mockLogger.warn.mock.calls.find(
                    ([message]) =>
                        message === 'Auth: SLAS logout failed during recovery, continuing with session cleanup'
                );
                expect(logoutWarn).toBeDefined();
                // The logout URL carries the refresh token: the log must never include the error or its message.
                expect(JSON.stringify(logoutWarn)).not.toMatch(/refresh_token|secret-rt/);
            });

            it('stage 1: writes one audit log after the destroy with the failing API, the logout result and no identifiers', async () => {
                await run('1', { next: registeredTokenRejected('checkout/shopper-baskets/v2') });
                const audits = mockLogger.warn.mock.calls.filter(([message]) => message === 'Auth audit');
                expect(audits).toEqual([
                    [
                        'Auth audit',
                        {
                            category: 'auth-audit',
                            actor: 'registered-shopper',
                            action: 'token-recovery-session-destroy',
                            target: 'authenticated-session',
                            timestamp: expect.any(String),
                            outcome: 'session-destroyed',
                            reason: 'token-rejected-after-refresh',
                            logout: 'revoked',
                            api: 'checkout/shopper-baskets/v2',
                        },
                    ],
                ]);
                // Written after the destroy, so the outcome it reports has happened.
                const auditOrder =
                    mockLogger.warn.mock.invocationCallOrder[
                        mockLogger.warn.mock.calls.findIndex(([message]) => message === 'Auth audit')
                    ];
                expect(mockAuth.logout.mock.invocationCallOrder[0]).toBeLessThan(auditOrder);
            });

            it.each([
                ['a registered session whose SLAS logout fails', 'registered', true, 'failed'],
                ['a guest session, which has nothing to revoke', 'guest', false, 'skipped'],
            ] as const)('stage 1: the audit log records logout "%s"', async (_label, userType, logoutFails, expected) => {
                if (logoutFails) mockAuth.logout.mockRejectedValueOnce(new Error('SLAS down'));
                await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('userType', userType);
                        throw createAuthTokenInvalidError();
                    },
                });
                const audit = mockLogger.warn.mock.calls.find(([message]) => message === 'Auth audit');
                expect(audit?.[1]).toEqual(expect.objectContaining({ outcome: 'session-destroyed', logout: expected }));
                expect(JSON.stringify(audit)).not.toMatch(/usid|customerId|access_token|refresh_token/);
            });

            it('stage 1: handles the 401 once when the API client also sets the error sentinel', async () => {
                // The real SCAPI client sets the sentinel AND throws. Stage 1 must not re-run recovery from the
                // deferred-sentinel check afterwards: that would log out, audit and redirect a second time.
                const { response, guardWrites } = await run('1', {
                    next: (getStorage) => {
                        getStorage()?.set('userType', 'registered');
                        getStorage()?.set('error', AUTH_TOKEN_INVALID_ERROR);
                        throw createAuthTokenInvalidError();
                    },
                });
                expect(response?.status).toBe(307);
                expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2Ftest&error=session_expired');
                expect(response?.headers.get('x-sfnext-auth-recovery')).toBe('session-cleared');
                expect(guardWrites).toEqual(['2']);
                expect(mockAuth.logout).toHaveBeenCalledTimes(1);
                expect(mockLogger.warn.mock.calls.filter(([message]) => message === 'Auth audit')).toHaveLength(1);
            });

            it('stage 1: strips the deployment base path from returnUrl and carries the path only', async () => {
                vi.mocked(getBasePath).mockReturnValue('/site-a');
                const { response } = await run('1', {
                    url: 'https://example.com/site-a/search?q=shirt',
                    next: registeredTokenRejected(),
                });
                const location = response?.headers.get('Location') ?? '';
                expect(new URL(location, 'https://example.com').searchParams.get('returnUrl')).toBe('/search');
            });

            it('stage 2: a deferred token-invalid sentinel surfaces the error without another redirect', async () => {
                const { response, error, guardWrites } = await run('2', {
                    next: (getStorage) => {
                        getStorage()?.set('error', AUTH_TOKEN_INVALID_ERROR);
                        return new Response('OK');
                    },
                });
                expect(response).toBeUndefined();
                expect(error).toBeDefined();
                expect(guardWrites).toEqual([]);
            });

            describe('registered refresh failure outside recovery (session-expired branch)', () => {
                const sessionExpired = (
                    getStorage: () => Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]> | undefined
                ) => {
                    getStorage()?.set('error', '__session_expired_redirect__');
                    return new Response('OK');
                };

                it('redirects a document request to login with 307', async () => {
                    const { response, guardWrites } = await run(undefined, { next: sessionExpired });
                    expect(response?.status).toBe(307);
                    expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2Ftest&error=session_expired');
                    expect(guardWrites).toEqual(['1']);
                });

                it.each([
                    ['a same-origin Referer', 'https://example.com/product/shirt?color=red'],
                    ['a cross-origin Referer', 'https://evil.example/page'],
                    ['no Referer', undefined],
                ])('an action POST gets a 303 to login at the root, never replaying the POST (%s)', async (_label, referer) => {
                    const { response } = await run(undefined, {
                        url: 'https://example.com/action/add-to-cart',
                        method: 'POST',
                        headers: referer ? { Referer: referer } : {},
                        next: sessionExpired,
                    });
                    expect(response?.status).toBe(303);
                    expect(response?.headers.get('Location')).toBe('/login?returnUrl=%2F&error=session_expired');
                });

                it('guard 1: falls back to guest instead of redirecting again', async () => {
                    const { response, clearedGuard } = await run('1', { next: sessionExpired });
                    expect(response?.status).toBe(200);
                    expect(clearedGuard).toBe(true);
                });
            });
        });

        it('should recover when authStorage error sentinel is set after next()', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            let authStorageRef: Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]> | undefined;

            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const originalSet = context.set.bind(context);
            vi.spyOn(context, 'set').mockImplementation((key, value) => {
                if (key === authStorageContext && value instanceof Map) {
                    authStorageRef = value;
                }
                return originalSet(key, value);
            });

            const next = vi.fn().mockImplementation(() => {
                authStorageRef?.set('error', AUTH_TOKEN_INVALID_ERROR);
                return new Response('OK');
            });

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            expect(mockAuth.loginAsGuest).toHaveBeenCalled();
        });

        it('should clear the guard cookie and set recovery guard header after redirect', async () => {
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockParseAllCookies.mockReturnValue({
                'cc-auth-recover': '1',
            });

            const request = new Request('https://example.com/test', {
                headers: {
                    Cookie: 'cc-auth-recover=1',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({
                serialize: mockSerialize,
            });

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.headers.get('x-sfnext-auth-recovery-guard')).toBe('1');
            const deleteCalls = mockSerialize.mock.calls.filter(
                (call) => call[0] === '' && call[1]?.expires instanceof Date
            );
            expect(deleteCalls.length).toBeGreaterThan(0);
        });

        it.each([
            {
                userType: 'guest' as const,
                refreshTokenCookie: 'cc-nx-g',
                isb: `uido:slas::upn:Guest::uidn:Guest User::gcid:token-guest-id::chid:${mockSiteObject.id}`,
                sub: 'cc-slas::zzrf_001::scid:scid-123::usid:token-usid-guest',
                expectedCustomerId: 'token-guest-id',
                expectedUsid: 'token-usid-guest',
            },
            {
                userType: 'registered' as const,
                refreshTokenCookie: 'cc-nx',
                isb: `uido:ecom::upn:user@example.com::uidn:Test User::gcid:guest-id::rcid:registered-id::chid:${mockSiteObject.id}`,
                sub: 'cc-slas::zzrf_001::scid:scid-456::usid:token-usid-registered',
                expectedCustomerId: 'registered-id',
                expectedUsid: 'token-usid-registered',
            },
        ])('should derive customerId and usid from JWT claims for $userType user without any usid/customerId cookies', async ({
            refreshTokenCookie,
            isb,
            sub,
            expectedCustomerId,
            expectedUsid,
        }) => {
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, isb, sub }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                [refreshTokenCookie]: 'refresh-token',
                'cc-at': mockAccessToken,
            });

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            expect(storage.get('customerId')).toBe(expectedCustomerId);
            expect(storage.get('usid')).toBe(expectedUsid);
        });

        it('should ignore an existing customerId cookie and not emit a deletion for it', async () => {
            // The customerId cookie is no longer set or actively cleared by the middleware.
            // Browsers that still hold one will let it expire naturally. The middleware must
            // not be triggered into the response-write path solely because the cookie is present.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const isb = `uido:slas::upn:Guest::uidn:Guest User::gcid:fresh-id::chid:${mockSiteObject.id}`;
            const sub = 'cc-slas::zzrf_001::scid:scid-x::usid:fresh-usid';
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, isb, sub }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                usid: 'fresh-usid',
                customerId: 'stale-customer-id',
            });

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // JWT-derived values still land in storage; cookie value is ignored
            expect(storage.get('customerId')).toBe('fresh-id');
            expect(storage.get('usid')).toBe('fresh-usid');

            // No Set-Cookie should be emitted in this hot path: storage was not marked updated
            // (no token refresh, no tracking-consent mismatch, usid cookie already present).
            expect(mockSerialize).not.toHaveBeenCalled();
        });

        it('should refresh the usid cookie when its value drifts from the JWT', async () => {
            // Defensive: if a browser somehow ends up with a stale `usid` cookie that no
            // longer matches the JWT-derived value, the response section must run and
            // overwrite the cookie so the value forwarded to ECOM stays in sync.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const isb = `uido:slas::upn:Guest::uidn:Guest User::gcid:gcid-x::chid:${mockSiteObject.id}`;
            const sub = 'cc-slas::zzrf_001::scid:scid-x::usid:fresh-usid';
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, isb, sub }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                usid: 'stale-usid',
            });

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // JWT value wins, and the cookie is rewritten to match
            expect(storage.get('usid')).toBe('fresh-usid');
            expect(mockSerialize).toHaveBeenCalledWith('fresh-usid', expect.any(Object));
        });

        it('should write the usid cookie with refresh-token expiry when storage is updated', async () => {
            // Cold-start guest login → updateStorageAndCache sets isUpdated. The middleware must
            // emit a Set-Cookie for `usid` so hybrid storefronts can forward it to ECOM.
            mockParseAllCookies.mockReturnValue({});

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // The middleware should have asked the cookie helper to namespace `usid`
            expect(mockgetCookieNameWithSiteId).toHaveBeenCalledWith('usid', context);
            // And serialize the JWT-derived usid value
            expect(mockSerialize).toHaveBeenCalledWith(mockTokenResponse.usid, expect.any(Object));
        });

        it('should route through recovery when JWT isb claim is missing the customer ID', async () => {
            // SLAS guarantees gcid/rcid in the isb claim. A decoded-but-missing-claim token
            // is a critical token-integrity failure: the middleware must route through
            // handleAuthTokenInvalidation so the user gets a clean redirect with fresh
            // cookies rather than being trapped in a 500 loop on the malformed cookie.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const sub = 'cc-slas::zzrf_001::scid:scid-x::usid:fresh-usid';
            // Token is valid but missing the `isb` claim.
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, sub }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            // Recovery path needs a working refresh+login flow. Both return a valid token.
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            // Use originalGet as fallback so handleAuthTokenInvalidation can read the
            // contexts the middleware sets via context.set(authContext, ...).
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            // Recovery emits a 307 redirect with the recovery marker header
            expect(response.status).toBe(307);
            expect(response.headers.get('Location')).toBe('https://example.com/test');
            expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Auth: SLAS access token isb claim is missing the customer ID (gcid/rcid)'
            );
        });

        describe('registered session expired: login redirect', () => {
            // `invalidation` reaches handleAuthTokenInvalidation (corrupt access token); `sentinel` reaches the
            // post-refresh branch (cold start with only a dead refresh token).
            type Via = 'invalidation' | 'sentinel';
            const via: Via[] = ['invalidation', 'sentinel'];

            async function expire(path: string, method: string, mode: Via, referer?: string): Promise<Response> {
                // A registered access token that the handler later reports as rejected (401), so the
                // middleware recovers; the registered refresh then fails.
                mockParseAllCookies.mockReturnValue(
                    mode === 'invalidation'
                        ? {
                              'cc-nx': 'expired-registered-refresh-token',
                              'cc-at': buildMockAccessToken({ rcid: 'reg-cust-1' }),
                          }
                        : { 'cc-nx': 'expired-registered-refresh-token' }
                );
                mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
                mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));

                const request = new Request(`https://example.com${path}`, {
                    method,
                    headers: referer ? { Referer: referer } : {},
                });
                const context = new RouterContextProvider();
                const originalGet = context.get.bind(context);
                vi.spyOn(context, 'get').mockImplementation((key) => {
                    if (key === performanceTimerContext) return mockPerformanceTimer;
                    if (key === appConfigContext) return mockConfig;
                    return originalGet(key);
                });
                mockCreateCookie.mockReturnValue({ serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value') });

                return (await authMiddleware(
                    { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                    () => {
                        if (mode === 'invalidation')
                            context.get(authStorageContext).set('error', AUTH_TOKEN_INVALID_ERROR);
                        return Promise.resolve(new Response('OK'));
                    }
                )) as Response;
            }

            function returnUrlOf(response: Response): string | null {
                const location = response.headers.get('Location') ?? '';
                expect(location).toContain('error=session_expired');
                return new URL(location, 'https://example.com').searchParams.get('returnUrl');
            }

            it.each(via)('returns basket refresh recovery to the originating PDP (%s)', async (mode) => {
                const response = await expire(
                    '/RefArchGlobal/en-GB/resource/basket-refresh.data',
                    'GET',
                    mode,
                    'https://example.com/RefArchGlobal/en-GB/p/necklace?pid=sku'
                );
                expect(response.status).toBe(307);
                expect(returnUrlOf(response)).toBe('/RefArchGlobal/en-GB/p/necklace?pid=sku');
            });
            it.each([
                undefined,
                'https://other.example/p/product',
                'https://example.com/resource/basket-refresh',
                'https://example.com/en-US/resource/basket-refresh.data',
                'https://example.com/%2f%2fevil.example/',
            ])('falls back to a page for unsafe/missing refresh Referer %s', async (referer) => {
                const response = await expire('/resource/basket-refresh', 'GET', 'sentinel', referer);
                expect(returnUrlOf(response)).toBe('/');
            });
            it.each(via)('strips the deployment basename from the background login destination (%s)', async (mode) => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                try {
                    const response = await expire(
                        '/shop/en-US/resource/basket-refresh.data',
                        'GET',
                        mode,
                        'https://example.com/shop/en-US/p/necklace?pid=sku'
                    );
                    expect(returnUrlOf(response)).toBe('/en-US/p/necklace?pid=sku');
                } finally {
                    vi.mocked(getBasePath).mockImplementation(realGetBasePath);
                }
            });
            it.each(via)('returns a GET to the requested page with 307 (%s)', async (mode) => {
                const response = await expire('/en-US/checkout?step=2', 'GET', mode);
                expect(response.status).toBe(307);
                // Only the pathname is carried, as before.
                expect(returnUrlOf(response)).toBe('/en-US/checkout');
            });

            it.each(via)('returns a HEAD to the requested page with 307 (%s)', async (mode) => {
                const response = await expire('/en-US/checkout', 'HEAD', mode);
                expect(response.status).toBe(307);
                expect(returnUrlOf(response)).toBe('/en-US/checkout');
            });

            it.each(via)('omits the MRT base path from a GET returnUrl (%s)', async (mode) => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                try {
                    const response = await expire('/shop/en-US/checkout', 'GET', mode);
                    expect(returnUrlOf(response)).toBe('/en-US/checkout');
                    const root = await expire('/shop', 'GET', mode);
                    expect(returnUrlOf(root)).toBe('/');
                } finally {
                    vi.mocked(getBasePath).mockImplementation(realGetBasePath);
                }
            });

            it.each(
                via.flatMap((mode) => ['POST', 'PUT', 'PATCH', 'DELETE'].map((method) => [mode, method] as const))
            )('sends a %s %s to the root with 303 so the action URL is never a return target', async (mode, method) => {
                const response = await expire('/en-US/action/cart-item-add', method, mode);
                expect(response.status).toBe(303);
                expect(returnUrlOf(response)).toBe('/');
            });

            it.each(via)('sends a POST to a non-action URL to the root with 303 (%s)', async (mode) => {
                const response = await expire('/en-US/checkout', 'POST', mode);
                expect(response.status).toBe(303);
                expect(returnUrlOf(response)).toBe('/');
            });

            it.each(via)('keeps the base path out of a POST returnUrl (%s)', async (mode) => {
                vi.mocked(getBasePath).mockReturnValue('/shop');
                try {
                    const response = await expire('/shop/en-US/action/cart-item-add', 'POST', mode);
                    expect(response.status).toBe(303);
                    expect(returnUrlOf(response)).toBe('/');
                } finally {
                    vi.mocked(getBasePath).mockImplementation(realGetBasePath);
                }
            });

            it('marks both session-expiry redirects no-store and identifies auth recovery', async () => {
                const invalidation = await expire('/en-US/action/cart-item-add', 'POST', 'invalidation');
                expect(invalidation.headers.get('x-sfnext-auth-recovery')).toBe('1');
                expect(invalidation.headers.get('Cache-Control')).toBe('no-store');

                const sentinel = await expire('/en-US/action/cart-item-add', 'POST', 'sentinel');
                expect(sentinel.headers.get('x-sfnext-auth-recovery')).toBe('1');
                expect(sentinel.headers.get('Cache-Control')).toBe('no-store');
            });
        });

        it('should route through recovery when JWT sub claim is missing usid', async () => {
            // Same recovery semantics as the missing-isb case — the user must not be trapped.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const isb = `uido:slas::upn:Guest::uidn:Guest User::gcid:gcid-x::chid:${mockSiteObject.id}`;
            // Token is valid but missing the `sub` claim entirely.
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, isb }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
            });

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            expect(response.headers.get('Location')).toBe('https://example.com/test');
            expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Auth: SLAS access token sub claim is missing the usid segment'
            );
        });

        it('should skip the JWT integrity check when the access token was refreshed', async () => {
            // The original cc-at is BOTH expired (so retrieveAuthStorageData runs the
            // refresh path) AND malformed (no usid in `sub`). After refresh, the local
            // `claims` variable still points at the old malformed token, but the integrity
            // check must be gated on `authAction === 'tokenValid'` — refreshed tokens were
            // already validated inside updateAuthStorageDataByTokenResponse. Without the
            // gate, we'd trigger a redundant recovery cycle every request despite a fresh
            // valid session.
            const now = Math.floor(Date.now() / 1000);
            const expiredExp = now - 100;
            // Token is expired AND missing the usid segment in `sub`.
            const malformedExpiredAccessToken = `header.${btoa(
                JSON.stringify({
                    exp: expiredExp,
                    isb: `uido:slas::upn:Guest::uidn:Guest User::gcid:gcid-old::chid:${mockSiteObject.id}`,
                    sub: 'cc-slas::zzrf_001::scid:scid-x',
                })
            )}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': malformedExpiredAccessToken,
            });

            // Refresh returns a fresh, structurally valid token.
            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                    storage.forEach((v, k) => value.set(k, v));
                }
            });

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            // Normal flow: next() ran, no recovery redirect emitted.
            expect(next).toHaveBeenCalled();
            expect(response.status).toBe(200);
            expect(response.headers.get('x-sfnext-auth-recovery')).toBeNull();
            // Refresh path was exercised; integrity-check error log must NOT have fired.
            expect(mockAuth.refreshToken).toHaveBeenCalled();
            expect(mockLogger.error).not.toHaveBeenCalledWith(
                expect.stringContaining('SLAS access token sub claim is missing')
            );
            expect(mockLogger.error).not.toHaveBeenCalledWith(
                expect.stringContaining('SLAS access token isb claim is missing')
            );
        });

        it('should fall back to the usid cookie value when no access token is present', async () => {
            // Cold-start safety net: when there is no access token (so no JWT to derive usid
            // from), the existing `usid` cookie value is forwarded to SLAS via loginGuestUser
            // to preserve session continuity. Distinct from the JWT-malformed throw paths
            // above — those decode the token successfully but find missing claims.
            mockParseAllCookies.mockReturnValue({
                usid: 'usid-continuity-value',
            });

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // The middleware must have invoked guest login with the preserved usid for continuity
            expect(mockAuth.loginAsGuest).toHaveBeenCalledWith(
                expect.objectContaining({ usid: 'usid-continuity-value' })
            );
        });

        describe('guest login rejects the stored usid (SLAS 409)', () => {
            const apiError = (status: number) =>
                new ApiError({
                    status,
                    statusText: 'Error',
                    headers: new Headers(),
                    body: { type: 'Error', title: 'Error', detail: 'error' },
                    rawBody: '{}',
                    url: 'https://api.example.com/oauth2/token',
                    method: 'POST',
                });
            const runColdStart = async () => {
                const request = new Request('https://example.com/test');
                const context = new RouterContextProvider();
                const originalGet = context.get.bind(context);
                vi.spyOn(context, 'get').mockImplementation((key) => {
                    if (key === performanceTimerContext) return mockPerformanceTimer;
                    if (key === appConfigContext) return mockConfig;
                    return originalGet(key);
                });
                return (await authMiddleware(
                    { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                    vi.fn().mockResolvedValue(new Response('OK'))
                )) as Response;
            };

            it('starts a new guest session without the usid instead of failing', async () => {
                mockParseAllCookies.mockReturnValue({ 'cc-nx-g': 'dead-guest-refresh', usid: 'stale-usid' });
                mockAuth.refreshToken.mockRejectedValue(apiError(400));
                mockAuth.loginAsGuest
                    .mockRejectedValueOnce(apiError(409))
                    .mockResolvedValueOnce(getMockAuthResponse(getMockTokenResponse()));

                const response = await runColdStart();

                expect(response.status).toBe(200);
                expect(mockAuth.loginAsGuest).toHaveBeenCalledTimes(2);
                expect(mockAuth.loginAsGuest).toHaveBeenNthCalledWith(1, { usid: 'stale-usid' });
                expect(mockAuth.loginAsGuest).toHaveBeenNthCalledWith(2, { usid: undefined });
            });

            it.each([
                ['a non-409 error with a usid', { usid: 'stale-usid' }, 503],
                ['a 409 without a usid', {}, 409],
            ])('does not retry on %s', async (_label, cookies, status) => {
                mockParseAllCookies.mockReturnValue(cookies);
                mockAuth.loginAsGuest.mockRejectedValue(apiError(status));

                await runColdStart();

                expect(mockAuth.loginAsGuest).toHaveBeenCalledTimes(1);
            });
        });

        it('should redirect registered shopper to login when refresh token fails and no guard is set', async () => {
            // Cold-start with a registered refresh cookie but no valid access token.
            // Refresh fails (SLAS 400) → middleware must redirect to /login?...&error=session_expired
            // instead of silently falling through to guest login.
            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
            });

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/en-US/checkout', {
                headers: {
                    Cookie: 'cc-nx=registered-refresh-token',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const serializeCalls: Array<[string, unknown]> = [];
            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockImplementation((value, options) => {
                    serializeCalls.push([value, options]);
                    return Promise.resolve('Set-Cookie: mock=value');
                }),
            }));

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            const location = response.headers.get('Location');
            expect(location).toContain('/login');
            expect(location).toContain('error=session_expired');
            expect(location).toContain('returnUrl=');
            expect(location).toContain(encodeURIComponent('/en-US/checkout'));
            // Guard cookie must be set to prevent a redirect loop on the next request.
            expect(serializeCalls.some(([value]) => value === '1')).toBe(true);
        });

        it('should redirect registered shopper to login and clear auth cookies when refresh and guest login both fail', async () => {
            // The guest-login fallback failing (e.g. SLAS 409 for the old usid) must not overwrite the
            // session-expired sentinel and turn the login redirect into a 500.
            mockParseAllCookies.mockReturnValue({ 'cc-nx': 'registered-refresh-token' });
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 409: Conflict'));

            const request = new Request('https://example.com/en-US/checkout', {
                headers: { Cookie: 'cc-nx=registered-refresh-token' },
            });
            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            const deletedCookies = new Set<string>();
            mockCreateCookie.mockImplementation(((name: string) => ({
                serialize: vi.fn().mockImplementation((value: string, options?: { expires?: unknown }) => {
                    if (value === '' && options?.expires instanceof Date) deletedCookies.add(name);
                    return Promise.resolve(`Set-Cookie: ${name}=mock`);
                }),
            })) as never);

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            )) as Response;

            expect(response.status).toBe(307);
            expect(response.headers.get('Location')).toBe(
                `/login?returnUrl=${encodeURIComponent('/en-US/checkout')}&error=session_expired`
            );
            expect([...deletedCookies]).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at', 'usid']));
        });

        it('should not render the page when refresh and guest login both fail for a registered shopper', async () => {
            mockParseAllCookies.mockReturnValue({ 'cc-nx': 'registered-refresh-token' });
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 409: Conflict'));
            const request = new Request('https://example.com/en-US/checkout', {
                headers: { Cookie: 'cc-nx=registered-refresh-token' },
            });
            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(next).not.toHaveBeenCalled();
            expect(response.status).toBe(307);
        });

        it('should not run a second recovery when next() throws token-invalid after refresh and guest login both failed', async () => {
            mockParseAllCookies.mockReturnValue({ 'cc-nx': 'registered-refresh-token' });
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 409: Conflict'));
            const request = new Request('https://example.com/en-US/checkout', {
                headers: { Cookie: 'cc-nx=registered-refresh-token' },
            });
            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            const next = vi.fn().mockRejectedValue(createAuthTokenInvalidError());

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(next).not.toHaveBeenCalled();
            expect(mockAuth.loginAsGuest).toHaveBeenCalledTimes(1);
            expect(response.status).toBe(307);
        });

        it('should clear every auth cookie and not redirect when refresh and guest login both fail with the guard already set', async () => {
            // The guard blocks a second login redirect (loop breaker). The failed guest fallback leaves no usable
            // token, so the request must still clear all auth cookies; the next request then starts a clean guest.
            mockParseAllCookies.mockReturnValue({ 'cc-nx': 'registered-refresh-token', 'cc-auth-recover': '1' });
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockRejectedValue(new Error('SLAS 409: Conflict'));

            const request = new Request('https://example.com/en-US/checkout', {
                headers: { Cookie: 'cc-nx=registered-refresh-token; cc-auth-recover=1' },
            });
            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });
            const deletedCookies = new Set<string>();
            const writtenCookies = new Set<string>();
            mockCreateCookie.mockImplementation(((name: string) => ({
                serialize: vi.fn().mockImplementation((value: string, options?: { expires?: unknown }) => {
                    if (value === '' && options?.expires instanceof Date) deletedCookies.add(name);
                    else writtenCookies.add(name);
                    return Promise.resolve(`Set-Cookie: ${name}=mock`);
                }),
            })) as never);

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            )) as Response;

            // No second login redirect.
            expect(response.headers.get('Location')).toBeNull();
            expect(mockAuth.loginAsGuest).toHaveBeenCalledTimes(1);
            expect([...deletedCookies]).toEqual(expect.arrayContaining(['cc-nx', 'cc-nx-g', 'cc-at', 'usid']));
            // The guard is not renewed, so the next request is not trapped in a stage.
            expect(writtenCookies.has('cc-auth-recover')).toBe(false);

            // Next request: the browser now has no auth cookies, so a clean guest session starts.
            mockParseAllCookies.mockReturnValue({});
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));
            const nextContext = new RouterContextProvider();
            const nextOriginalGet = nextContext.get.bind(nextContext);
            vi.spyOn(nextContext, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return nextOriginalGet(key);
            });
            const nextRequest = new Request('https://example.com/en-US/checkout');
            const nextResponse = (await authMiddleware(
                { request: nextRequest, context: nextContext, params: {}, pattern: '/', url: new URL(nextRequest.url) },
                vi.fn().mockResolvedValue(new Response('OK'))
            )) as Response;
            expect(nextResponse.status).toBe(200);
            expect(mockAuth.loginAsGuest).toHaveBeenCalledTimes(2);
        });

        it('should fall through to guest login when registered refresh fails and guard is already set', async () => {
            // Same setup as above but with the recovery guard cookie already present.
            // The middleware must NOT redirect again - it falls through to the guest session
            // that was created by the fallback guest login.
            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
                'cc-auth-recover': '1',
            });

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            const request = new Request('https://example.com/en-US/checkout', {
                headers: {
                    Cookie: 'cc-nx=registered-refresh-token; cc-auth-recover=1',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                return originalGet(key);
            });

            const mockSerialize = vi.fn().mockResolvedValue('Set-Cookie: mock=value');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            // No redirect - falls through to the guest session.
            expect(response.status).toBe(200);
            expect(next).toHaveBeenCalled();
            expect(mockAuth.loginAsGuest).toHaveBeenCalled();
        });

        it('applies the MRT and site prefixes once during session-expired recovery', async () => {
            // Regression guard for the buildUrlFromContext call: a populated siteContext must
            // produce a prefixed login path (e.g. /RefArchGlobal/en-GB/login), not a bare
            // /login. This exercises the real buildUrlFromContext, so swapping it for a literal
            // '/login' would fail here.
            mockParseAllCookies.mockReturnValue({
                'cc-nx': 'registered-refresh-token',
            });

            const mockTokenResponse = getMockTokenResponse();
            mockAuth.refreshToken.mockRejectedValue(new Error('SLAS 400: invalid refresh token'));
            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            vi.mocked(getBasePath).mockReturnValue('/shop');
            const returnPath = `${getSitePrefix()}/checkout`;
            const requestPath = `/shop${returnPath}`;
            const request = new Request(`https://example.com${requestPath}`, {
                headers: {
                    Cookie: 'cc-nx=registered-refresh-token',
                },
            });

            const context = new RouterContextProvider();
            const originalGet = context.get.bind(context);
            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) return mockConfig;
                // Populate site context so buildUrlFromContext applies the URL prefix instead
                // of returning the bare path.
                if (key === siteContext) {
                    return {
                        site: { id: mockSiteObject.id },
                        locale: { id: mockSiteObject.defaultLocale },
                    } as unknown as SiteContext;
                }
                return originalGet(key);
            });

            mockCreateCookie.mockImplementation(() => ({
                serialize: vi.fn().mockResolvedValue('Set-Cookie: mock=value'),
            }));

            const next = vi.fn().mockResolvedValue(new Response('OK'));

            const response = (await authMiddleware(
                { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                next
            )) as Response;

            expect(response.status).toBe(307);
            const location = response.headers.get('Location');
            // The login path itself carries the prefix - this is what buildUrlFromContext adds.
            expect(location?.startsWith(`/shop${getSitePrefix()}/login`)).toBe(true);
            expect(location).toContain('error=session_expired');
            expect(location).toContain(encodeURIComponent(returnPath));
            expect(location).not.toContain(encodeURIComponent(requestPath));
        });

        it('should serialize dw_dnt cookie with httpOnly:false for client-side consent banner', async () => {
            // W-23424582: The tracking-consent banner must read `dw_dnt` in the browser.
            // This test verifies getCookieConfig is called with httpOnly:false when creating
            // and serializing the tracking consent cookie.
            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const sub = 'cc-slas::zzrf_001::scid:scid-x::usid:fresh-usid';
            const isb = 'gcid:gcid-x';
            // Token with dnt=true (TrackingConsent.Declined)
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, sub, isb, dnt: true }))}.signature`;

            mockParseAllCookies.mockReturnValue({
                'cc-nx-g': 'guest-refresh-token',
                'cc-at': mockAccessToken,
                dw_dnt: '1', // Tracking consent declined cookie
            });

            const request = new Request('https://example.com/test');
            const context = new RouterContextProvider();
            const storage = new Map<keyof AuthStorageData, AuthStorageData[keyof AuthStorageData]>();

            vi.spyOn(context, 'get').mockImplementation((key) => {
                if (key === performanceTimerContext) return mockPerformanceTimer;
                if (key === appConfigContext) {
                    // Enable tracking consent feature
                    return {
                        ...mockConfig,
                        engagement: {
                            ...mockConfig.engagement,
                            analytics: {
                                ...mockConfig.engagement.analytics,
                                trackingConsent: {
                                    enabled: true,
                                    defaultTrackingConsent: TrackingConsent.Accepted,
                                },
                            },
                        },
                    };
                }
                return storage;
            });

            vi.spyOn(context, 'set').mockImplementation((_key, value) => {
                if (typeof value === 'object' && value instanceof Map) {
                    value.forEach((v, k) => storage.set(k, v));
                }
            });

            // Track all getCookieConfig calls
            mockGetCookieConfig.mockClear();

            const mockSerialize = vi.fn().mockResolvedValue('mock-cookie');
            mockCreateCookie.mockReturnValue({ serialize: mockSerialize });

            const mockResponse = new Response('OK');
            const next = vi.fn().mockResolvedValue(mockResponse);

            await authMiddleware({ request, context, params: {}, pattern: '/', url: new URL(request.url) }, next);

            // Verify getCookieConfig was called with httpOnly:false for the tracking consent cookie
            // (both at create-time and serialize-time)
            const trackingConsentConfigCalls = mockGetCookieConfig.mock.calls.filter(
                (call: [{ httpOnly?: boolean }?, ...unknown[]]) => call[0]?.httpOnly === false
            );
            expect(trackingConsentConfigCalls.length).toBeGreaterThan(0);
        });

        it('should emit dw_dnt Set-Cookie header WITHOUT HttpOnly attribute', async () => {
            // W-23424582: Real serialization test — verifies the actual Set-Cookie header
            // lacks HttpOnly. Uses unmocked createCookie/serialize to exercise real path.
            // Positive control: access token cookie DOES have HttpOnly.

            // Temporarily unmock cookie-utils to use real implementation
            vi.doUnmock('@/lib/cookie-utils.server');
            const realCookieUtils = await import('@/lib/cookie-utils.server');

            const now = Math.floor(Date.now() / 1000);
            const exp = now + 1800;
            const sub = 'cc-slas::zzrf_001::scid:scid-x::usid:fresh-usid';
            const isb = 'gcid:gcid-x';
            const mockAccessToken = `header.${btoa(JSON.stringify({ exp, sub, isb, dnt: true }))}.signature`;

            const testContext = new RouterContextProvider();
            const siteId = 'RefArch';

            vi.spyOn(testContext, 'get').mockImplementation((key) => {
                if (key === siteContext) {
                    return { site: { id: siteId }, locale: { id: 'en-US' } };
                }
                if (key === appConfigContext) {
                    return mockConfig;
                }
                return undefined;
            });

            // Test 1: dw_dnt cookie serialized with httpOnly:false
            const trackingConsentCookie = realCookieUtils.createCookie<string>(
                'dw_dnt',
                realCookieUtils.getCookieConfig({ httpOnly: false }, testContext),
                testContext
            );
            const trackingConsentHeader = await trackingConsentCookie.serialize('1');

            expect(trackingConsentHeader).toMatch(/^dw_dnt/);
            expect(trackingConsentHeader).not.toMatch(/HttpOnly/i);

            // Test 2 (positive control): access token cookie DOES have HttpOnly
            const accessTokenCookie = realCookieUtils.createCookie<string>(
                'cc-at',
                realCookieUtils.getCookieConfig({ httpOnly: true }, testContext),
                testContext
            );
            const accessTokenHeader = await accessTokenCookie.serialize(mockAccessToken);

            expect(accessTokenHeader).toMatch(/^cc-at/);
            expect(accessTokenHeader).toMatch(/HttpOnly/i);

            // Re-mock for subsequent tests
            vi.doMock('@/lib/cookie-utils.server', () => ({
                createCookie: vi.fn(),
                getCookieConfig: vi.fn((overrides = {}) => ({
                    httpOnly: false,
                    secure: true,
                    sameSite: 'lax' as const,
                    path: '/',
                    ...overrides,
                })),
                getCookieNameWithSiteId: vi.fn((name: string) => name),
                parseAllCookies: vi.fn(),
            }));
        });

        describe('authMiddleware request policy', () => {
            const runWithPolicy = async (policy: AuthRequestPolicy, cookies: Record<string, string>) => {
                vi.mocked(staticParseAllCookies).mockReturnValue(cookies);
                vi.mocked(staticGetCookieNameWithSiteId).mockImplementation((name: string) => name);
                const request = new Request('https://example.com/api/graphql', { method: 'POST' });
                const context = new RouterContextProvider();
                context.set(authRequestPolicyContext, policy);
                const originalGet = context.get.bind(context);
                vi.spyOn(context, 'get').mockImplementation((key) => {
                    if (key === performanceTimerContext) return mockPerformanceTimer;
                    if (key === appConfigContext) return structuredClone(mockConfig);
                    return originalGet(key);
                });
                const next = vi.fn().mockResolvedValue(new Response('OK'));
                const response = (await authMiddleware(
                    { request, context, params: {}, pattern: '/', url: new URL(request.url) },
                    next
                )) as Response;
                return { response, next, context };
            };

            test('passes an authenticated request through without reading cookies, refreshing or logging in', async () => {
                const { response, next } = await runWithPolicy({ authenticated: true }, { 'cc-nx-g': 'refresh' });

                expect(response.status).toBe(200);
                expect(next).toHaveBeenCalledOnce();
                expect(staticParseAllCookies).not.toHaveBeenCalled();
                expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                expect(mockAuth.refreshToken).not.toHaveBeenCalled();
            });

            test('answers a request without session cookies with the policy response instead of a guest login', async () => {
                const missingSession = vi.fn(() => new Response('no session', { status: 401 }));

                const { response, next } = await runWithPolicy({ missingSession }, {});

                expect(response.status).toBe(401);
                expect(missingSession).toHaveBeenCalledOnce();
                expect(next).not.toHaveBeenCalled();
                expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
            });

            test('does not consult missingSession when a session cookie is present', async () => {
                const missingSession = vi.fn(() => new Response('no session', { status: 401 }));
                const accessToken = buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) + 1800 });

                const { response, next } = await runWithPolicy({ missingSession }, { 'cc-at': accessToken });

                expect(response.status).toBe(200);
                expect(missingSession).not.toHaveBeenCalled();
                expect(next).toHaveBeenCalledOnce();
            });

            test('without a policy a request without session cookies bootstraps a guest session', async () => {
                mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(getMockTokenResponse()));

                const { next } = await runWithPolicy({}, {});

                expect(mockAuth.loginAsGuest).toHaveBeenCalled();
                expect(next).toHaveBeenCalledOnce();
            });

            // @sfdc-extension-block-start SFDC_EXT_AUTH_SESSIONS
            describe('behind the session guard', () => {
                const runGuarded = async (url: string, init: RequestInit, cookies: Record<string, string>) => {
                    vi.mocked(staticParseAllCookies).mockReturnValue(cookies);
                    vi.mocked(staticGetCookieNameWithSiteId).mockImplementation((name: string) => name);
                    const request = new Request(url, init);
                    const context = new RouterContextProvider();
                    const config = structuredClone(mockConfig);
                    config.security = { ...config.security, sessions: { guest: true, credentials: true } };
                    config.url = { ...config.url, excludeRoutes: ['/api/v1/sessions/**'] };
                    const originalGet = context.get.bind(context);
                    vi.spyOn(context, 'get').mockImplementation((key) => {
                        if (key === performanceTimerContext) return mockPerformanceTimer;
                        if (key === appConfigContext) return config;
                        return originalGet(key);
                    });
                    const downstream = vi.fn().mockResolvedValue(new Response('OK'));
                    const args = { request, context, params: {}, pattern: '/', url: new URL(request.url) };
                    const response = (await sessionGuardMiddleware(
                        args,
                        () => authMiddleware(args, downstream) as Promise<Response>
                    )) as Response;
                    return { response, downstream };
                };
                const json = { 'Content-Type': 'application/json' };

                test('a session API request neither reads cookies nor logs in', async () => {
                    const { response, downstream } = await runGuarded(
                        'https://example.com/api/v1/sessions',
                        { method: 'POST', headers: { ...json, Cookie: 'cc-nx-g=refresh' } },
                        { 'cc-nx-g': 'refresh' }
                    );

                    expect(response.status).toBe(200);
                    expect(downstream).toHaveBeenCalledOnce();
                    expect(staticParseAllCookies).not.toHaveBeenCalled();
                    expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                });

                test('a session API request ignores an Authorization header', async () => {
                    const { response, downstream } = await runGuarded(
                        'https://example.com/api/v1/sessions/login',
                        { method: 'POST', headers: { ...json, Authorization: 'Bearer garbage' } },
                        {}
                    );

                    expect(response.status).toBe(200);
                    expect(downstream).toHaveBeenCalledOnce();
                });
            });
            // @sfdc-extension-block-end SFDC_EXT_AUTH_SESSIONS

            // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
            describe('behind the GraphQL guard', () => {
                const runGuarded = async (
                    url: string,
                    init: RequestInit,
                    cookies: Record<string, string>,
                    allowCookieSessions = true
                ) => {
                    vi.mocked(staticParseAllCookies).mockReturnValue(cookies);
                    vi.mocked(staticGetCookieNameWithSiteId).mockImplementation((name: string) => name);
                    const request = new Request(url, init);
                    const context = new RouterContextProvider();
                    const config = structuredClone(mockConfig);
                    config.security = { ...config.security, graphql: { allowCookieSessions } };
                    config.url = { ...config.url, excludeRoutes: ['/api/graphql/**'] };
                    const originalGet = context.get.bind(context);
                    vi.spyOn(context, 'get').mockImplementation((key) => {
                        if (key === performanceTimerContext) return mockPerformanceTimer;
                        if (key === appConfigContext) return config;
                        return originalGet(key);
                    });
                    const downstream = vi.fn().mockResolvedValue(new Response('OK'));
                    const args = { request, context, params: {}, pattern: '/', url: new URL(request.url) };
                    const response = (await graphqlGuardMiddleware(
                        args,
                        () => authMiddleware(args, downstream) as Promise<Response>
                    )) as Response;
                    return { response, downstream };
                };
                test('a GraphQL bearer request does not touch cookies even when cookie sessions are allowed', async () => {
                    const token = buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) + 1800 });

                    const { response, downstream } = await runGuarded(
                        'https://example.com/api/graphql',
                        { method: 'POST', headers: { Authorization: `Bearer ${token}`, Cookie: 'cc-nx-g=refresh' } },
                        { 'cc-nx-g': 'refresh' }
                    );

                    expect(response.status).toBe(200);
                    expect(downstream).toHaveBeenCalledOnce();
                    expect(staticParseAllCookies).not.toHaveBeenCalled();
                    expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                });

                test('a GraphQL request without bearer token or session cookie gets 401, not a guest session', async () => {
                    const { response, downstream } = await runGuarded(
                        'https://example.com/api/graphql',
                        { method: 'POST' },
                        {}
                    );

                    expect(response.status).toBe(401);
                    expect(await response.json()).toEqual({ error: 'authentication_required' });
                    expect(downstream).not.toHaveBeenCalled();
                    expect(mockAuth.loginAsGuest).not.toHaveBeenCalled();
                });

                test.each([
                    ['cc-nx-g'],
                    ['cc-nx'],
                    ['cc-at'],
                ])('a GraphQL request with only the %s cookie reaches the cookie session flow', async (name) => {
                    const value =
                        name === 'cc-at'
                            ? buildMockAccessToken({ exp: Math.floor(Date.now() / 1000) + 1800 })
                            : 'refresh';

                    const { response } = await runGuarded(
                        'https://example.com/api/graphql',
                        { method: 'POST', headers: { Cookie: `${name}=${value}` } },
                        { [name]: value }
                    );

                    expect(response.status).not.toBe(401);
                });
            });
            // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        });
    });

    describe('clearInvalidSessionAndRestoreGuest', () => {
        it('should log info on successful guest session restore', async () => {
            const data = getMockAuthData();
            const { provider } = mockContext(data);
            const mockTokenResponse = getMockTokenResponse();

            mockAuth.loginAsGuest.mockResolvedValue(getMockAuthResponse(mockTokenResponse));

            await clearInvalidSessionAndRestoreGuest(provider);

            expect(mockLogger.info).toHaveBeenCalledWith('Auth: clearing invalid session and restoring guest');
            expect(mockLogger.info).toHaveBeenCalledWith('Auth: guest session restored successfully');
        });

        it('should log error on guest session restore failure', async () => {
            const data = getMockAuthData();
            const { provider } = mockContext(data);
            const mockError = new Error('Guest login failed');

            mockAuth.loginAsGuest.mockRejectedValue(mockError);

            await expect(clearInvalidSessionAndRestoreGuest(provider)).rejects.toThrow('Guest login failed');
            expect(mockLogger.info).toHaveBeenCalledWith('Auth: clearing invalid session and restoring guest');
            expect(mockLogger.error).toHaveBeenCalledWith('Auth: guest session restore failed', {
                error: mockError,
            });
        });
    });
});
