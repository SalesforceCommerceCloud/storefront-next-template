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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RouterContextProvider, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router';
import { authorizeIDP, loginIDPUser, handleSocialLoginLanding } from './social-login.server';
import { getAuth, updateAuth } from '@/middlewares/auth.server';
import { isTrackingConsentEnabled } from '@/middlewares/auth.utils';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { mergeBasket } from '@/lib/api/basket.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { TrackingConsent } from '@/types/tracking-consent';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { mockConfig } from '@/test-utils/config';
import { captureGuestWishlistSnapshot, mergeWishlist } from '@/lib/api/wishlist.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { sealSlasCode } from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';

vi.mock('@/extensions/graphql-transport-http/lib/oauth/fallback-code.server', () => ({
    sealSlasCode: vi.fn(() => Promise.resolve('bound-slas-code')),
}));
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

const { t } = getTranslation();

// Mock createApiClients to return mocked auth.social namespace
const mockAuthSocial = {
    getAuthorizationUrl: vi.fn(),
    exchangeCode: vi.fn(),
};

// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
vi.mock('@/extensions/store-locator/lib/store-selection.server', () => ({
    assertStoreSelectionLoginSession: vi.fn(),
    prepareStoreSelectionForLogin: vi.fn(() => Promise.resolve(false)),
    reconcileStoreAfterAuthentication: vi.fn(() => Promise.resolve()),
}));
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(() => ({
        auth: {
            social: mockAuthSocial,
        },
    })),
}));

vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ usid: 'session-usid', codeVerifier: 'stored-code-verifier', userType: 'registered' })),
    updateAuth: vi.fn(),
}));

vi.mock('@/middlewares/auth.utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/middlewares/auth.utils')>()),
    isTrackingConsentEnabled: vi.fn(() => false),
}));

vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: vi.fn(() => ({
        commerce: {
            api: {},
        },
    })),
}));

vi.mock('@/lib/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/utils')>()),
    getErrorMessage: vi.fn((err?: any) => (err && err.message) || 'An error occurred'),
    getBasePath: vi.fn(() => ''),
    isAbsoluteURL: vi.fn((url: string) => url.startsWith('http')),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://example.com'),
}));

const mockLogger = vi.hoisted(() => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
}));
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
vi.mock('@/extensions/graphql-transport-http/lib/oauth/client-registry.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/oauth/client-registry.server')>()),
    getOAuthSettings: vi.fn(() => ({
        enabled: false,
        fallbackCodeTtlSeconds: 60,
        cimd: { enabled: false, allowedHosts: [] },
        schemePrefixes: [],
        clients: [],
    })),
}));
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => mockLogger),
}));

const mockIsTrackingConsentEnabled = vi.mocked(isTrackingConsentEnabled);

/**
 * Creates a mock AuthResponse (token data with dwsid included).
 * This matches the SDK's new simplified API that extracts dwsid internally.
 */
function getMockAuthResponse(tokenResponse: Record<string, unknown>, dwsid?: string) {
    return {
        ...tokenResponse,
        dwsid,
    };
}

// @sfdc-extension-line SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';

describe('Social Login', () => {
    const mockContext = new RouterContextProvider() as unknown as ActionFunctionArgs['context'];
    const auth = {
        getAuth: vi.mocked(getAuth),
        updateAuth: vi.mocked(updateAuth),
    };
    const cfg = { getConfig: vi.mocked(getConfig) };

    beforeEach(() => {
        vi.clearAllMocks();
        // Reset mocks
        mockAuthSocial.getAuthorizationUrl.mockReset();
        mockAuthSocial.exchangeCode.mockReset();
        // default config
        cfg.getConfig.mockReturnValue({
            commerce: { api: { callback: '/callback' } },
        } as any);
        // default auth session
        auth.getAuth.mockReturnValue({ usid: 'session-usid', codeVerifier: 'stored-code-verifier' } as any);
        // default tracking consent disabled
        mockIsTrackingConsentEnabled.mockReturnValue(false);
    });

    afterEach(() => {
        delete (process as any).env.COMMERCE_API_SLAS_SECRET;
    });

    describe('authorizeIDP', () => {
        it('calls helper with correct args and updates session (public client)', async () => {
            const expectedUrl = 'https://slas/idp/auth-url';
            const expectedVerifier = 'code-verifier-123';
            mockAuthSocial.getAuthorizationUrl.mockResolvedValue({ url: expectedUrl, codeVerifier: expectedVerifier });

            const result = await authorizeIDP(mockContext, {
                hint: 'Google',
                redirectURI: 'https://example.com/social-callback',
            });

            // helper called with composed args
            expect(mockAuthSocial.getAuthorizationUrl).toHaveBeenCalledWith({
                hint: 'Google',
                redirectUri: 'https://example.com/social-callback',
                usid: 'session-usid',
            });

            // session updated with codeVerifier
            expect(auth.updateAuth).toHaveBeenCalledWith(mockContext, expect.any(Function));

            expect(result).toEqual({ success: true, redirectUrl: expectedUrl });
        });

        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        it('with an OAuth app challenge: forwards it, drops the session usid and writes no session', async () => {
            mockAuthSocial.getAuthorizationUrl.mockResolvedValue({ url: 'https://slas/idp', codeVerifier: '' });

            const result = await authorizeIDP(mockContext, {
                hint: 'Google',
                redirectURI: 'https://example.com/social-callback',
                codeChallenge: 'app-challenge',
            });

            expect(mockAuthSocial.getAuthorizationUrl).toHaveBeenCalledWith({
                hint: 'Google',
                redirectUri: 'https://example.com/social-callback',
                codeChallenge: 'app-challenge',
            });
            expect(auth.updateAuth).not.toHaveBeenCalled();
            expect(result).toEqual({ success: true, redirectUrl: 'https://slas/idp' });
        });

        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        it('returns error when redirectURI is missing', async () => {
            const result = await authorizeIDP(mockContext, { hint: 'Google' });

            expect(result).toEqual({
                success: false,
                error: 'redirectURI is required for social login authorization',
            });
            expect(mockAuthSocial.getAuthorizationUrl).not.toHaveBeenCalled();
        });

        it('passes an explicit redirectURI to the SDK', async () => {
            cfg.getConfig.mockReturnValue({
                commerce: { api: { callback: '/callback' } },
            } as any);
            mockAuthSocial.getAuthorizationUrl.mockResolvedValue({ url: 'x', codeVerifier: 'y' });

            const result = await authorizeIDP(mockContext, {
                hint: 'Apple',
                redirectURI: 'https://app.example/social-callback',
                usid: 'param-usid',
            });

            // Note: privateClient is now handled internally by createApiClients
            expect(mockAuthSocial.getAuthorizationUrl).toHaveBeenCalledWith({
                hint: 'Apple',
                redirectUri: 'https://app.example/social-callback',
                usid: 'param-usid',
            });

            expect(result.success).toBe(true);
        });

        it('handles errors and returns error message', async () => {
            const err = new Error('boom');
            mockAuthSocial.getAuthorizationUrl.mockRejectedValue(err);

            const result = await authorizeIDP(mockContext, {
                hint: 'Google',
                redirectURI: 'https://example.com/social-callback',
            });

            expect(result).toEqual({ success: false, error: 'boom' });
        });
    });

    describe('loginIDPUser', () => {
        it('calls helper with correct args (public client, no clientSecret)', async () => {
            mockAuthSocial.exchangeCode.mockResolvedValue(
                getMockAuthResponse({ accessToken: 'at', refreshToken: 'rt' }, 'social-dwsid')
            );

            const result = await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'session-usid',
            });

            // Single updateAuth call: tokens saved (which also wipes the code verifier from
            // storage) and userType derives from the JWT inside updateAuth — no follow-up call.
            expect(auth.updateAuth).toHaveBeenCalledTimes(1);
            expect(auth.updateAuth).toHaveBeenCalledWith(mockContext, expect.objectContaining({ accessToken: 'at' }));
            expect(result).toEqual({ success: true });
        });

        it('delegates code exchange to the SDK when a SLAS secret is configured', async () => {
            cfg.getConfig.mockReturnValue({
                commerce: { api: { callback: '/callback' } },
            } as any);
            (process as any).env.COMMERCE_API_SLAS_SECRET = 'super-secret';
            mockAuthSocial.exchangeCode.mockResolvedValue(getMockAuthResponse({ accessToken: 'at' }));

            await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
                usid: 'explicit-usid',
            });

            // Note: clientSecret is now handled internally by createApiClients
            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'explicit-usid',
            });
        });

        it('includes DNT value when feature is enabled and trackingConsent exists in auth context', async () => {
            auth.getAuth.mockReturnValue({
                usid: 'session-usid',
                codeVerifier: 'stored-code-verifier',
                trackingConsent: TrackingConsent.Declined, // Enum value representing 'do not track'
            } as any);
            mockIsTrackingConsentEnabled.mockReturnValue(true);
            mockAuthSocial.exchangeCode.mockResolvedValue(getMockAuthResponse({ accessToken: 'at' }));

            await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'session-usid',
                dnt: true, // Converted from TrackingConsent.Declined to boolean
            });
        });

        it('does not include DNT when feature is disabled', async () => {
            auth.getAuth.mockReturnValue({
                usid: 'session-usid',
                codeVerifier: 'stored-code-verifier',
                trackingConsent: TrackingConsent.Declined, // Enum value
            } as any);
            mockIsTrackingConsentEnabled.mockReturnValue(false);
            mockAuthSocial.exchangeCode.mockResolvedValue(getMockAuthResponse({ accessToken: 'at' }));

            await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'session-usid',
                // No dnt parameter when feature is disabled
            });
        });

        it('does not include DNT when it does not exist in auth context', async () => {
            auth.getAuth.mockReturnValue({
                usid: 'session-usid',
                codeVerifier: 'stored-code-verifier',
                // No trackingConsent property
            } as any);
            mockIsTrackingConsentEnabled.mockReturnValue(true);
            mockAuthSocial.exchangeCode.mockResolvedValue(getMockAuthResponse({ accessToken: 'at' }));

            await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'session-usid',
                // No dnt parameter when trackingConsent is not set
            });
        });

        it('uses DNT value false when trackingConsent is Accepted', async () => {
            auth.getAuth.mockReturnValue({
                usid: 'session-usid',
                codeVerifier: 'stored-code-verifier',
                trackingConsent: TrackingConsent.Accepted, // Enum value representing tracking accepted
            } as any);
            mockIsTrackingConsentEnabled.mockReturnValue(true);
            mockAuthSocial.exchangeCode.mockResolvedValue(getMockAuthResponse({ accessToken: 'at' }));

            await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith({
                code: 'auth-code',
                codeVerifier: 'stored-code-verifier',
                redirectUri: 'https://app.example/social-callback',
                usid: 'session-usid',
                dnt: false, // Converted from TrackingConsent.Accepted to boolean
            });
        });

        it('handles missing codeVerifier and returns failure', async () => {
            auth.getAuth.mockReturnValue({ usid: 'session-usid', codeVerifier: undefined } as any);

            const result = await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(result).toEqual({ success: false, error: expect.any(String) });
            expect(mockAuthSocial.exchangeCode).not.toHaveBeenCalled();
        });

        it('handles helper error and returns error message', async () => {
            mockAuthSocial.exchangeCode.mockRejectedValue(new Error('login failed'));

            const result = await loginIDPUser(mockContext, {
                code: 'auth-code',
                redirectURI: 'https://app.example/social-callback',
            });

            expect(result).toEqual({ success: false, error: 'login failed' });
        });
    });
});

vi.mock('@/lib/api/basket.server', () => ({
    mergeBasket: vi.fn(),
}));

vi.mock('@/lib/api/wishlist.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/api/wishlist.server')>()),
    captureGuestWishlistSnapshot: vi.fn().mockResolvedValue(null),
    mergeWishlist: vi.fn().mockResolvedValue({
        merged: 0,
        skipped: 0,
        failed: 0,
        mergedProductIds: [],
        skippedProductIds: [],
        failedProductIds: [],
    }),
}));

const mockMergeBasket = vi.mocked(mergeBasket);
const mockGetConfig = vi.mocked(getConfig);
const mockGetAuth = vi.mocked(getAuth);

describe('handleSocialLoginCallback', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthSocial.getAuthorizationUrl.mockReset();
        mockAuthSocial.exchangeCode.mockReset();
        mockAuthSocial.exchangeCode.mockResolvedValue(
            getMockAuthResponse({ accessToken: 'at', refreshToken: 'rt' }, 'social-callback-dwsid')
        );
        mockGetAuth.mockReturnValue({ usid: 'session-usid', codeVerifier: 'stored-code-verifier' } as any);

        // Default config mock
        mockGetConfig.mockReturnValue({
            commerce: {
                api: {
                    callback: '/callback',
                },
            },
            features: {
                socialLogin: {
                    enabled: true,
                    callbackUri: '/social-callback',
                    providers: [],
                },
            },
        } as any);
    });

    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    describe('OAuth app request', () => {
        const REDIRECT = 'com.acme.app://callback';
        const pending = `/api/v1/oauth/authorize?${new URLSearchParams({
            response_type: 'code',
            client_id: 'app',
            redirect_uri: REDIRECT,
            code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            code_challenge_method: 'S256',
            state: 'xyz',
        })}`;

        beforeEach(() => {
            vi.mocked(getOAuthSettings).mockReturnValue({
                enabled: true,
                fallbackCodeTtlSeconds: 60,
                cimd: { enabled: false, allowedHosts: [] },
                schemePrefixes: [],
                clients: [{ clientId: 'app', name: 'Acme', redirectUris: [REDIRECT], kind: 'app' }],
            });
        });

        it('hands a bound SLAS code to the app unredeemed, with state and iss', async () => {
            const response = await handleSocialLoginLanding({
                request: new Request(
                    `https://shop.example/social-callback?code=slas-code&usid=u1&redirectUrl=${encodeURIComponent(pending)}`
                ),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as any);

            const location = new URL(response.headers.get('Location') as string);
            expect(`${location.protocol}//${location.host}`).toBe(REDIRECT);
            expect(location.searchParams.get('code')).toBe('bound-slas-code');
            expect(sealSlasCode).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ redirectUri: REDIRECT }),
                'slas-code',
                'u1'
            );
            expect(location.searchParams.get('state')).toBe('xyz');
            expect(location.searchParams.get('iss')).toBe('https://example.com');
            expect(mockAuthSocial.exchangeCode).not.toHaveBeenCalled();
            expect(mockMergeBasket).not.toHaveBeenCalled();
        });

        it('does not redeem the code when the request no longer validates', async () => {
            vi.mocked(getOAuthSettings).mockReturnValue({
                enabled: true,
                fallbackCodeTtlSeconds: 60,
                cimd: { enabled: false, allowedHosts: [] },
                schemePrefixes: [],
                clients: [],
            });

            const response = await handleSocialLoginLanding({
                request: new Request(
                    `https://shop.example/social-callback?code=slas-code&redirectUrl=${encodeURIComponent(pending)}`
                ),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as any);

            expect(response.status).toBe(400);
            expect(mockAuthSocial.exchangeCode).not.toHaveBeenCalled();
        });
    });

    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    describe('Successful Login Flow', () => {
        it.each([
            ['/cart?coupon=20%25#summary', '/cart?coupon=20%25&wishlistMerge=success#summary'],
            ['/cart#summary?tab=items', '/cart?wishlistMerge=success#summary?tab=items'],
        ])('retains the social wishlist merge flag and cookie before the fragment for %s', async (target, expected) => {
            mockGetConfig.mockReturnValue({
                ...mockConfig,
                features: {
                    ...mockConfig.features,
                    socialLogin: {
                        ...mockConfig.features.socialLogin,
                        enabled: true,
                        callbackUri: '/social-callback',
                    },
                },
            });
            mockGetAuth.mockReturnValue({
                usid: 'session-usid',
                codeVerifier: 'stored-code-verifier',
                trackingConsent: TrackingConsent.Accepted,
            } as any);
            mockMergeBasket.mockResolvedValue(undefined);
            vi.mocked(captureGuestWishlistSnapshot).mockResolvedValueOnce({
                guestCustomerId: 'guest-customer',
                guestListId: 'guest-list',
                items: [{ productId: 'p1', quantity: 1, priority: 1, public: false }],
            });
            vi.mocked(mergeWishlist).mockResolvedValueOnce({
                merged: 1,
                skipped: 0,
                failed: 0,
                mergedProductIds: ['p1'],
                skippedProductIds: [],
                failedProductIds: [],
            });
            const context = {
                get: vi.fn((key) =>
                    key === siteContext
                        ? {
                              site: mockConfig.commerce.sites[1],
                              locale: mockConfig.commerce.sites[1].supportedLocales[0],
                              currency: 'USD',
                          }
                        : undefined
                ),
                set: vi.fn(),
            };
            const response = await handleSocialLoginLanding({
                request: new Request(
                    `https://storefront.example/social-callback?${new URLSearchParams({
                        code: 'test-code',
                        redirectUrl: target,
                    })}`
                ),
                params: {},
                context,
            } as unknown as LoaderFunctionArgs);

            expect(response.status).toBe(302);
            expect(response.headers.get('Location')).toBe(expected);
            const cookie = response.headers.get('Set-Cookie') ?? '';
            expect(decodeURIComponent(cookie)).toContain(
                'wishlist_merge_RefArch={"merged":1,"skipped":0,"failed":0,"mergedProductIds":["p1"]}'
            );
            expect(cookie.split('; ')).toEqual(expect.arrayContaining(['Path=/', 'Max-Age=60', 'SameSite=lax']));
        });

        it.each([
            'https://shop.example:443/social-callback',
            'https://SHOP.example:443/social-callback?channel=web%20shop',
        ])('preserves configured callback serialization for token exchange: %s', async (callbackUri) => {
            const config = mockGetConfig();
            mockGetConfig.mockReturnValue({
                ...config,
                features: { ...config.features, socialLogin: { ...config.features.socialLogin, callbackUri } },
            });
            mockMergeBasket.mockResolvedValue(undefined as any);
            await handleSocialLoginLanding({
                request: new Request('https://shop.example/social-callback?code=test-code'),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as any);
            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledWith(
                expect.objectContaining({ redirectUri: callbackUri })
            );
        });

        it.each([
            ['https://evil.example/phish', '/'],
            ['//attacker.example/phish', '/'],
            ['/\\attacker.example/phish', '/'],
            ['javascript:alert(1)', '/'],
            ['%2F%2Fevil.example', '/'],
            ['%252F%252Fevil.example', '/'],
            ['/.//evil.example', '/'],
            ['/bad%escape', '/bad%escape'],
            ['/caf%E9', '/caf%E9'],
            ['/c/50%-off?storeId=x', '/c/50%-off?storeId=x'],
            ['/cart', '/cart'],
            ['/cart?coupon=20%25#summary', '/cart?coupon=20%25#summary'],
            ['/%2F%2Fevil.example', '/%2F%2Fevil.example'],
        ])('validates social callback return %j', async (target, expected) => {
            mockMergeBasket.mockResolvedValue(undefined as any);
            const result = await handleSocialLoginLanding({
                request: new Request(
                    `https://storefront.example/social-callback?${new URLSearchParams({
                        code: 'test-code',
                        redirectUrl: target,
                    }).toString()}`
                ),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as any);
            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledOnce();
            expect(result.status).toBe(302);
            expect(result.headers.get('Location')).toBe(expected);
            expect(new URL(result.headers.get('Location') ?? '', 'https://storefront.example').origin).toBe(
                'https://storefront.example'
            );
        });
        it.each([
            'https://evil.example/phish',
            '/cart',
        ])('keeps wishlist merge redirects safe for %j', async (target) => {
            mockMergeBasket.mockResolvedValue(undefined as any);
            vi.mocked(captureGuestWishlistSnapshot).mockResolvedValueOnce({} as any);
            vi.mocked(mergeWishlist).mockResolvedValueOnce({ merged: 1, failed: 0 } as any);
            const result = await handleSocialLoginLanding({
                request: new Request(
                    `https://storefront.example/social-callback?${new URLSearchParams({
                        code: 'test-code',
                        redirectUrl: target,
                    }).toString()}`
                ),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as any);
            expect(result.status).toBe(302);
            expect(result.headers.get('Location')).toBe(
                target.startsWith('/cart') ? '/cart?wishlistMerge=success' : '/?wishlistMerge=success'
            );
            expect(new URL(result.headers.get('Location') ?? '', 'https://storefront.example').origin).toBe(
                'https://storefront.example'
            );
        });

        it.each([
            ['STORE_CHANGE_CONFIRMATION_REQUIRED', 409],
            ['STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', 503],
        ] as const)('throws a %s route response instead of displaying JSON after the IdP redirect', async (code, status) => {
            mockMergeBasket.mockRejectedValueOnce(new CommerceContextError(code, status));
            const completion = handleSocialLoginLanding({
                request: new Request('http://localhost/social-callback?code=consumed-code'),
                params: {},
                context: { get: vi.fn(), set: vi.fn() },
            } as unknown as LoaderFunctionArgs);
            await expect(completion).rejects.toBeInstanceOf(Response);
            const failure = await completion.catch((error: unknown) => error);
            if (!(failure instanceof Response)) throw new Error('Expected thrown route response');
            expect(failure.status).toBe(status);
            let retryUrl = '/login';
            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
            if (code === 'STORE_CHANGE_CONFIRMATION_REQUIRED')
                retryUrl = '/resource/store-change-status?format=document';
            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
            expect(await failure.json()).toMatchObject({
                code,
                recovery: { retryUrl, logoutAction: '/logout' },
            });
            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledOnce();
        });

        it('should handle successful login with code and usid', async () => {
            mockMergeBasket.mockResolvedValue({
                basketId: 'merged-basket-123',
                productItems: [{ productId: 'test-product' }],
            } as any);

            const mockRequest = new Request(
                'http://localhost:5173/social-callback?code=auth_code_123&usid=user_session_id'
            );
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledTimes(1);
            const loginCall = mockAuthSocial.exchangeCode.mock.calls[0]?.[0];
            expect(loginCall).toMatchObject({
                code: 'auth_code_123',
                codeVerifier: 'stored-code-verifier',
                usid: 'user_session_id',
                redirectUri: 'https://example.com/social-callback',
            });
            expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);
            expect(result).toBeInstanceOf(Response);
            expect(result.status).toBe(302);
            expect(result.headers.get('Location')).toBe('/');
        });

        it('should handle successful login without usid parameter', async () => {
            mockMergeBasket.mockResolvedValue({
                basketId: 'merged-basket-123',
            } as any);

            const mockRequest = new Request('http://localhost:5173/social-callback?code=auth_code_123');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalledTimes(1);
            const loginCall = mockAuthSocial.exchangeCode.mock.calls[0]?.[0];
            expect(loginCall).toMatchObject({
                code: 'auth_code_123',
                usid: 'session-usid',
                redirectUri: 'https://example.com/social-callback',
            });
            expect(result.status).toBe(302);
            expect(result.headers.get('Location')).toBe('/');
        });

        it('should handle basket merge errors gracefully and still redirect', async () => {
            mockMergeBasket.mockRejectedValue(new Error('Basket merge failed'));

            const mockRequest = new Request('http://localhost:5173/social-callback?code=auth_code_123');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(mockMergeBasket).toHaveBeenCalled();
            expect(mockLogger.error).toHaveBeenCalledWith('SocialLogin: basket merge failed', {
                error: expect.any(Error),
            });
            // Should still redirect to home despite basket merge failure
            expect(result.status).toBe(302);
            expect(result.headers.get('Location')).toBe('/');
        });

        it('should use config callbackUri for redirectURI construction', async () => {
            mockGetConfig.mockReturnValue({
                commerce: {
                    api: {},
                },
                features: {
                    socialLogin: {
                        enabled: true,
                        callbackUri: '/custom-callback',
                        providers: [],
                    },
                },
            } as any);

            mockMergeBasket.mockResolvedValue({ basketId: 'test' } as any);

            const mockRequest = new Request('http://localhost:5173/custom-callback?code=test');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            await handleSocialLoginLanding(args);

            const loginCall = mockAuthSocial.exchangeCode.mock.calls[0]?.[0];
            expect(loginCall).toMatchObject({
                code: 'test',
                usid: 'session-usid',
                redirectUri: 'https://example.com/custom-callback',
            });
        });
    });

    describe('Failed Login', () => {
        it('should redirect to login with error param on failed IDP login', async () => {
            mockAuthSocial.exchangeCode.mockRejectedValue(new Error('Invalid code'));

            const mockRequest = new Request('http://localhost:5173/social-callback?code=invalid_code');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(mockAuthSocial.exchangeCode).toHaveBeenCalled();
            expect(mockMergeBasket).not.toHaveBeenCalled();
            expect(result.status).toBe(302);
            // Should redirect with error in URL parameter
            const location = result.headers.get('Location');
            expect(location).toContain('/login?error=');
        });
    });

    describe('Error Handling', () => {
        it('should redirect to login with error param on error from social provider', async () => {
            const mockRequest = new Request('http://localhost:5173/social-callback?error=access_denied');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(result).toBeInstanceOf(Response);
            expect(result.status).toBe(302);
            // Should redirect with error in URL parameter
            const location = result.headers.get('Location');
            expect(location).toContain('/login?error=');
            expect(location).toBeTruthy();
            expect(decodeURIComponent(location as string)).toContain(t('socialCallback:socialError'));
        });

        it('should redirect to login with error param when no code or error provided', async () => {
            const mockRequest = new Request('http://localhost:5173/social-callback');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const args: LoaderFunctionArgs = {
                request: mockRequest,
                params: {},
                context: mockContext,
            } as any;

            const result = await handleSocialLoginLanding(args);

            expect(mockAuthSocial.exchangeCode).not.toHaveBeenCalled();
            expect(mockMergeBasket).not.toHaveBeenCalled();
            expect(result.status).toBe(302);
            // Should redirect with error in URL parameter
            const location = result.headers.get('Location');
            expect(location).toContain('/login?error=');
        });
    });
});
