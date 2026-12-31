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
import { createRoutesStub, type UNSAFE_DataWithResponseInit } from 'react-router';
import { createActionArgs, createLoaderArgs, ROUTE_PATTERN } from '@/lib/test-utils/loader-action-args';
import Login, { loader, action } from './_empty.login';
import type { Route } from './+types/_empty.login';
import { render, screen, waitFor, within } from '@testing-library/react';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { AuthContext } from '@/providers/auth';
import { AUTH_CONTEXT_QUERY } from '@/lib/auth/context-binding';
import userEvent from '@testing-library/user-event';
import { getAuth, authorizePasswordless, getPasswordLessAccessToken, updateAuth } from '@/middlewares/auth.server';
import { getLoginPreferencesLazy } from '@salesforce/storefront-next-runtime/data-store';
import { loginRegisteredUser } from '@/lib/api/auth/standard-login.server';
import { authorizeIDP } from '@/lib/api/auth/social-login.server';
import { mergeBasket } from '@/lib/api/basket.server';
import { TrackingConsent } from '@/types/tracking-consent';
import { getCustomer } from '@/lib/api/customer.server';
import { createApiClients } from '@/lib/api-clients.server';
import { updateBasketResource } from '@/middlewares/basket.server';
import { isAbsoluteURL, extractResponseError } from '@/lib/utils';
import { getAppOrigin } from '@/lib/origin';
import { buildUrlFromContext, stripMrtBasePathFromUrl } from '@/lib/url.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { getOAuthSettings } from '@/extensions/graphql-transport-http/lib/oauth/client-registry.server';
import { isFallbackCodeAvailable } from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import { finishOAuthPasswordLogin } from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import { guestContextCookie } from '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
vi.mock('@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server', () => ({ guestContextCookie: vi.fn() }));
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { createTestContext } from '@/lib/test-utils/context-provider';
import { createCookie } from '@/lib/cookie-utils.server';

// Loader results that are plain data (not a redirect Response or a data() wrapper that sets headers)
const isPlainLoaderData = <T,>(result: T): result is Exclude<T, Response | UNSAFE_DataWithResponseInit<unknown>> =>
    !(result instanceof Response) && !(result && typeof result === 'object' && 'init' in result && 'type' in result);
vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(),
    authorizePasswordless: vi.fn(),
    getPasswordLessAccessToken: vi.fn(),
    updateAuth: vi.fn(),
}));

// The passwordless action calls `getCookieNameWithSiteId` to compute the
// Turnstile cookie name. This test's `mockContext.get` returns undefined for
// any key, which trips the "Site context not initialized" guard inside
// `getCookieNameWithSiteId`. Stub it here to return the namespaced name the
// production callers would produce. `createCookie` and `getCookieConfig` are
// also stubbed so cookie serialization works without real context.
vi.mock('@/lib/cookie-utils.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/cookie-utils.server')>();
    return {
        ...actual,
        getCookieNameWithSiteId: vi.fn((name: string) => `${name}_TestSite`),
        getCookieConfig: vi.fn((overrides = {}) => ({
            httpOnly: false,
            secure: true,
            sameSite: 'lax' as const,
            path: '/',
            ...overrides,
        })),
        createCookie: vi.fn((name: string) => ({
            parse: vi.fn((header: string | null) =>
                Promise.resolve(actual.parseAllCookies(header)[`${name}_TestSite`] ?? null)
            ),
            serialize: vi.fn().mockImplementation((val: string) => Promise.resolve(`${name}_TestSite=${val}`)),
        })),
    };
});

vi.mock('@/lib/turnstile/enforce.server', () => ({
    enforceTurnstile: vi.fn().mockResolvedValue({ allowed: true, cookieValue: null }),
}));

vi.mock('@/lib/api/auth/standard-login.server', () => ({
    loginRegisteredUser: vi.fn(),
}));

vi.mock('@/lib/api/auth/social-login.server', () => ({
    authorizeIDP: vi.fn(),
}));

vi.mock('@/lib/api/basket.server', () => ({
    mergeBasket: vi.fn(),
}));

vi.mock('@/lib/api/customer.server', () => ({
    getCustomer: vi.fn(),
}));

vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(() => ({
        shopperBasketsV2: {
            updateCustomerForBasket: vi.fn(),
        },
    })),
}));

vi.mock('@/lib/api/wishlist.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/api/wishlist.server')>()),
    captureGuestWishlistSnapshot: vi.fn(),
    mergeWishlist: vi.fn(),
}));

vi.mock('@/middlewares/basket.server', () => ({
    updateBasketResource: vi.fn(),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

// Mock buildUrlFromContext to pass-through by default so existing assertions on bare paths
// continue to hold. Individual tests can override the mock to verify that the wrap is in
// place and producing site/locale-prefixed URLs.
vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: vi.fn((to: string) => to),
    buildResourceUrlFromContext: vi.fn((to: string) => to),
    stripMrtBasePathFromUrl: vi.fn((to: string) => (to.startsWith('/shop/') ? to.slice('/shop'.length) : to)),
}));

vi.mock('@/lib/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/utils')>()),
    isPasswordlessLoginEnabled: false,
    isAbsoluteURL: vi.fn((url: string) => /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url)),
    extractResponseError: vi.fn((err?: unknown) => ({
        responseMessage: err instanceof Error ? err.message : 'error',
    })),
    cn: (...args: Array<string | false | null | undefined>) => args.filter(Boolean).join(' '),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(),
}));

const mockAbortPasskeyLogin = vi.fn();
vi.mock('@/hooks/use-passkey-login', () => ({
    usePasskeyLogin: () => ({
        loginWithPasskey: vi.fn(),
        abortPasskeyLogin: mockAbortPasskeyLogin,
        isAuthenticating: false,
    }),
}));

// Mock passwordless form since we're focusing on standard login full-flow tests
vi.mock('@/components/login/passwordless-login-form', () => ({
    __esModule: true,
    default: () => <div data-testid="passwordless-form" />,
}));
vi.mock('@/components/buttons/social-login-buttons', () => ({
    __esModule: true,
    SocialLoginButtons: () => <div data-testid="social-buttons" />,
}));

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>();
    return {
        ...actual,
        getConfig: vi.fn(() => ({
            auth: {
                otpLength: 6,
            },
            features: {
                passwordlessLogin: {
                    landingUri: '/passwordless-login-landing',
                    callbackUri: '/passwordless-login-callback',
                },
                socialLogin: {
                    enabled: true,
                    callbackUri: '/social-callback',
                    providers: ['Apple', 'Google'],
                },
                passkey: {
                    enabled: true,
                },
            },
            commerce: {
                api: {},
            },
        })),
    };
});

// Default: empty prefs ({}), so emailVerificationEnabled is undefined and passwordless is
// effectively disabled. Existing tests rely on this default to land in 'password' mode.
// The login route reads prefs through the local `@/lib/login-preferences.server` wrapper,
// which awaits `getLoginPreferencesLazy` - so that is the export the tests drive.
vi.mock('@salesforce/storefront-next-runtime/data-store', () => ({
    getLoginPreferencesLazy: vi.fn(() => Promise.resolve({})),
}));

vi.mock('@salesforce/storefront-next-runtime/i18n', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/i18n')>()),
    getTranslation: vi.fn(() => ({
        t: vi.fn((key: string) => {
            if (key === 'errors:genericTryAgain') {
                return 'An error occurred. Please try again.';
            }
            return key;
        }),
    })),
}));

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
// OAuth app logins: the registry is driven per test, the SLAS call is stubbed.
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
vi.mock('@/extensions/graphql-transport-http/lib/oauth/finish-login.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/graphql-transport-http/lib/oauth/finish-login.server')>()),
    finishOAuthPasswordLogin: vi.fn(),
    finishOAuthWithTokens: vi.fn(),
    getOAuthIssuer: vi.fn(() => 'https://shop.example'),
}));

vi.mock('@/extensions/graphql-transport-http/lib/oauth/fallback-code.server', () => ({
    isFallbackCodeAvailable: vi.fn(() => false),
    sealFallbackCode: vi.fn(),
}));
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

// Get mocked functions
const mockGetPasswordLessAccessToken = vi.mocked(getPasswordLessAccessToken);
const mockUpdateAuth = vi.mocked(updateAuth);
const mockGetAuth = vi.mocked(getAuth);
const mockLoginRegisteredUser = vi.mocked(loginRegisteredUser);
const mockAuthorizeIDP = vi.mocked(authorizeIDP);
const mockAuthorizePasswordless = vi.mocked(authorizePasswordless);
const mockMergeBasket = vi.mocked(mergeBasket);
const mockGetCustomer = vi.mocked(getCustomer);
const mockCreateApiClients = vi.mocked(createApiClients);
const mockUpdateBasketResource = vi.mocked(updateBasketResource);
const mockGetAppOrigin = vi.mocked(getAppOrigin);
const mockIsAbsoluteURL = vi.mocked(isAbsoluteURL);
const mockExtractResponseError = vi.mocked(extractResponseError);
const mockBuildUrlFromContext = vi.mocked(buildUrlFromContext);
const mockStripMrtBasePathFromUrl = vi.mocked(stripMrtBasePathFromUrl);
const mockGetLoginPreferences = vi.mocked(getLoginPreferencesLazy);
const mockGetConfig = vi.mocked(getConfig);

describe('Login Route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAbortPasskeyLogin.mockClear();
        mockGetAppOrigin.mockReturnValue('http://localhost:5173');
        mockIsAbsoluteURL.mockImplementation((url: string) => /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url));
        mockExtractResponseError.mockResolvedValue({ responseMessage: 'error' } as any);
        // Default: pass-through. Tests that exercise the site/locale prefix override this.
        mockBuildUrlFromContext.mockImplementation((to: string) => to);
        mockStripMrtBasePathFromUrl.mockImplementation((to: string) =>
            to.startsWith('/shop/') ? to.slice('/shop'.length) : to
        );
        // Default: passwordless disabled. Tests that need passwordless override this.
        mockGetLoginPreferences.mockResolvedValue({});
        // Default: no active basket (reconciliation is a no-op when no basket).
        mockGetCustomer.mockResolvedValue({ email: 'customer@example.com', login: 'customer@example.com' } as any);
        mockCreateApiClients.mockReturnValue({
            shopperBasketsV2: {
                updateCustomerForBasket: vi.fn().mockResolvedValue({
                    data: { basketId: 'basket-1', customerInfo: { email: 'customer@example.com' } },
                }),
            },
        } as any);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('loader', () => {
        it('should redirect to home if user is already logged in', async () => {
            mockGetAuth.mockReturnValue({
                accessToken: 'valid-token',
                accessTokenExpiry: Date.now() + 10000,
                userType: 'registered',
                customerId: 'customer-123',
            });

            const mockRequest = new Request('http://localhost:5173/login');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('status', 302);
            expect(result).toHaveProperty('headers');
            if (result instanceof Response) {
                expect(result.headers.get('Location')).toBe('/');
            }
        });

        it('should redirect to returnUrl if user is already logged in and returnUrl is provided', async () => {
            mockGetAuth.mockReturnValue({
                accessToken: 'valid-token',
                accessTokenExpiry: Date.now() + 10000,
                userType: 'registered',
                customerId: 'customer-123',
            });

            const mockRequest = new Request('http://localhost:5173/login?returnUrl=/product/123');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('status', 302);
            if (result instanceof Response) {
                expect(result.headers.get('Location')).toBe('/product/123');
            }
        });

        it('should redirect to / instead of external returnUrl (open redirect prevention)', async () => {
            mockGetAuth.mockReturnValue({
                accessToken: 'valid-token',
                accessTokenExpiry: Date.now() + 10000,
                userType: 'registered',
                customerId: 'customer-123',
            });

            const mockRequest = new Request('http://localhost:5173/login?returnUrl=https://evil.com');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(createLoaderArgs(mockRequest, mockContext, { pattern: '/login' }));

            expect(result).toHaveProperty('status', 302);
            if (result instanceof Response) {
                expect(result.headers.get('Location')).toBe('/');
                expect(result.headers.get('Location')).not.toContain('evil.com');
            }
        });

        it('applies site/locale prefix to returnUrl on already-authenticated redirect', async () => {
            mockBuildUrlFromContext.mockImplementation((to: string) => (to === '/' ? '/' : `/global/en-GB${to}`));
            mockGetAuth.mockReturnValue({
                accessToken: 'valid-token',
                accessTokenExpiry: Date.now() + 10000,
                userType: 'registered',
                customerId: 'customer-123',
            });

            const mockRequest = new Request('http://localhost:5173/login?returnUrl=/wishlist');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(mockBuildUrlFromContext).toHaveBeenCalledWith('/wishlist', mockContext);
            if (result instanceof Response) {
                expect(result.headers.get('Location')).toBe('/global/en-GB/wishlist');
            }
        });

        it('preserves an application path that matches the MRT base', async () => {
            mockBuildUrlFromContext.mockImplementation((to: string) => `/shop${to}`);
            mockGetAuth.mockReturnValue({
                accessToken: 'valid-token',
                accessTokenExpiry: Date.now() + 10000,
                userType: 'registered',
                customerId: 'customer-123',
            });

            const mockRequest = new Request('http://localhost:5173/shop/login?returnUrl=/shop/cart');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(mockBuildUrlFromContext).toHaveBeenCalledWith('/shop/cart', mockContext);
            if (result instanceof Response) {
                expect(result.headers.get('Location')).toBe('/shop/shop/cart');
            }
        });

        it('should return loader data for guest user', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'guest',
            });

            const mockRequest = new Request('http://localhost:5173/login');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            // Check if result is not a Response (redirect)
            if (isPlainLoaderData(result)) {
                expect(result).toHaveProperty('mode');
                expect(result.mode).toBe('password');
            }
        });

        it('should parse passwordless sent state from URL', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const mockRequest = new Request('http://localhost:5173/login?passwordless=sent&email=test@example.com');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.passwordlessSent).toBe(true);
                expect(result.email).toBe('test@example.com');
            }
        });

        it('translates session_expired error code to the localized message', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const mockRequest = new Request('http://localhost:5173/login?error=session_expired');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.error).toBe('errors:api.unauthorized');
            }
        });

        it('passes through unrecognized error codes unchanged', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const mockRequest = new Request('http://localhost:5173/login?error=some_other_error');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.error).toBe('some_other_error');
            }
        });

        it('honors ?mode=passwordless when the email-verification permission is enabled', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });

            const mockRequest = new Request('http://localhost:5173/login?mode=passwordless');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.mode).toBe('passwordless');
            }
        });

        it('forces password mode when ?mode=passwordless is set but the permission is disabled', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: false });

            const mockRequest = new Request('http://localhost:5173/login?mode=passwordless');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.mode).toBe('password');
            }
        });

        it('honors ?otp=true when the email-verification permission is enabled', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });

            const mockRequest = new Request('http://localhost:5173/login?otp=true');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.showOTPForm).toBe(true);
            }
        });

        it('suppresses ?otp=true when the email-verification permission is disabled', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: false });

            const mockRequest = new Request('http://localhost:5173/login?otp=true');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.showOTPForm).toBe(false);
            }
        });

        it('should include isSocialLoginEnabled in loader data', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const mockRequest = new Request('http://localhost:5173/login');
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await loader(
                createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            if (isPlainLoaderData(result)) {
                expect(result.isSocialLoginEnabled).toBe(true);
            }
        });

        describe('Auto-verification with email link', () => {
            it('should auto-verify token and merge basket when email and token are in URL', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockUpdateAuth.mockImplementation(() => {});
                mockMergeBasket.mockResolvedValue(undefined);

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&token=otp-token-123'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'otp-token-123',
                    'test@example.com'
                );
                expect(mockUpdateAuth).toHaveBeenCalled();
                expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);

                if (!(result instanceof Response) && 'redirectTo' in result) {
                    expect(result.redirectTo).toBe('/account');
                }
            });

            it('should continue login even if basket merge fails', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockUpdateAuth.mockImplementation(() => {});
                mockMergeBasket.mockRejectedValue(new Error('Basket merge failed'));

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&token=otp-token-123'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'otp-token-123',
                    'test@example.com'
                );
                expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);

                // Should still redirect successfully despite basket merge failure
                if (!(result instanceof Response) && 'redirectTo' in result) {
                    expect(result.redirectTo).toBe('/account');
                }
            });

            it.each([
                ['STORE_CHANGE_CONFIRMATION_REQUIRED', 409],
                ['STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', 503],
            ] as const)('throws a %s route response for a magic-link document navigation', async (code, status) => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({ access_token: 'registered-token' } as any);
                mockMergeBasket.mockRejectedValueOnce(new CommerceContextError(code, status));
                const completion = loader(
                    createLoaderArgs<Route.LoaderArgs>(
                        new Request('http://localhost/login?token=consumed-token&email=shopper@example.com'),
                        { get: vi.fn(), set: vi.fn() },
                        { pattern: ROUTE_PATTERN }
                    )
                );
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
                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledOnce();
            });

            it('should show OTP form with error when token verification fails (permission enabled)', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('Invalid token'));

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&token=invalid-token&otp=true'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'invalid-token',
                    'test@example.com'
                );
                expect(mockMergeBasket).not.toHaveBeenCalled();

                if (!(result instanceof Response) && 'error' in result) {
                    expect(result.error).toBeDefined();
                    if ('showOTPForm' in result) {
                        expect(result.showOTPForm).toBe(true);
                    }
                    if ('email' in result) {
                        expect(result.email).toBe('test@example.com');
                    }
                }
            });

            it('suppresses the OTP form on auto-verify failure when the permission is disabled', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: false });
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('Invalid token'));

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&token=invalid-token&otp=true'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                if (!(result instanceof Response) && 'showOTPForm' in result) {
                    expect(result.showOTPForm).toBe(false);
                }
            });

            it('should redirect to returnUrl after successful auto-verification', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockUpdateAuth.mockImplementation(() => {});
                mockMergeBasket.mockResolvedValue(undefined);

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&token=otp-token-123&returnUrl=/checkout'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);

                if (!(result instanceof Response) && 'redirectTo' in result) {
                    expect(result.redirectTo).toBe('/checkout');
                }
            });

            it('should use legacy otpCode parameter if token is not present', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockUpdateAuth.mockImplementation(() => {});
                mockMergeBasket.mockResolvedValue(undefined);

                const mockRequest = new Request(
                    'http://localhost:5173/login?email=test@example.com&otpCode=legacy-otp-123'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, {
                        pattern: ROUTE_PATTERN,
                    })
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'legacy-otp-123',
                    'test@example.com'
                );
                expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);

                if (!(result instanceof Response) && 'redirectTo' in result) {
                    expect(result.redirectTo).toBe('/account');
                }
            });
        });

        describe('Magic link without email in the URL', () => {
            it('uses the remembered email cookie and clears it after login', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockMergeBasket.mockResolvedValue(undefined);

                const mockRequest = new Request('http://localhost:5173/login?token=otp-token-123', {
                    headers: { Cookie: 'cc-pwdless-email_TestSite=Shopper%2BTag%40example.com' },
                });
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: ROUTE_PATTERN })
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'otp-token-123',
                    'Shopper+Tag@example.com'
                );
                expect(result).toBeInstanceOf(Response);
                const setCookie = (result as Response).headers.get('Set-Cookie');
                expect(setCookie).toContain('cc-pwdless-email_TestSite=');
                expect(setCookie).not.toContain('Shopper');
            });

            it('restores an unencoded "+" in a merchant-supplied email param', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockMergeBasket.mockResolvedValue(undefined);

                const mockRequest = new Request(
                    'http://localhost:5173/login?token=otp-token-123&email=shopper+tag@example.com'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                await loader(createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: ROUTE_PATTERN }));

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'otp-token-123',
                    'shopper+tag@example.com'
                );
            });

            it('asks the shopper to confirm their email when none is remembered', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });

                const mockRequest = new Request('http://localhost:5173/login?token=otp-token-123');
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: ROUTE_PATTERN })
                );

                expect(mockGetPasswordLessAccessToken).not.toHaveBeenCalled();
                expect(result).not.toBeInstanceOf(Response);
                expect(result).toMatchObject({ confirmEmailToken: 'otp-token-123', mode: 'passwordless' });
                expect(result).not.toHaveProperty('error');
            });

            it('clears a remembered email that SLAS rejects and asks for a new link', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('login_id does not match stored login_id'));

                const mockRequest = new Request('http://localhost:5173/login?token=otp-token-123', {
                    headers: { Cookie: 'cc-pwdless-email_TestSite=shopper-a%40example.com' },
                });
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: ROUTE_PATTERN })
                );

                const { data: loaderData, init } = result as unknown as {
                    data: Record<string, unknown>;
                    init?: { headers?: Record<string, string> };
                };
                expect(loaderData.error).toBeTruthy();
                expect(loaderData).not.toHaveProperty('email');
                expect(loaderData).not.toHaveProperty('showOTPForm');
                const setCookie = init?.headers?.['Set-Cookie'];
                expect(setCookie).toContain('cc-pwdless-email_TestSite=');
                expect(setCookie).not.toContain('shopper-a');
            });

            it('keeps the OTP form for a mismatch when the email came from the URL', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetLoginPreferences.mockResolvedValueOnce({ emailVerificationEnabled: true });
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('login_id does not match stored login_id'));

                const mockRequest = new Request(
                    'http://localhost:5173/login?token=otp-token-123&email=test@example.com'
                );
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: ROUTE_PATTERN })
                );

                expect(result).toMatchObject({ showOTPForm: true, email: 'test@example.com' });
            });
        });

        describe('guestWishlistCount', () => {
            it('returns the snapshot item count for a guest with saved items', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                const { captureGuestWishlistSnapshot } = await import('@/lib/api/wishlist.server');
                vi.mocked(captureGuestWishlistSnapshot).mockResolvedValue({
                    guestCustomerId: 'gcid-1',
                    guestListId: 'list-1',
                    items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as any,
                });

                const mockRequest = new Request('http://localhost:5173/login');
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
                );

                if (isPlainLoaderData(result)) {
                    expect(result.guestWishlistCount).toBe(3);
                }
            });

            it('returns 0 when the snapshot is null (no list / empty list / non-guest)', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                const { captureGuestWishlistSnapshot } = await import('@/lib/api/wishlist.server');
                vi.mocked(captureGuestWishlistSnapshot).mockResolvedValue(null);

                const mockRequest = new Request('http://localhost:5173/login');
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
                );

                if (isPlainLoaderData(result)) {
                    expect(result.guestWishlistCount).toBe(0);
                }
            });

            it('returns 0 on the auto-verify error path even when snapshot has items', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                const { captureGuestWishlistSnapshot } = await import('@/lib/api/wishlist.server');
                vi.mocked(captureGuestWishlistSnapshot).mockResolvedValue({
                    guestCustomerId: 'gcid-1',
                    guestListId: 'list-1',
                    items: [{ id: 'a' }, { id: 'b' }] as any,
                });
                // Auto-verify path throws → loader falls into the error-return branch.
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('verify failed'));

                const mockRequest = new Request('http://localhost:5173/login?email=foo@example.com&token=abc');
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await loader(
                    createLoaderArgs<Route.LoaderArgs>(mockRequest, mockContext, { pattern: '/login' })
                );

                // The error-return path includes the guest wishlist count from the pre-swap snapshot.
                expect(result).toMatchObject({ guestWishlistCount: 2 });
            });
        });
    });

    describe('action - Standard Login', () => {
        it.each([
            ['/cart?coupon=20%25#summary', '/cart?coupon=20%25&wishlistMerge=success#summary'],
            ['/cart#summary?tab=items', '/cart?wishlistMerge=success#summary?tab=items'],
        ])('retains the wishlist merge query flag and cookie before the fragment for %s', async (returnUrl, expected) => {
            const { captureGuestWishlistSnapshot, mergeWishlist } = await import('@/lib/api/wishlist.server');
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'registered-customer',
                accessToken: 'registered-token',
                trackingConsent: TrackingConsent.Accepted,
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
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
            const request = new Request('http://localhost:5173/login', {
                method: 'POST',
                body: new URLSearchParams({ email: 'test@example.com', password: 'password123', returnUrl }),
            });

            const result = await action(
                createActionArgs<Route.ActionArgs>(request, { get: vi.fn(), set: vi.fn() }, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            const response = result as Response;
            expect(response.headers.get('Location')).toBe(expected);
            const cookie = response.headers.get('Set-Cookie') ?? '';
            expect(decodeURIComponent(cookie)).toContain(
                'wishlist_merge_TestSite={"merged":1,"skipped":0,"failed":0,"mergedProductIds":["p1"]}'
            );
            expect(cookie.split('; ')).toEqual(expect.arrayContaining(['Path=/', 'Max-Age=60', 'SameSite=lax']));
        });

        it('should handle successful standard login', async () => {
            // Mock getAuth to return registered user auth after successful login
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            const mergedBasket = { basketId: 'basket-1' } as any;
            mockMergeBasket.mockResolvedValue(mergedBasket);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect((result as Response).headers.get('Location')).toBe('/');
            expect(mockLoginRegisteredUser).toHaveBeenCalledWith(
                mockContext,
                {
                    email: 'test@example.com',
                    password: 'password123',
                },
                { skipUsid: false }
            );
            expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);
            expect(mockUpdateBasketResource).toHaveBeenCalledWith(mockContext, mergedBasket);
        });

        it('marks the successful-login redirect as a full document reload', async () => {
            // The login page's conditional-mediation passkey listener (usePasskeyLogin) can
            // escalate to the browser's native credential picker. That picker is browser-chrome
            // UI, not app state, so only an actual page unload reliably dismisses it — a
            // client-side transition leaves it open over the next page. redirectDocument signals
            // react-router to perform a full navigation instead for this specific redirect.
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({ basketId: 'basket-1' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect((result as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
        });

        it('uses a plain client-side redirect when passkeys are disabled (no picker to dismiss)', async () => {
            mockGetConfig.mockReturnValue({
                auth: { otpLength: 6 },
                features: {
                    passwordlessLogin: {
                        landingUri: '/passwordless-login-landing',
                        callbackUri: '/passwordless-login-callback',
                    },
                    socialLogin: { enabled: true, callbackUri: '/social-callback', providers: ['Apple', 'Google'] },
                    passkey: { enabled: false },
                },
                commerce: { api: {} },
            } as any);

            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({ basketId: 'basket-1' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect((result as Response).headers.get('X-Remix-Reload-Document')).not.toBe('true');
        });

        it('uses a plain client-side redirect for background re-auth (skipDocumentRedirect) even with passkeys enabled', async () => {
            // The account page re-authenticates via a background fetcher after a password/email
            // change. It never opened a passkey picker, so it opts out of the document reload —
            // a full navigation would unmount the page before its queued success toast renders.
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({ basketId: 'basket-1' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('skipDocumentRedirect', 'true');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect((result as Response).headers.get('X-Remix-Reload-Document')).not.toBe('true');
        });

        it('should redirect to returnUrl on successful login', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            const mergedBasket = { basketId: 'basket-1' } as any;
            mockMergeBasket.mockResolvedValue(mergedBasket);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', '/product/123');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect((result as Response).headers.get('Location')).toBe('/product/123');
        });

        it('should not redirect to external returnUrl on successful login (open redirect prevention)', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            const mergedBasket = { basketId: 'basket-1' } as any;
            mockMergeBasket.mockResolvedValue(mergedBasket);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', 'https://evil.com');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(createActionArgs(mockRequest, mockContext, { pattern: '/login' }));

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect((result as Response).headers.get('Location')).toBe('/');
        });

        it('applies site/locale prefix to returnUrl on successful standard login', async () => {
            mockBuildUrlFromContext.mockImplementation((to: string) => (to === '/' ? '/' : `/global/en-GB${to}`));
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({ basketId: 'basket-1' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', '/wishlist');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(mockBuildUrlFromContext).toHaveBeenCalledWith('/wishlist', mockContext);
            expect(result).toBeInstanceOf(Response);
            expect((result as Response).headers.get('Location')).toBe('/global/en-GB/wishlist');
        });

        it('applies site/locale prefix to returnUrl + action params on successful standard login', async () => {
            mockBuildUrlFromContext.mockImplementation((to: string) => (to === '/' ? '/' : `/global/en-GB${to}`));
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({ basketId: 'basket-1' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', '/wishlist');
            formData.append('action', 'addToCart');
            formData.append('actionParams', '{"productId":"123"}');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            const location = (result as Response).headers.get('Location') ?? '';
            expect(location.startsWith('/global/en-GB/wishlist')).toBe(true);
            expect(location).toContain('action=addToCart');
            expect(location).toContain('actionParams=');
        });

        it('should preserve action and actionParams in returnUrl on successful login', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            const mergedBasket = { basketId: 'basket-1' } as any;
            mockMergeBasket.mockResolvedValue(mergedBasket);

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', '/product/123');
            formData.append('action', 'addToCart');
            formData.append('actionParams', '{"productId":"123"}');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            const location = (result as Response).headers.get('Location') ?? '';
            expect(location).toContain('/product/123');
            expect(location).toContain('action=addToCart');
            expect(location).toContain('actionParams=');
        });

        it('should continue login even if basket merge fails', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'test-customer-123',
                accessToken: 'test-token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockRejectedValue(new Error('merge failed'));

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect((result as Response).headers.get('Location')).toBe('/');
            expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);
            expect(mockUpdateBasketResource).not.toHaveBeenCalled();
        });

        it('should return error on failed login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockLoginRegisteredUser.mockResolvedValue({ success: false });

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'wrong-password');
            formData.append('loginMode', 'password');
            formData.append('returnUrl', '/product/123');
            formData.append('action', 'addToCart');
            formData.append('actionParams', '{"productId":"123"}');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
        });

        it('should return error on failed standard login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockLoginRegisteredUser.mockResolvedValue({ success: false });

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            formData.append('password', 'wrong-password');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
        });

        it('should require both email and password for standard login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const formData = new URLSearchParams();
            formData.append('email', 'test@example.com');
            // Missing password

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
            expect(mockLoginRegisteredUser).not.toHaveBeenCalled();
        });

        it('reconciles basket email to customer email when they differ after login', async () => {
            const mockUpdateCustomerForBasket = vi.fn().mockResolvedValue({
                data: { basketId: 'basket-1', customerInfo: { email: 'customer@x.com' } },
            });
            mockCreateApiClients.mockReturnValue({
                shopperBasketsV2: { updateCustomerForBasket: mockUpdateCustomerForBasket },
            } as any);
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'cust-123',
                accessToken: 'token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({
                basketId: 'basket-1',
                customerInfo: { email: 'guest@x.com' },
            } as any);
            mockGetCustomer.mockResolvedValue({ email: 'customer@x.com' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'customer@x.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect(mockUpdateCustomerForBasket).toHaveBeenCalledWith(
                expect.objectContaining({
                    body: { email: 'customer@x.com' },
                })
            );
        });

        it('skips basket email reconciliation when no active basket exists after login', async () => {
            const mockUpdateCustomerForBasket = vi.fn();
            mockCreateApiClients.mockReturnValue({
                shopperBasketsV2: { updateCustomerForBasket: mockUpdateCustomerForBasket },
            } as any);
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'cust-123',
                accessToken: 'token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            // mergeBasket returns undefined - no active basket
            mockMergeBasket.mockResolvedValue(undefined);

            const formData = new URLSearchParams();
            formData.append('email', 'customer@x.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect(mockUpdateCustomerForBasket).not.toHaveBeenCalled();
        });

        it('does not fail login when basket email reconciliation throws', async () => {
            mockCreateApiClients.mockReturnValue({
                shopperBasketsV2: {
                    updateCustomerForBasket: vi.fn().mockRejectedValue(new Error('SCAPI error')),
                },
            } as any);
            mockGetAuth.mockReturnValue({
                userType: 'registered',
                customerId: 'cust-123',
                accessToken: 'token',
            });
            mockLoginRegisteredUser.mockResolvedValue({ success: true });
            mockMergeBasket.mockResolvedValue({
                basketId: 'basket-1',
                customerInfo: { email: 'guest@x.com' },
            } as any);
            mockGetCustomer.mockResolvedValue({ email: 'customer@x.com' } as any);

            const formData = new URLSearchParams();
            formData.append('email', 'customer@x.com');
            formData.append('password', 'password123');
            formData.append('loginMode', 'password');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            // Login succeeds despite reconciliation error
            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
        });
    });

    describe('action - Social Login', () => {
        it.each([
            ['https://shop.example:443/social-callback', undefined],
            ['https://SHOP.example:443/social-callback', '/cart?coupon=20%25#summary'],
            ['https://shop.example:443/social-callback?channel=web%20shop', '/checkout'],
        ])('preserves the configured social callback base %s', async (callbackUri, redirectPath) => {
            const config = mockGetConfig();
            mockGetConfig.mockReturnValueOnce({
                ...config,
                features: { ...config.features, socialLogin: { ...config.features.socialLogin, callbackUri } },
            });
            mockAuthorizeIDP.mockResolvedValue({ success: true, redirectUrl: 'https://idp.example/authorize' });
            const body = new URLSearchParams({ loginMode: 'social', provider: 'Google' });
            if (redirectPath) body.set('redirectPath', redirectPath);
            const request = new Request('http://localhost:5173/login', { method: 'POST', body });
            await action(
                createActionArgs<Route.ActionArgs>(request, { get: vi.fn(), set: vi.fn() }, { pattern: '/login' })
            );
            const expected = redirectPath
                ? `${callbackUri}${callbackUri.includes('?') ? '&' : '?'}${new URLSearchParams({ redirectUrl: redirectPath })}`
                : callbackUri;
            expect(mockAuthorizeIDP.mock.calls[0][1].redirectURI).toBe(expected);
        });

        it.each([
            ['https://evil.example', '/'],
            ['//evil.example', '/'],
            ['/\\evil.example', '/'],
            [
                '/cart?coupon=20%25&redirectUrl=https://evil.example#summary',
                '/cart?coupon=20%25&redirectUrl=https://evil.example#summary',
            ],
        ])('encodes a validated social return destination %j', async (redirectPath, expected) => {
            mockAuthorizeIDP.mockResolvedValue({ success: true, redirectUrl: 'https://idp.example/authorize' });
            const request = new Request('http://localhost:5173/login', {
                method: 'POST',
                body: new URLSearchParams({ loginMode: 'social', provider: 'Google', redirectPath }),
            });
            const response = await action(
                createActionArgs<Route.ActionArgs>(request, { get: vi.fn(), set: vi.fn() }, { pattern: '/login' })
            );
            expect((response as Response).headers.get('Location')).toBe('https://idp.example/authorize');
            const callback = new URL(mockAuthorizeIDP.mock.calls[0][1].redirectURI ?? '');
            expect(callback.searchParams.getAll('redirectUrl')).toEqual([expected]);
            expect(callback.hash).toBe('');
        });

        it('should handle successful social login authorization', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizeIDP.mockResolvedValue({
                success: true,
                redirectUrl:
                    'https://test.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/test/oauth2/authorize',
            });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'social');
            formData.append('provider', 'Google');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toBeInstanceOf(Response);
            expect((result as Response).status).toBe(302);
            expect((result as Response).headers.get('Location')).toContain('oauth2/authorize');
            expect(mockAuthorizeIDP).toHaveBeenCalledWith(mockContext, {
                hint: 'Google',
                redirectURI: 'http://localhost:5173/social-callback',
            });
        });

        it('should pass provider hint as-is for social login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizeIDP.mockResolvedValue({
                success: true,
                redirectUrl: 'http://example.com/oauth',
            });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'social');
            formData.append('provider', 'Google');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, {
                    pattern: ROUTE_PATTERN,
                })
            );

            expect(mockAuthorizeIDP).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    hint: 'Google',
                })
            );
        });

        it('should require provider for social login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'social');
            // Missing provider

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
            expect(mockAuthorizeIDP).not.toHaveBeenCalled();
        });

        it('should return error on failed social authorization', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizeIDP.mockResolvedValue({ success: false });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'social');
            formData.append('provider', 'Google');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
        });
    });

    describe('action - Passwordless Login', () => {
        it('should handle successful passwordless authorization', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizePasswordless.mockResolvedValue(undefined as any);

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            formData.append('email', 'test@example.com');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).not.toBeInstanceOf(Response);
            const { data, init } = result as {
                data: { success: boolean; showOTPForm?: boolean; email?: string };
                init: { headers: Headers };
            };
            expect(data.success).toBe(true);
            expect(data.showOTPForm).toBe(true);
            expect(data.email).toBe('test@example.com');
            // The email is remembered in an HttpOnly cookie because the magic link doesn't carry it
            expect(init.headers.get('Set-Cookie')).toContain('cc-pwdless-email_TestSite=test%40example.com');
            expect(mockAuthorizePasswordless).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    userid: 'test@example.com',
                })
            );
        });

        it('should require email for passwordless login', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            // Missing email

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
            expect(mockAuthorizePasswordless).not.toHaveBeenCalled();
        });

        it('should not pass external returnUrl to authorizePasswordless (open redirect prevention)', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizePasswordless.mockResolvedValue(undefined as any);

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            formData.append('email', 'test@example.com');

            const mockRequest = new Request('http://localhost:5173/login?returnUrl=https://evil.com', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(createActionArgs(mockRequest, mockContext, { pattern: '/login' }));

            expect(result).toHaveProperty('data.success', true);
            // finalRedirectPath passed to authorizePasswordless must not contain evil.com
            expect(mockAuthorizePasswordless).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    redirectPath: expect.not.stringContaining('evil.com'),
                })
            );
        });

        it('should return error on passwordless failure', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            const error = new Error('failed to authorize');
            mockAuthorizePasswordless.mockRejectedValue(error);

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            formData.append('email', 'test@example.com');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
            expect(mockAuthorizePasswordless).toHaveBeenCalledWith(
                mockContext,
                expect.objectContaining({
                    userid: 'test@example.com',
                })
            );
        });

        it('returns errorCode NOT_AUTHORIZED and status 403 when enforceTurnstile rejects', async () => {
            const { enforceTurnstile } = await import('@/lib/turnstile/enforce.server');
            vi.mocked(enforceTurnstile).mockResolvedValueOnce({ allowed: false, cookieValue: null });
            mockGetAuth.mockReturnValue({ userType: 'guest' });

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            formData.append('email', 'test@example.com');
            formData.append('turnstileToken', 'bad-token');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            // react-router's data() returns a DataWithResponseInit: { type, data, init }.
            // Use the same cast pattern as the cc-tv cookie helpers above.
            const r = result as {
                data?: { success?: boolean; errorCode?: string };
                init?: { status?: number; headers?: Record<string, string> | Headers };
            };
            expect(r.data?.success).toBe(false);
            expect(r.data?.errorCode).toBe('NOT_AUTHORIZED');
            expect(r.init?.status).toBe(403);

            // No cc-tv cookie should be written when access is denied
            const initHeaders = r.init?.headers;
            const setCookie =
                initHeaders instanceof Headers
                    ? initHeaders.get('Set-Cookie')
                    : (initHeaders as Record<string, string> | undefined)?.['Set-Cookie'];
            expect(setCookie).toBeUndefined();
        });

        it('does NOT include errorCode on successful passwordless authorization', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockAuthorizePasswordless.mockResolvedValue(undefined as any);

            const formData = new URLSearchParams();
            formData.append('loginMode', 'passwordless');
            formData.append('email', 'test@example.com');

            const mockRequest = new Request('http://localhost:5173/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formData.toString(),
            });
            const mockContext = { get: vi.fn(), set: vi.fn() };
            const result = await action(
                createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
            );

            // Successful response is data(LoginActionResponse) (not a Response)
            expect(result).not.toBeInstanceOf(Response);
            const payload = (result as { data: { success: boolean; errorCode?: string } }).data;
            expect(payload.success).toBe(true);
            expect(payload.errorCode).toBeUndefined();
        });

        describe('magicLinkConfirm', () => {
            function confirmRequest(fields: Record<string, string>, query = '') {
                return new Request(`http://localhost:5173/login?token=otp-token-123${query}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({ loginMode: 'magicLinkConfirm', ...fields }).toString(),
                });
            }

            it('exchanges the token with the confirmed email and redirects', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({
                    access_token: 'new-token',
                    id_token: 'id-token',
                    refresh_token: 'new-refresh',
                    token_type: 'Bearer',
                    expires_in: 1800,
                    refresh_token_expires_in: 86400,
                    usid: 'test-usid',
                    customer_id: 'customer-123',
                    enc_user_id: 'enc-user-123',
                    idp_access_token: 'idp-token',
                } as any);
                mockMergeBasket.mockResolvedValue(undefined);

                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await action(
                    createActionArgs<Route.ActionArgs>(
                        confirmRequest(
                            { token: 'otp-token-123', email: ' shopper@example.com ' },
                            '&returnUrl=/checkout'
                        ),
                        mockContext,
                        { pattern: '/login' }
                    )
                );

                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    mockContext,
                    'otp-token-123',
                    'shopper@example.com'
                );
                expect(mockUpdateAuth).toHaveBeenCalled();
                expect(mockMergeBasket).toHaveBeenCalledWith(mockContext);
                expect(result).toBeInstanceOf(Response);
                expect((result as Response).headers.get('Location')).toBe('/checkout');
            });

            it('preserves the basket consent handoff after email confirmation', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockResolvedValue({ access_token: 'registered-token' } as any);
                mockMergeBasket.mockRejectedValue(new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409));

                const completion = action(
                    createActionArgs<Route.ActionArgs>(
                        confirmRequest({ token: 'otp-token-123', email: 'shopper@example.com' }),
                        { get: vi.fn(), set: vi.fn() },
                        { pattern: '/login' }
                    )
                );
                await expect(completion).rejects.toBeInstanceOf(Response);
                const result = await completion.catch((error: unknown) => error);
                expect(result).toBeInstanceOf(Response);
                expect((result as Response).status).toBe(409);
                expect((result as Response).headers.get('Cache-Control')).toBe('private, no-store');
                expect(await (result as Response).json()).toMatchObject({
                    code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
                });
            });

            it('maps a login_id mismatch to the invalid-token message', async () => {
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockGetPasswordLessAccessToken.mockRejectedValue(new Error('login_id does not match stored login_id'));

                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await action(
                    createActionArgs<Route.ActionArgs>(
                        confirmRequest({ token: 'otp-token-123', email: 'other@example.com' }),
                        mockContext,
                        { pattern: '/login' }
                    )
                );

                expect(result).toEqual({ success: false, error: 'errors:invalidToken' });
                expect(mockUpdateAuth).not.toHaveBeenCalled();
            });

            it('requires both token and email', async () => {
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await action(
                    createActionArgs<Route.ActionArgs>(confirmRequest({ token: 'otp-token-123' }), mockContext, {
                        pattern: '/login',
                    })
                );

                expect(result).toHaveProperty('error', 'An error occurred. Please try again.');
                expect(mockGetPasswordLessAccessToken).not.toHaveBeenCalled();
            });
        });

        describe('cc-tv cookie', () => {
            const TEST_COOKIE_VALUE = 'c'.repeat(64);

            function getSetCookie(result: unknown): string | undefined {
                if (result instanceof Response) return result.headers.get('Set-Cookie') ?? undefined;
                const r = result as { init?: { headers?: Record<string, string> | Headers } | null };
                const headers = r?.init?.headers;
                if (!headers) return undefined;
                if (headers instanceof Headers) return headers.get('Set-Cookie') ?? undefined;
                return (headers as Record<string, string>)['Set-Cookie'];
            }

            it('sets cc-tv_${siteId} cookie when enforceTurnstile returns a fresh cookieValue', async () => {
                const { enforceTurnstile } = await import('@/lib/turnstile/enforce.server');
                vi.mocked(enforceTurnstile).mockResolvedValueOnce({ allowed: true, cookieValue: TEST_COOKIE_VALUE });
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockAuthorizePasswordless.mockResolvedValue(undefined as any);

                const formData = new URLSearchParams();
                formData.append('loginMode', 'passwordless');
                formData.append('email', 'test@example.com');

                const mockRequest = new Request('http://localhost:5173/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await action(
                    createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
                );

                expect(getSetCookie(result)).toContain(`cc-tv_TestSite=${TEST_COOKIE_VALUE}`);
            });

            it('does NOT set cc-tv cookie when enforceTurnstile short-circuits (cookieValue null)', async () => {
                // When the HMAC-bound cookie already covers the current email + site,
                // enforceTurnstile returns cookieValue: null. No new cookie is emitted.
                const { enforceTurnstile } = await import('@/lib/turnstile/enforce.server');
                vi.mocked(enforceTurnstile).mockResolvedValueOnce({ allowed: true, cookieValue: null });
                mockGetAuth.mockReturnValue({ userType: 'guest' });
                mockAuthorizePasswordless.mockResolvedValue(undefined as any);

                const formData = new URLSearchParams();
                formData.append('loginMode', 'passwordless');
                formData.append('email', 'test@example.com');

                const mockRequest = new Request('http://localhost:5173/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });
                const mockContext = { get: vi.fn(), set: vi.fn() };
                const result = await action(
                    createActionArgs<Route.ActionArgs>(mockRequest, mockContext, { pattern: '/login' })
                );

                expect(getSetCookie(result)).not.toContain('cc-tv_');
            });
        });
    });

    describe('component', () => {
        // Helper to render with createRoutesStub and real action for full-flow tests
        const renderWithAction = (loaderData: Parameters<typeof Login>[0]['loaderData']) => {
            const WrappedComponent = () => <Login loaderData={loaderData} />;
            const actionContext = { get: vi.fn(), set: vi.fn() } as any;
            // Form submits to the site/locale-prefixed login path produced by buildUrl
            // (StandardLoginForm resolves `/login` against the active site context).
            const Stub = createRoutesStub([
                {
                    path: '/global/en-GB/login',
                    Component: WrappedComponent,
                    // Route-typed action needs cast for createRoutesStub's generic args
                    action: async ({ request }) =>
                        action(
                            createActionArgs<Route.ActionArgs>(request, actionContext, {
                                pattern: ROUTE_PATTERN,
                            })
                        ),
                },
            ]);
            return render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/global/en-GB/login']} />
                </AllProvidersWrapper>
            );
        };

        it('renders standard login form with all required elements', () => {
            renderWithAction({
                passwordlessSent: false,
                email: undefined,
                mode: 'password',
                isPasswordlessLoginEnabled: false,
                isSocialLoginEnabled: true,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
            expect(screen.getByLabelText(/password/i)).toBeInTheDocument();

            expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
            expect(screen.getByTestId('social-buttons')).toBeInTheDocument();
        });

        it('displays error when login fails', async () => {
            const user = userEvent.setup();
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockLoginRegisteredUser.mockResolvedValue({ success: false });

            renderWithAction({
                passwordlessSent: false,
                email: undefined,
                mode: 'password',
                isPasswordlessLoginEnabled: false,
                isSocialLoginEnabled: true,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            await user.type(screen.getByLabelText(/email/i), 'test@example.com');
            await user.type(screen.getByLabelText(/password/i), 'wrongpassword');

            const submitButton = screen.getByRole('button', { name: /sign in/i });
            await user.click(submitButton);

            await waitFor(() => {
                expect(screen.getByText('An error occurred. Please try again.')).toBeInTheDocument();
            });
        });

        it('asks for the email and finishes a magic-link login with it', async () => {
            const user = userEvent.setup();
            mockGetAuth.mockReturnValue({ userType: 'guest' });
            mockGetPasswordLessAccessToken.mockRejectedValue(new Error('login_id does not match stored login_id'));

            renderWithAction({
                mode: 'passwordless',
                isPasswordlessLoginEnabled: true,
                isSocialLoginEnabled: false,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
                confirmEmailToken: 'otp-token-123',
            });

            const form = screen.getByTestId('confirm-magic-link-email');
            expect(within(form).getByText(/enter the email address you used to request the link/i)).toBeInTheDocument();

            await user.type(within(form).getByLabelText(/email/i), 'shopper@example.com');
            await user.click(within(form).getByRole('button', { name: /continue/i }));

            await waitFor(() => {
                expect(mockGetPasswordLessAccessToken).toHaveBeenCalledWith(
                    expect.anything(),
                    'otp-token-123',
                    'shopper@example.com'
                );
            });
            expect(await within(form).findByRole('alert')).toBeInTheDocument();
        });

        it('binds the magic-link confirm form to the rendered auth context', () => {
            const Stub = createRoutesStub([
                {
                    path: '/global/en-GB/login',
                    Component: () => (
                        <Login
                            loaderData={{
                                mode: 'passwordless',
                                isPasswordlessLoginEnabled: true,
                                isSocialLoginEnabled: false,
                                pageUrl: 'http://localhost/login',
                                guestWishlistCount: 0,
                                confirmEmailToken: 'otp-token-123',
                            }}
                        />
                    ),
                },
            ]);
            render(
                <AllProvidersWrapper>
                    <AuthContext value={{ authContextVersion: 'rendered-context' }}>
                        <Stub initialEntries={['/global/en-GB/login']} />
                    </AuthContext>
                </AllProvidersWrapper>
            );

            const formAction = new URL(
                screen.getByTestId('confirm-magic-link-email').getAttribute('action') ?? '',
                'http://localhost'
            );
            expect(formAction.searchParams.get(AUTH_CONTEXT_QUERY)).toBe('rendered-context');
        });

        it('renders PasswordlessLoginForm when mode is passwordless', () => {
            renderWithAction({
                passwordlessSent: false,
                email: undefined,
                mode: 'passwordless',
                isPasswordlessLoginEnabled: true,
                isSocialLoginEnabled: true,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            expect(screen.getByTestId('passwordless-form')).toBeInTheDocument();
            expect(screen.getByTestId('social-buttons')).toBeInTheDocument();
        });

        it('hides social login buttons when social login is disabled', () => {
            renderWithAction({
                passwordlessSent: false,
                email: undefined,
                mode: 'password',
                isPasswordlessLoginEnabled: false,
                isSocialLoginEnabled: false,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
            expect(screen.queryByTestId('social-buttons')).not.toBeInTheDocument();
        });

        it('displays the localized session-expired message above the form when error is set', () => {
            renderWithAction({
                error: 'errors:api.unauthorized',
                passwordlessSent: false,
                email: undefined,
                mode: 'password',
                isPasswordlessLoginEnabled: false,
                isSocialLoginEnabled: false,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            expect(screen.getByText('errors:api.unauthorized')).toBeInTheDocument();
            // The message appears above the form inputs.
            const errorEl = screen.getByText('errors:api.unauthorized');
            const emailInput = screen.getByLabelText(/email/i);
            expect(errorEl.compareDocumentPosition(emailInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        });

        it('should not show error on initial render', () => {
            renderWithAction({
                passwordlessSent: false,
                email: undefined,
                mode: 'password',
                isPasswordlessLoginEnabled: false,
                isSocialLoginEnabled: true,
                pageUrl: 'http://localhost/login',
                guestWishlistCount: 0,
            });

            expect(screen.queryByText('An error occurred. Please try again.')).not.toBeInTheDocument();
        });
    });
});

// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
describe('Login Route - OAuth app request', () => {
    const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    const REDIRECT = 'com.acme.app://callback';
    const returnUrl = `/api/v1/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: 'app',
        redirect_uri: REDIRECT,
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: 'xyz',
    })}`;
    const context = () => ({ get: vi.fn(), set: vi.fn() });
    const post = (
        fields: Record<string, string>,
        url = `http://localhost:5173/login?returnUrl=${encodeURIComponent(returnUrl)}`
    ) =>
        new Request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(fields).toString(),
        });

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetAppOrigin.mockReturnValue('http://localhost:5173');
        mockBuildUrlFromContext.mockImplementation((to: string) => to);
        mockStripMrtBasePathFromUrl.mockImplementation((to: string) => to);
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true } as never);
        vi.mocked(getOAuthSettings).mockReturnValue({
            enabled: true,
            fallbackCodeTtlSeconds: 60,
            cimd: { enabled: false, allowedHosts: [] },
            schemePrefixes: [],
            clients: [{ clientId: 'app', name: 'Acme', redirectUris: [REDIRECT], kind: 'app' }],
        });
    });

    it('hands the app a SLAS code and leaves the web session, basket and wishlist alone', async () => {
        vi.mocked(finishOAuthPasswordLogin).mockResolvedValue(`${REDIRECT}?code=slas&state=xyz`);

        const result = (await action(
            createActionArgs<Route.ActionArgs>(post({ email: 'a@b.c', password: 'pw' }), context(), {
                pattern: '/login',
            })
        )) as Response;

        expect(result.status).toBe(302);
        expect(result.headers.get('Location')).toBe(`${REDIRECT}?code=slas&state=xyz`);
        expect(result.headers.get('X-Remix-Reload-Document')).toBe('true');
        expect(vi.mocked(finishOAuthPasswordLogin).mock.calls[0][1]).toMatchObject({ codeChallenge: CHALLENGE });
        expect(mockLoginRegisteredUser).not.toHaveBeenCalled();
        expect(mockUpdateAuth).not.toHaveBeenCalled();
        expect(mockMergeBasket).not.toHaveBeenCalled();
    });

    it('answers a generic error when SLAS refuses the credentials', async () => {
        vi.mocked(finishOAuthPasswordLogin).mockRejectedValue(new Error('bad credentials'));

        const result = await action(
            createActionArgs<Route.ActionArgs>(post({ email: 'a@b.c', password: 'pw' }), context(), {
                pattern: '/login',
            })
        );

        expect(result).toEqual({ success: false, error: 'An error occurred. Please try again.' });
    });

    it('expires the guest attempt cookie after a successful OAuth password login', async () => {
        const serialize = vi.fn().mockResolvedValue('sfcc_oauth_guest_attempt=; Path=/; Max-Age=0');
        vi.mocked(guestContextCookie).mockResolvedValue({ serialize } as never);
        vi.mocked(finishOAuthPasswordLogin).mockResolvedValue(`${REDIRECT}?code=slas&state=xyz`);
        const guestReturnUrl = `${returnUrl}&guest=1`;
        const result = (await action(
            createActionArgs<Route.ActionArgs>(
                post({ email: 'a@b.c', password: 'pw', returnUrl: guestReturnUrl }),
                context(),
                { pattern: '/login' }
            )
        )) as Response;
        expect(result.headers.get('Set-Cookie')).toContain('Max-Age=0');
        expect(serialize).toHaveBeenCalledWith('', { maxAge: 0 });
    });

    it('does not fall back to a web login when the request no longer validates', async () => {
        vi.mocked(getOAuthSettings).mockReturnValue({
            enabled: true,
            fallbackCodeTtlSeconds: 60,
            cimd: { enabled: false, allowedHosts: [] },
            schemePrefixes: [],
            clients: [],
        });

        const result = (await action(
            createActionArgs<Route.ActionArgs>(post({ email: 'a@b.c', password: 'pw' }), context(), {
                pattern: '/login',
            })
        )) as Response;

        expect(result.status).toBe(400);
        expect(mockLoginRegisteredUser).not.toHaveBeenCalled();
        expect(finishOAuthPasswordLogin).not.toHaveBeenCalled();
    });

    it('starts social login with the app challenge and no session write', async () => {
        mockAuthorizeIDP.mockResolvedValue({ success: true, redirectUrl: 'https://idp.example/auth' });

        await action(
            createActionArgs<Route.ActionArgs>(
                post({ loginMode: 'social', provider: 'Google', redirectPath: returnUrl }),
                context(),
                { pattern: '/login' }
            )
        );

        expect(mockAuthorizeIDP.mock.calls[0][1]).toMatchObject({ hint: 'Google', codeChallenge: CHALLENGE });
    });

    it('does not send an already signed-in shopper away, and shows the app banner without web-only extras', async () => {
        mockGetAuth.mockReturnValue({
            accessToken: 'valid-token',
            accessTokenExpiry: Date.now() + 10000,
            userType: 'registered',
            customerId: 'customer-123',
        });
        const request = new Request(`http://localhost:5173/login?returnUrl=${encodeURIComponent(returnUrl)}`);

        const result = await loader(createLoaderArgs<Route.LoaderArgs>(request, context(), { pattern: '/login' }));

        if (!isPlainLoaderData(result)) throw new Error('expected plain loader data');
        expect(result.oauth?.appName).toBe('Acme');
        expect(result.oauth?.cancelUrl.startsWith('/api/v1/oauth/continue?')).toBe(true);
        expect(result.isPasswordlessLoginEnabled).toBe(false);
        expect(result.mode).toBe('password');
        expect(result.guestWishlistCount).toBe(0);
    });

    it('offers passwordless and passkey for an app request only when a SLAS secret exists', async () => {
        mockGetAuth.mockReturnValue({});
        vi.mocked(isFallbackCodeAvailable).mockReturnValue(true);
        const request = new Request(`http://localhost:5173/login?returnUrl=${encodeURIComponent(returnUrl)}`);

        const result = await loader(createLoaderArgs<Route.LoaderArgs>(request, context(), { pattern: '/login' }));

        if (!isPlainLoaderData(result)) throw new Error('expected plain loader data');
        expect(result.isPasswordlessLoginEnabled).toBe(true);
        expect(result.oauth?.tokenLogin).toBe(true);
        vi.mocked(isFallbackCodeAvailable).mockReturnValue(false);
    });

    it.each([
        'confirm-email',
        'verification-error',
        'remembered-email-mismatch',
    ])('preserves OAuth context for magic-link %s', async (caseName) => {
        mockGetAuth.mockReturnValue({ userType: 'guest' });
        mockGetPasswordLessAccessToken.mockRejectedValue(
            new Error(
                caseName === 'remembered-email-mismatch' ? 'login_id does not match stored login_id' : 'invalid token'
            )
        );
        const email = caseName === 'verification-error' ? '&email=test%40example.com' : '';
        const request = new Request(
            `http://localhost:5173/login?token=abc&returnUrl=${encodeURIComponent(returnUrl)}${email}`,
            caseName === 'remembered-email-mismatch'
                ? { headers: { Cookie: 'cc-pwdless-email_TestSite=test%40example.com' } }
                : undefined
        );
        const result = await loader(createLoaderArgs<Route.LoaderArgs>(request, context(), { pattern: '/login' }));
        const data = result && typeof result === 'object' && 'data' in result ? result.data : result;
        expect(data).toMatchObject({ oauth: { appName: 'Acme' } });
    });

    it('leaves a normal login untouched', async () => {
        mockGetAuth.mockReturnValue({});
        const request = new Request('http://localhost:5173/login');

        const result = await loader(createLoaderArgs<Route.LoaderArgs>(request, context(), { pattern: '/login' }));

        if (!isPlainLoaderData(result)) throw new Error('expected plain loader data');
        expect(result.oauth).toBeNull();
        expect(result.isPasswordlessLoginEnabled).toBe(true);
    });

    it.each([
        ['unknown client', returnUrl.replace('client_id=app', 'client_id=unknown')],
        [
            'unregistered redirect',
            returnUrl.replace(encodeURIComponent(REDIRECT), encodeURIComponent('com.other://callback')),
        ],
    ])('rejects %s before rendering OAuth login data', async (_label, invalidReturnUrl) => {
        mockGetAuth.mockReturnValue({});
        const request = new Request(`http://localhost:5173/login?returnUrl=${encodeURIComponent(invalidReturnUrl)}`);
        const result = await loader(createLoaderArgs<Route.LoaderArgs>(request, context(), { pattern: '/login' }));
        if (!isPlainLoaderData(result)) throw new Error('expected plain loader data');
        expect(result.oauth).toBeNull();
    });
});
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

describe('login home redirects with real site URL construction', () => {
    const context = createTestContext({
        locale: 'pl-PL',
        appConfig: { url: { prefix: '/:siteId/:localeId' } },
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        const config = await vi.importActual<typeof import('@salesforce/storefront-next-runtime/config')>(
            '@salesforce/storefront-next-runtime/config'
        );
        const urls = await vi.importActual<typeof import('@/lib/url.server')>('@/lib/url.server');
        mockGetConfig.mockImplementation((provider) => {
            const app = config.getConfig(provider);
            return {
                ...app,
                features: { ...app.features, passkey: { ...app.features.passkey, enabled: true } },
            };
        });
        mockBuildUrlFromContext.mockImplementation(urls.buildUrlFromContext);
        mockGetAuth.mockReturnValue({ userType: 'guest' });
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        mockMergeBasket.mockResolvedValue(undefined);
    });

    it('preserves the non-default locale for an already authenticated shopper', async () => {
        mockGetAuth.mockReturnValue({
            accessToken: 'registered-token',
            accessTokenExpiry: Date.now() + 10000,
            userType: 'registered',
            customerId: 'customer-123',
        });
        const response = await loader(
            createLoaderArgs<Route.LoaderArgs>(new Request('http://localhost/global/pl-PL/login'), context, {
                pattern: '/:siteId/:localeId/login',
            })
        );

        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(302);
        expect((response as Response).headers.get('Location')).toBe('/global/pl-PL/');
    });

    it('preserves the non-default locale and document navigation after standard login', async () => {
        mockGetAuth.mockReturnValue({ userType: 'registered', customerId: 'customer-123', accessToken: 'token' });
        mockLoginRegisteredUser.mockResolvedValue({ success: true });
        const request = new Request('http://localhost/global/pl-PL/login', {
            method: 'POST',
            body: new URLSearchParams({ email: 'shopper@example.com', password: 'Test123!', loginMode: 'password' }),
        });
        const response = await action(
            createActionArgs<Route.ActionArgs>(request, context, { pattern: '/:siteId/:localeId/login' })
        );

        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(302);
        expect((response as Response).headers.get('Location')).toBe('/global/pl-PL/');
        expect((response as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
    });

    it('preserves the non-default locale and clears the remembered email after passwordless login', async () => {
        const cookies = await vi.importActual<typeof import('@/lib/cookie-utils.server')>('@/lib/cookie-utils.server');
        // Keep the production serializer so the clear helper must override the remembered email's max age.
        vi.mocked(createCookie).mockImplementationOnce(cookies.createCookie);
        mockGetPasswordLessAccessToken.mockResolvedValue({ access_token: 'registered-token' } as any);
        const request = new Request('http://localhost/global/pl-PL/login', {
            method: 'POST',
            body: new URLSearchParams({
                loginMode: 'magicLinkConfirm',
                token: 'otp-token',
                email: 'shopper@example.com',
            }),
        });
        const response = await action(
            createActionArgs<Route.ActionArgs>(request, context, { pattern: '/:siteId/:localeId/login' })
        );

        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(302);
        expect((response as Response).headers.get('Location')).toBe('/global/pl-PL/');
        const clearedCookie = (response as Response).headers
            .getSetCookie()
            .find((cookie) => cookie.startsWith('cc-pwdless-email_RefArchGlobal='));
        expect(clearedCookie?.split('; ')).toEqual(
            expect.arrayContaining(['cc-pwdless-email_RefArchGlobal=', 'Max-Age=0', 'Path=/'])
        );
    });
});
