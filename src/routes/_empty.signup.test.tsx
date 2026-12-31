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
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, createRoutesStub, RouterProvider } from 'react-router';
import Signup, { loader, action } from './_empty.signup';
import { registerCustomer } from '@/lib/api/auth/register.server';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { isPasswordValid } from '@/lib/utils';
import { getAuth, authorizePasswordless, requestOtp } from '@/middlewares/auth.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import {
    SiteProvider,
    siteContext,
    createSiteSettings,
    resolveSiteContext,
} from '@salesforce/storefront-next-runtime/site-context';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { createTestContext } from '@/lib/test-utils';
import { getLoginPreferences } from '@/lib/login-preferences.server';
// @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
// oxlint-disable-next-line import/no-namespace -- vi.spyOn requires namespace import
import * as oauthLogin from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
// @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
import { captureGuestWishlistSnapshot, mergeWishlist } from '@/lib/api/wishlist.server';
import type { Route } from '../+types/root';
import type { Route as SignupRoute } from './+types/_empty.signup';
import { createActionArgs, createLoaderArgs } from '@/lib/test-utils/loader-action-args';
import type { AppConfig } from '@/types/config';

const { t } = getTranslation();

// Mock the auth API
vi.mock('@/lib/api/auth/register.server', () => ({
    registerCustomer: vi.fn(),
}));

vi.mock('@/lib/api/wishlist.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/api/wishlist.server')>();
    return {
        ...actual,
        captureGuestWishlistSnapshot: vi.fn().mockResolvedValue(null),
        mergeWishlist: vi.fn(),
    };
});

// Mock utils
vi.mock('@/lib/utils', async () => {
    const actual = await vi.importActual('@/lib/utils');
    return {
        ...actual,
        isPasswordValid: vi.fn(),
    };
});

// Mock auth middleware
vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(),
    authorizePasswordless: vi.fn(),
    requestOtp: vi.fn(),
}));

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>();
    return {
        ...actual,
        getConfig: vi.fn(),
    };
});

vi.mock('@/lib/login-preferences.server', () => ({
    getLoginPreferences: vi.fn(),
}));

vi.mock('@/middlewares/auth.utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/middlewares/auth.utils')>();
    return {
        ...actual,
        isTrackingConsentEnabled: vi.fn(() => false),
    };
});

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    })),
}));

// Mock OTP modal to expose props for assertion
vi.mock('@/components/login/otp-modal', () => ({
    __esModule: true,
    default: ({
        isOpen,
        onClose,
        onSuccess,
        onResendCode,
        verifyActionUrl,
    }: {
        isOpen: boolean;
        onClose: () => void;
        onSuccess: () => void;
        onResendCode?: () => Promise<void>;
        verifyActionUrl?: string;
    }) =>
        isOpen ? (
            <div data-testid="otp-modal" data-verify-action-url={verifyActionUrl}>
                <button onClick={onClose}>Close</button>
                <button onClick={onSuccess}>Complete verification</button>
                {onResendCode && <button onClick={() => void onResendCode()}>Resend</button>}
            </div>
        ) : null,
}));

// Mock PasswordRequirement component to avoid needing to deal with its complexity
vi.mock('@/components/password-requirements', () => ({
    PasswordRequirement: () => null,
}));

const mockNavigate = vi.fn();
let useRealNavigate = false;
vi.mock('@/hooks/use-navigate', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/use-navigate')>();
    return { useNavigate: () => (useRealNavigate ? actual.useNavigate() : mockNavigate) };
});

const defaultLoaderData = {
    showOTPModal: false,
    email: '',
    firstName: '',
    lastName: '',
    returnUrl: '/',
    isPasswordlessEnabled: false,
    otpLength: 6,
    registrationMode: '',
};

// Helper to render with createRoutesStub (provides full data router context for Form/Link components)
const renderWithRoutesStub = (
    loaderData: {
        showOTPModal: boolean;
        email: string;
        firstName: string;
        lastName: string;
        returnUrl: string;
        isPasswordlessEnabled: boolean;
        otpLength: number;
        registrationMode: string;
        oauth?: boolean;
    } = defaultLoaderData
) => {
    const WrappedComponent = () => <Signup loaderData={loaderData} />;
    const Stub = createRoutesStub([
        {
            path: '/',
            Component: WrappedComponent,
        },
    ]);
    return render(
        <AllProvidersWrapper>
            <Stub initialEntries={['/']} />
        </AllProvidersWrapper>
    );
};

const mockRegisterCustomer = vi.mocked(registerCustomer);
const mockIsPasswordValid = vi.mocked(isPasswordValid);
const mockGetAuth = vi.mocked(getAuth);
const mockGetConfig = vi.mocked(getConfig);
const mockGetLoginPreferences = vi.mocked(getLoginPreferences);

describe('signup route', () => {
    const mockContext = createTestContext();

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetConfig.mockReturnValue({
            commerce: { api: {} },
            features: { passwordlessLogin: { mode: 'email' } },
            auth: { otpLength: 6 },
        } as any);
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: false });
        mockNavigate.mockReset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('loader', () => {
        // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        it('does not validate OAuth context when no return URL was supplied', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' } as any);
            const validate = vi.spyOn(oauthLogin, 'readPendingOAuthRequest');
            const request = new Request('http://localhost/signup');
            const result = await loader({
                request,
                url: new URL(request.url),
                params: { siteId: 'global', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            });
            expect(result).toMatchObject({ oauth: false, returnUrl: '/' });
            expect(validate).not.toHaveBeenCalled();
        });
        it('starts OAuth validation without waiting for login preferences', async () => {
            mockGetAuth.mockReturnValue({ userType: 'guest' } as any);
            let finishPreferences!: (value: { emailVerificationEnabled: boolean }) => void;
            mockGetLoginPreferences.mockReturnValueOnce(
                new Promise((resolve) => {
                    finishPreferences = resolve;
                })
            );
            const validate = vi.spyOn(oauthLogin, 'readPendingOAuthRequest').mockResolvedValue(null);
            const request = new Request('http://localhost/signup?returnUrl=%2Fapi%2Fv1%2Foauth%2Fauthorize');
            const loading = loader({
                request,
                url: new URL(request.url),
                params: { siteId: 'global', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            });
            try {
                expect(validate).toHaveBeenCalledOnce();
            } finally {
                finishPreferences({ emailVerificationEnabled: false });
                await loading;
            }
        });
        it.each([
            ['app', 'com.acme.app://callback', true],
            ['unknown', 'com.acme.app://callback', false],
            ['app', 'com.acme.app://other', false],
        ])('validates OAuth context for registration: %s %s', async (clientId, redirectUri, valid) => {
            mockGetAuth.mockReturnValue({ userType: 'guest' } as any);
            mockGetConfig.mockReturnValue({
                auth: { otpLength: 6 },
                security: {
                    oauth: {
                        enabled: true,
                        schemePrefixes: ['com.acme'],
                        clients: [{ clientId: 'app', name: 'App', redirectUris: ['com.acme.app://callback'] }],
                    },
                },
            } as any);
            const returnUrl = `/api/v1/oauth/authorize?${new URLSearchParams({
                response_type: 'code',
                client_id: clientId,
                redirect_uri: redirectUri,
                code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
                code_challenge_method: 'S256',
            })}`;
            const request = new Request(`http://localhost/signup?returnUrl=${encodeURIComponent(returnUrl)}`);
            const result = await loader({
                request,
                url: new URL(request.url),
                params: { siteId: 'global', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            });
            expect(result).toMatchObject({ oauth: valid, returnUrl });
        });
        // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
        it('should redirect to home when user is already registered', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'registered',
            } as any);

            const mockRequest = new Request('http://localhost/signup');
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            expect(mockGetAuth).toHaveBeenCalledWith(mockContext);
            expect(result).toBeInstanceOf(Response);
            if (result instanceof Response) {
                expect(result.status).toBe(302);
                expect(result.headers.get('Location')).toBe('/');
            }
        });

        it('should return loader data when user is not registered', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'guest',
            } as any);
            const mockRequest = new Request('http://localhost/signup');
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            expect(result).toMatchObject({
                showOTPModal: false,
                email: '',
                firstName: '',
                lastName: '',
                returnUrl: '/',
                isPasswordlessEnabled: false,
                otpLength: 6,
                registrationMode: '',
            });
        });

        it('should not redirect when registered user has otp=true in URL', async () => {
            mockGetAuth.mockReturnValue({ userType: 'registered' } as any);

            const mockRequest = new Request('http://localhost/signup?otp=true');
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            // Returns a loader data object instead of a redirect response
            expect(result).not.toBeInstanceOf(Response);
            expect(result).toMatchObject({
                showOTPModal: true,
            });
        });

        it('should read firstName, lastName, email, and returnUrl from URL params', async () => {
            const mockRequest = new Request(
                'http://localhost/signup?otp=true&email=test%40example.com&firstName=Jane&lastName=Smith&returnUrl=%2Fcheckout'
            );
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            expect(result).toMatchObject({
                showOTPModal: true,
                email: 'test@example.com',
                firstName: 'Jane',
                lastName: 'Smith',
                returnUrl: '/checkout',
            });
        });

        it('should read registrationMode from URL params', async () => {
            mockGetAuth.mockReturnValue({ userType: 'registered' } as any);

            const mockRequest = new Request(
                'http://localhost/signup?otp=true&email=test%40example.com&registrationMode=password'
            );
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            expect(result).toMatchObject({
                registrationMode: 'password',
            });
        });

        it('should set isPasswordlessEnabled true when emailVerificationEnabled is true in login preferences', async () => {
            mockGetAuth.mockReturnValue({
                userType: 'guest',
            } as any);
            mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });

            const mockRequest = new Request('http://localhost/signup');
            const args = {
                request: mockRequest,
                url: new URL(mockRequest.url),
                params: { siteId: 'test-site', localeId: 'en-US' },
                context: mockContext,
                pattern: 'signup',
            };

            const result = await loader(args);

            expect(mockGetAuth).toHaveBeenCalledWith(mockContext);
            expect(result).toMatchObject({ isPasswordlessEnabled: true });
        });
    });

    it('preserves validated OAuth context in the sign-in link', () => {
        const returnUrl = '/api/v1/oauth/authorize?client_id=app';
        renderWithRoutesStub({ ...defaultLoaderData, returnUrl, oauth: true });
        const href = screen.getByText(t('signup:signIn')).closest('a')?.getAttribute('href') ?? '';
        expect(new URL(href, 'http://localhost').searchParams.get('returnUrl')).toBe(returnUrl);
    });

    describe('action', () => {
        beforeEach(() => {
            mockGetAuth.mockReturnValue({
                userType: 'guest',
                customerId: 'test-customer-123',
            } as any);
        });

        describe('validation errors', () => {
            it('should return error when firstName is missing', async () => {
                const formData = new URLSearchParams();
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when lastName is missing', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when email is missing', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when password is missing', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when confirmPassword is missing', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when passwords do not match', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Different123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:passwordsDoNotMatch'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });

            it('should return error when password is not secure', async () => {
                mockIsPasswordValid.mockReturnValue(false);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'weak');
                formData.append('confirmPassword', 'weak');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(mockIsPasswordValid).toHaveBeenCalledWith('weak');
                expect(result).toEqual({
                    error: t('signup:passwordNotSecure'),
                });
                expect(mockRegisterCustomer).not.toHaveBeenCalled();
            });
        });

        describe('successful registration', () => {
            it('should redirect to home on successful registration', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(mockIsPasswordValid).toHaveBeenCalledWith('Test123!');
                expect(mockRegisterCustomer).toHaveBeenCalledWith(mockContext, {
                    customer: {
                        firstName: 'John',
                        lastName: 'Doe',
                        login: 'test@example.com',
                        email: 'test@example.com',
                    },
                    password: 'Test123!',
                });
                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    expect(result.status).toBe(302);
                    expect(result.headers.get('Location')).toBe('/');
                }
            });

            it('should redirect to returnUrl when provided on successful registration', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup?returnUrl=/checkout', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(mockRegisterCustomer).toHaveBeenCalled();
                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    expect(result.status).toBe(302);
                    expect(result.headers.get('Location')).toBe('/checkout');
                }
            });

            it('should not redirect to external returnUrl on successful registration (open redirect prevention)', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup?returnUrl=https://evil.com', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    const location = result.headers.get('Location') ?? '';
                    expect(location).not.toContain('evil.com');
                    expect(result.headers.get('Location')).toBe('/');
                }
            });
        });

        describe('failed registration', () => {
            it.each([
                ['STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', 503],
                ['STORE_CHANGE_CONFIRMATION_REQUIRED', 409],
            ] as const)('preserves %s from registration auto-login', async (code, status) => {
                mockRegisterCustomer.mockRejectedValueOnce(new CommerceContextError(code, status));
                const request = new Request('http://localhost/signup', {
                    method: 'POST',
                    body: new URLSearchParams({
                        firstName: 'Jane',
                        lastName: 'Doe',
                        email: 'shopper@example.com',
                        password: 'SecurePassword123!',
                        confirmPassword: 'SecurePassword123!',
                    }),
                });

                const completion = action({ request, context: mockContext } as Parameters<typeof action>[0]);
                await expect(completion).rejects.toBeInstanceOf(Response);
                const result: unknown = await completion.catch((error: unknown) => error);
                expect(result).toBeInstanceOf(Response);
                if (!(result instanceof Response)) throw new Error('Expected commerce reconciliation response');
                expect(result.status).toBe(status);
                expect(result.headers.get('Cache-Control')).toBe('private, no-store');
                expect(await result.json()).toMatchObject({ success: false, code });
            });

            it('should return error on registration failure', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: false, error: 'Email already exists' } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(mockRegisterCustomer).toHaveBeenCalled();
                expect(result).toEqual({
                    error: 'Email already exists',
                });
            });

            it('should return generic error when registration fails without specific error', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: false } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('errors:genericTryAgain'),
                });
            });
        });

        describe('passwordless registration enabled', () => {
            const mockAuthorizePasswordless = vi.mocked(authorizePasswordless);
            const mockRequestOtp = vi.mocked(requestOtp);

            beforeEach(() => {
                mockGetConfig.mockReturnValue({
                    features: { passwordlessLogin: { mode: 'email' } },
                } as any);
                mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
                mockRequestOtp.mockResolvedValue(undefined);
            });

            it('should call passwordless authorize with registerCustomer: true', async () => {
                mockAuthorizePasswordless.mockResolvedValue(undefined as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('registrationMode', 'passwordless');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                await action(args);

                expect(mockAuthorizePasswordless).toHaveBeenCalledWith(
                    mockContext,
                    expect.objectContaining({
                        userid: 'test@example.com',
                        registerCustomer: true,
                        firstName: 'John',
                        lastName: 'Doe',
                    })
                );
            });

            it('should redirect back to the same page with expected query params', async () => {
                mockAuthorizePasswordless.mockResolvedValue(undefined as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('registrationMode', 'passwordless');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    const location = result.headers.get('Location');
                    const url = new URL(location as string, 'http://localhost');
                    expect(url.pathname).toBe('/signup');
                    expect(url.searchParams.get('otp')).toBe('true');
                    expect(url.searchParams.get('email')).toBe('test@example.com');
                    expect(url.searchParams.get('firstName')).toBe('John');
                    expect(url.searchParams.get('lastName')).toBe('Doe');
                    expect(url.searchParams.get('returnUrl')).toBe('/');
                    expect(url.searchParams.get('registrationMode')).toBe('passwordless');
                    // The magic link doesn't carry the email, so the landing page reads it from this cookie
                    const setCookie = result.headers.get('Set-Cookie');
                    expect(setCookie).toMatch(/cc-pwdless-email_[^=]+=test%40example\.com/);
                    expect(setCookie).toContain('HttpOnly');
                }
            });

            it('should include returnUrl in redirect when provided', async () => {
                mockAuthorizePasswordless.mockResolvedValue(undefined as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('registrationMode', 'passwordless');

                const mockRequest = new Request('http://localhost/signup?returnUrl=%2Fcheckout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    const location = result.headers.get('Location');
                    const url = new URL(location as string, 'http://localhost');
                    expect(url.searchParams.get('returnUrl')).toBe('/checkout');
                }
            });

            it('should return error when required fields are missing in passwordless mode', async () => {
                const formData = new URLSearchParams();
                formData.append('email', 'test@example.com');
                formData.append('registrationMode', 'passwordless');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(result).toEqual({ error: t('signup:allFieldsRequired') });
                expect(mockAuthorizePasswordless).not.toHaveBeenCalled();
            });

            it('should return error when passwordless authorize throws', async () => {
                mockAuthorizePasswordless.mockRejectedValue(new Error('API Error 404: Not Found'));

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('registrationMode', 'passwordless');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(result).toHaveProperty('error');
                expect(mockAuthorizePasswordless).toHaveBeenCalled();
            });

            it('should redirect to OTP page for password registration', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');
                formData.append('registrationMode', 'password');

                const mockRequest = new Request('http://localhost/signup?returnUrl=/checkout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(mockAuthorizePasswordless).not.toHaveBeenCalled();
                expect(mockRegisterCustomer).toHaveBeenCalledWith(mockContext, {
                    customer: {
                        firstName: 'John',
                        lastName: 'Doe',
                        login: 'test@example.com',
                        email: 'test@example.com',
                    },
                    password: 'Test123!',
                });
                expect(mockRequestOtp).toHaveBeenCalledWith(mockContext, { email: 'test@example.com' });
                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    const location = result.headers.get('Location');
                    const url = new URL(location as string, 'http://localhost');
                    expect(url.searchParams.get('otp')).toBe('true');
                    expect(url.searchParams.get('email')).toBe('test@example.com');
                    expect(url.searchParams.get('returnUrl')).toBe('/checkout');
                    expect(url.searchParams.get('registrationMode')).toBe('password');
                }
            });

            it('should redirect to returnUrl when OTP request fails after password registration', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);
                mockRequestOtp.mockRejectedValue(new Error('OTP service unavailable'));

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');
                formData.append('registrationMode', 'password');

                const mockRequest = new Request('http://localhost/signup?returnUrl=/checkout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: formData.toString(),
                });

                const result = await action({
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                });

                expect(mockRegisterCustomer).toHaveBeenCalled();
                expect(mockRequestOtp).toHaveBeenCalled();
                expect(result).toBeInstanceOf(Response);
                if (result instanceof Response) {
                    expect(result.status).toBe(302);
                    expect(result.headers.get('Location')).toBe('/checkout');
                }
            });
        });

        describe('edge cases', () => {
            it('should handle empty string fields as missing', async () => {
                const formData = new URLSearchParams();
                formData.append('firstName', '');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:allFieldsRequired'),
                });
            });

            it('should handle special characters in email', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test+user@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                await action(args);

                expect(mockRegisterCustomer).toHaveBeenCalledWith(mockContext, {
                    customer: {
                        firstName: 'John',
                        lastName: 'Doe',
                        login: 'test+user@example.com',
                        email: 'test+user@example.com',
                    },
                    password: 'Test123!',
                });
            });

            it('should handle special characters in names', async () => {
                mockIsPasswordValid.mockReturnValue(true);
                mockRegisterCustomer.mockResolvedValue({ success: true } as any);

                const formData = new URLSearchParams();
                formData.append('firstName', "O'Brien");
                formData.append('lastName', 'de la Cruz');
                formData.append('email', 'test@example.com');
                formData.append('password', 'Test123!');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                await action(args);

                expect(mockRegisterCustomer).toHaveBeenCalledWith(mockContext, {
                    customer: {
                        firstName: "O'Brien",
                        lastName: 'de la Cruz',
                        login: 'test@example.com',
                        email: 'test@example.com',
                    },
                    password: 'Test123!',
                });
            });

            it('should not trim whitespace from passwords', async () => {
                // Passwords with whitespace should not match if one has spaces
                const formData = new URLSearchParams();
                formData.append('firstName', 'John');
                formData.append('lastName', 'Doe');
                formData.append('email', 'test@example.com');
                formData.append('password', ' Test123! ');
                formData.append('confirmPassword', 'Test123!');

                const mockRequest = new Request('http://localhost/signup', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: formData.toString(),
                });

                const args = {
                    request: mockRequest,
                    url: new URL(mockRequest.url),
                    params: { siteId: 'test-site', localeId: 'en-US' },
                    context: mockContext,
                    pattern: 'signup',
                };

                const result = await action(args);

                expect(result).toEqual({
                    error: t('signup:passwordsDoNotMatch'),
                });
            });
        });
    });

    describe('Component', () => {
        beforeEach(() => {
            // For component tests, ensure user is not already registered
            mockGetAuth.mockReturnValue({
                userType: 'guest',
                customerId: 'test-customer-123',
            } as any);
        });

        it('should render form with all required elements', () => {
            renderWithRoutesStub();

            // Title and subtitle
            expect(screen.getByText(t('signup:title'))).toBeInTheDocument();
            expect(screen.getByText(t('signup:subtitle'))).toBeInTheDocument();

            // Form fields (with required-indicator asterisk)
            expect(screen.getByLabelText(/^First Name/)).toBeInTheDocument();
            expect(screen.getByLabelText(/^Last Name/)).toBeInTheDocument();
            expect(screen.getByLabelText(/^Email/)).toBeInTheDocument();
            expect(screen.getByLabelText(/^Password/)).toBeInTheDocument();
            expect(screen.getByLabelText(/^Confirm Password/)).toBeInTheDocument();

            // Submit button
            expect(screen.getByRole('button', { name: t('signup:form.createAccountButton') })).toBeInTheDocument();

            // Sign in link
            expect(screen.getByText(/Have an account?/i)).toBeInTheDocument();
            expect(screen.getByText(t('signup:signIn'))).toBeInTheDocument();
            const signInLink = screen.getByText(t('signup:signIn')).closest('a');
            expect(signInLink).toHaveAttribute('href', '/global/en-GB/login');
        });

        it('should display error when form submission fails', async () => {
            const user = userEvent.setup();
            const errorMessage = 'Email already exists';
            mockIsPasswordValid.mockReturnValue(true);
            mockRegisterCustomer.mockResolvedValue({ success: false, error: errorMessage } as any);

            const WrappedComponent = () => <Signup loaderData={defaultLoaderData} />;
            const Stub = createRoutesStub([
                {
                    path: '/',
                    Component: WrappedComponent,
                    action: async ({ request }) =>
                        action({
                            request,
                            params: { siteId: 'test-site', localeId: 'en-US' },
                            context: mockContext,
                        } as any),
                },
            ]);
            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            // Fill out the form
            await user.type(screen.getByLabelText(/^First Name/), 'John');
            await user.type(screen.getByLabelText(/^Last Name/), 'Doe');
            await user.type(screen.getByLabelText(/^Email/), 'test@example.com');
            await user.type(screen.getByLabelText(/^Password/), 'Test123!');
            await user.type(screen.getByLabelText(/^Confirm Password/), 'Test123!');

            // Submit the form
            const submitButton = screen.getByRole('button', { name: t('signup:form.createAccountButton') });
            await user.click(submitButton);

            // Wait for error to appear
            await waitFor(() => {
                expect(screen.getByText(errorMessage)).toBeInTheDocument();
            });
        });

        it('should display validation error when passwords do not match', async () => {
            const user = userEvent.setup();
            mockIsPasswordValid.mockReturnValue(true);

            const WrappedSignup = () => <Signup loaderData={defaultLoaderData} />;
            const Stub = createRoutesStub([
                {
                    path: '/',
                    Component: WrappedSignup,
                    action: async ({ request }) =>
                        action({
                            request,
                            params: { siteId: 'test-site', localeId: 'en-US' },
                            context: mockContext,
                        } as any),
                },
            ]);
            render(
                <AllProvidersWrapper>
                    <Stub initialEntries={['/']} />
                </AllProvidersWrapper>
            );

            // Fill out the form with mismatched passwords
            await user.type(screen.getByLabelText(/^First Name/), 'John');
            await user.type(screen.getByLabelText(/^Last Name/), 'Doe');
            await user.type(screen.getByLabelText(/^Email/), 'test@example.com');
            await user.type(screen.getByLabelText(/^Password/), 'Test123!');
            await user.type(screen.getByLabelText(/^Confirm Password/), 'Different123!');

            // Submit the form
            const submitButton = screen.getByRole('button', { name: t('signup:form.createAccountButton') });
            await user.click(submitButton);

            // Wait for error to appear
            await waitFor(() => {
                expect(screen.getByText(t('signup:passwordsDoNotMatch'))).toBeInTheDocument();
            });
        });

        it('should not show error on initial render', () => {
            renderWithRoutesStub();

            // No error should be visible initially
            expect(screen.queryByText(/error/i)).not.toBeInTheDocument();
        });

        describe('OTP modal', () => {
            it('keeps validated OAuth context when a passwordless registration modal is closed', async () => {
                const user = userEvent.setup();
                const returnUrl = '/api/v1/oauth/authorize?client_id=app';
                renderWithRoutesStub({
                    ...defaultLoaderData,
                    showOTPModal: true,
                    returnUrl,
                    oauth: true,
                    isPasswordlessEnabled: true,
                    registrationMode: 'passwordless',
                });
                await user.click(await screen.findByRole('button', { name: 'Close' }));
                const destination = new URL(mockNavigate.mock.calls[0][0], 'http://localhost');
                expect(destination.pathname).toBe('/signup');
                expect(destination.searchParams.get('returnUrl')).toBe(returnUrl);
            });
            it('should not show OTP modal on initial render', () => {
                renderWithRoutesStub();

                expect(screen.queryByTestId('otp-modal')).not.toBeInTheDocument();
            });

            it('should show OTP modal when loader returns showOTPModal:true', async () => {
                renderWithRoutesStub({ ...defaultLoaderData, showOTPModal: true });

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });
            });

            it('should navigate to /signup instead of returnUrl when OTP modal is closed in passwordless mode', async () => {
                const user = userEvent.setup();

                renderWithRoutesStub({
                    ...defaultLoaderData,
                    showOTPModal: true,
                    returnUrl: '/checkout',
                    isPasswordlessEnabled: true,
                    registrationMode: 'passwordless',
                });

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });

                await user.click(screen.getByRole('button', { name: 'Close' }));

                expect(mockNavigate).toHaveBeenCalledWith('/signup');
            });

            it('should pass /action/otp-verify URL to OTP modal for password registration', async () => {
                renderWithRoutesStub({
                    ...defaultLoaderData,
                    showOTPModal: true,
                    registrationMode: 'password',
                });

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });

                expect(screen.getByTestId('otp-modal')).toHaveAttribute('data-verify-action-url', '/action/otp-verify');
            });

            it('should pass /action/verify-passwordless-otp URL to OTP modal for passwordless registration', async () => {
                renderWithRoutesStub({
                    ...defaultLoaderData,
                    showOTPModal: true,
                    registrationMode: 'passwordless',
                });

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });

                expect(screen.getByTestId('otp-modal')).toHaveAttribute(
                    'data-verify-action-url',
                    '/action/verify-passwordless-otp'
                );
            });

            it('should resend OTP via /action/otp-request for password registration', async () => {
                const user = userEvent.setup();
                const otpRequestAction = vi.fn(() => Response.json({ success: true }));

                const loaderData = {
                    ...defaultLoaderData,
                    showOTPModal: true,
                    email: 'test@example.com',
                    registrationMode: 'password',
                };
                const WrappedComponent = () => <Signup loaderData={loaderData} />;
                const Stub = createRoutesStub([
                    {
                        path: '/',
                        Component: WrappedComponent,
                    },
                    {
                        path: '/action/otp-request',
                        action: otpRequestAction,
                    },
                ]);
                render(
                    <AllProvidersWrapper>
                        <Stub initialEntries={['/']} />
                    </AllProvidersWrapper>
                );

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });

                await user.click(screen.getByRole('button', { name: 'Resend' }));

                await waitFor(() => {
                    expect(otpRequestAction).toHaveBeenCalled();
                });

                const actionArgs = (otpRequestAction.mock.calls as any)[0][0] as Route.ActionArgs;
                const formData = await actionArgs.request.formData();
                expect(formData.get('email')).toBe('test@example.com');
            });

            it('should resend OTP via POST to current page for passwordless registration', async () => {
                const user = userEvent.setup();
                const signupAction = vi.fn(() => Response.json({ success: true }));

                const loaderData = {
                    ...defaultLoaderData,
                    showOTPModal: true,
                    email: 'test@example.com',
                    firstName: 'John',
                    lastName: 'Doe',
                    registrationMode: 'passwordless',
                };
                const WrappedComponent = () => <Signup loaderData={loaderData} />;
                const Stub = createRoutesStub([
                    {
                        path: '/',
                        Component: WrappedComponent,
                        action: signupAction,
                    },
                ]);
                render(
                    <AllProvidersWrapper>
                        <Stub initialEntries={['/']} />
                    </AllProvidersWrapper>
                );

                await waitFor(() => {
                    expect(screen.getByTestId('otp-modal')).toBeInTheDocument();
                });

                await user.click(screen.getByRole('button', { name: 'Resend' }));

                await waitFor(() => {
                    expect(signupAction).toHaveBeenCalled();
                });

                const actionArgs = (signupAction.mock.calls as any)[0][0] as Route.ActionArgs;
                const formData = await actionArgs.request.formData();
                expect(formData.get('email')).toBe('test@example.com');
                expect(formData.get('firstName')).toBe('John');
                expect(formData.get('lastName')).toBe('Doe');
                expect(formData.get('registrationMode')).toBe('passwordless');
            });
        });
    });
});

describe('signup server redirects with site context', () => {
    const context = createTestContext({
        locale: 'pl-PL',
        appConfig: { url: { prefix: '/:siteId/:localeId' } },
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        const config = await vi.importActual<typeof import('@salesforce/storefront-next-runtime/config')>(
            '@salesforce/storefront-next-runtime/config'
        );
        const utils = await vi.importActual<typeof import('@/lib/utils')>('@/lib/utils');
        mockGetConfig.mockImplementation(config.getConfig);
        mockIsPasswordValid.mockImplementation(utils.isPasswordValid);
        mockGetAuth.mockReturnValue({ userType: 'guest', trackingConsent: '0' } as any);
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: false });
        mockRegisterCustomer.mockResolvedValue({ success: true } as any);
        vi.mocked(captureGuestWishlistSnapshot).mockResolvedValue(null);
        vi.mocked(requestOtp).mockReset();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    // @sfdc-extension-block-start SFDC_EXT_GRAPHQL_TRANSPORT_HTTP
    it.each([
        'guest',
        'registered',
    ])('preserves a validated OAuth return URL for a %s browser under site and MRT prefixes', async (userType) => {
        mockGetAuth.mockReturnValue({ userType } as any);
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const oauthContext = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix: '/:siteId/:localeId', excludeRoutes: ['/api/v1/oauth/**'] },
                security: {
                    oauth: {
                        enabled: true,
                        schemePrefixes: ['com.acme'],
                        clients: [{ clientId: 'app', name: 'App', redirectUris: ['com.acme.app://callback'] }],
                    },
                },
            },
        });
        const target = `/api/v1/oauth/authorize?${new URLSearchParams({
            response_type: 'code',
            client_id: 'app',
            redirect_uri: 'com.acme.app://callback',
            code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            code_challenge_method: 'S256',
            state: 'test',
        })}`;
        const request = new Request(
            `http://localhost/shop/global/pl-PL/signup?${new URLSearchParams({ returnUrl: `/shop${target}` })}`
        );
        const result = await loader(
            createLoaderArgs<SignupRoute.LoaderArgs>(request, oauthContext, {
                params: { siteId: 'global', localeId: 'pl-PL' },
                pattern: '/:siteId/:localeId/signup',
            })
        );
        expect(result).toMatchObject({ oauth: true, returnUrl: target });
    });
    it.each([
        'success',
        'otp-failure',
    ])('preserves the OAuth resource redirect after registration: %s', async (flow) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: flow === 'otp-failure' });
        if (flow === 'otp-failure') vi.mocked(requestOtp).mockRejectedValue(new Error('unavailable'));
        const oauthContext = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix: '/:siteId/:localeId', excludeRoutes: ['/api/v1/oauth/**'] },
                security: {
                    oauth: {
                        enabled: true,
                        schemePrefixes: ['com.acme'],
                        clients: [{ clientId: 'app', name: 'App', redirectUris: ['com.acme.app://callback'] }],
                    },
                },
            },
        });
        const target = `/api/v1/oauth/authorize?${new URLSearchParams({
            response_type: 'code',
            client_id: 'app',
            redirect_uri: 'com.acme.app://callback',
            code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            code_challenge_method: 'S256',
            state: 'test',
        })}`;
        const request = new Request(
            `http://localhost/shop/global/pl-PL/signup?${new URLSearchParams({ returnUrl: `/shop${target}` })}`,
            {
                method: 'POST',
                body: new URLSearchParams({
                    firstName: 'Jane',
                    lastName: 'Doe',
                    email: 'jane@example.com',
                    password: 'Test123!',
                    confirmPassword: 'Test123!',
                    registrationMode: 'password',
                }),
            }
        );
        const response = await action(
            createActionArgs<SignupRoute.ActionArgs>(request, oauthContext, { pattern: '/:siteId/:localeId/signup' })
        );
        expect(response).toBeInstanceOf(Response);
        expect((response as Response).headers.get('Location')).toBe(`/shop${target}`);
    });
    it.each([
        'guest',
        'registered',
    ])('uses the standard registration and browser login for an OAuth signup with a %s session', async (userType) => {
        const { authContext, publishRequestAuth } = await import('@/middlewares/auth.utils');
        const api = await import('@/lib/api-clients.server');
        const login = await import('@/lib/api/auth/standard-login.server');
        const realRegistration = await vi.importActual<typeof import('@/lib/api/auth/register.server')>(
            '@/lib/api/auth/register.server'
        );
        const oauthContext = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix: '/:siteId/:localeId', excludeRoutes: ['/api/v1/oauth/**'] },
                security: {
                    oauth: {
                        enabled: true,
                        schemePrefixes: ['com.acme'],
                        clients: [{ clientId: 'app', name: 'App', redirectUris: ['com.acme.app://callback'] }],
                    },
                },
            },
        });
        publishRequestAuth(oauthContext, { userType, customerId: 'previous-customer', usid: 'previous-usid' } as never);
        const createCustomer = vi.fn().mockResolvedValue({ data: { customerId: 'new-customer' } });
        const apiSpy = vi
            .spyOn(api, 'createApiClients')
            .mockReturnValue({ shopperCustomers: { registerCustomer: createCustomer } } as never);
        const loginSpy = vi.spyOn(login, 'loginRegisteredUser').mockImplementation((loginContext) => {
            publishRequestAuth(loginContext, {
                userType: 'registered',
                customerId: 'new-customer',
                usid: 'new-usid',
            } as never);
            return Promise.resolve({ success: true });
        });
        mockRegisterCustomer.mockImplementationOnce(realRegistration.registerCustomer);
        try {
            const target = `/api/v1/oauth/authorize?${new URLSearchParams({
                response_type: 'code',
                client_id: 'app',
                redirect_uri: 'com.acme.app://callback',
                code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
                code_challenge_method: 'S256',
                state: 'test',
            })}`;
            const request = new Request(
                `http://localhost/global/pl-PL/signup?${new URLSearchParams({ returnUrl: target })}`,
                {
                    method: 'POST',
                    body: new URLSearchParams({
                        firstName: 'Jane',
                        lastName: 'Doe',
                        email: 'jane@example.com',
                        password: 'Test123!',
                        confirmPassword: 'Test123!',
                        registrationMode: 'password',
                    }),
                }
            );
            const response = await action(
                createActionArgs<SignupRoute.ActionArgs>(request, oauthContext, {
                    pattern: '/:siteId/:localeId/signup',
                })
            );
            expect(response).toBeInstanceOf(Response);
            expect(createCustomer).toHaveBeenCalledOnce();
            expect(loginSpy).toHaveBeenCalledWith(
                oauthContext,
                { email: 'jane@example.com', password: 'Test123!' },
                { customParameters: {} }
            );
            expect((await oauthContext.get(authContext).ref)?.customerId).toBe('new-customer');
            expect((response as Response).headers.get('Location')).toBe(target);
        } finally {
            apiSpy.mockRestore();
            loginSpy.mockRestore();
        }
    });
    // @sfdc-extension-block-end SFDC_EXT_GRAPHQL_TRANSPORT_HTTP

    const submitPasswordSignup = async (returnUrl?: string): Promise<Response> => {
        const search = returnUrl === undefined ? '' : `?${new URLSearchParams({ returnUrl })}`;
        const request = new Request(`http://localhost/global/pl-PL/signup${search}`, {
            method: 'POST',
            body: new URLSearchParams({
                firstName: 'Jane',
                lastName: 'Doe',
                email: 'jane@example.com',
                password: 'Test123!',
                confirmPassword: 'Test123!',
                registrationMode: 'password',
            }),
        });
        const result = await action(
            createActionArgs<SignupRoute.ActionArgs>(request, context, {
                params: { siteId: 'global', localeId: 'pl-PL' },
                pattern: '/:siteId/:localeId/signup',
            })
        );
        expect(result).toBeInstanceOf(Response);
        return result as Response;
    };

    it('preserves the non-default locale when an already registered shopper visits signup', async () => {
        mockGetAuth.mockReturnValue({ userType: 'registered' } as any);
        const response = await loader(
            createLoaderArgs<SignupRoute.LoaderArgs>(new Request('http://localhost/global/pl-PL/signup'), context, {
                params: { siteId: 'global', localeId: 'pl-PL' },
                pattern: '/:siteId/:localeId/signup',
            })
        );

        expect(response).toBeInstanceOf(Response);
        expect((response as Response).headers.get('Location')).toBe('/global/pl-PL/');
    });

    it.each([
        ['/', '/global/pl-PL/'],
        ['/?source=signup#welcome', '/global/pl-PL/?source=signup#welcome'],
        ['/#welcome', '/global/pl-PL/#welcome'],
        ['/checkout?source=signup#payment', '/global/pl-PL/checkout?source=signup#payment'],
        ['https://evil.example', '/global/pl-PL/'],
        ['//evil.example', '/global/pl-PL/'],
        ['/global/pl-PL/checkout', '/global/pl-PL/checkout'],
        ['/global/en-GB/checkout?source=signup#payment', '/global/en-GB/checkout?source=signup#payment'],
        ['/us/en-US/checkout', '/us/en-US/checkout'],
        ['/checkout?label=a%20b&coupon=20%25#payment', '/global/pl-PL/checkout?label=a%20b&coupon=20%25#payment'],
        ['/\\evil.example', '/global/pl-PL/'],
        ['/safe\npath', '/global/pl-PL/'],
        ['/safe\tpath', '/global/pl-PL/'],
    ])('preserves contextual routing and redirect safety for return destination %s', async (target, expected) => {
        const response = await submitPasswordSignup(target);

        expect(response.headers.get('Location')).toBe(expected);
    });

    it.each([
        ['/global/en-GB/checkout?source=signup#payment', '/shop/global/en-GB/checkout?source=signup#payment'],
        ['/checkout', '/shop/global/pl-PL/checkout'],
        ['/shop/checkout?x=1#payment', '/shop/global/pl-PL/shop/checkout?x=1#payment'],
        ['//evil.example', '/shop/global/pl-PL/'],
        ['/.//evil.example', '/shop/global/pl-PL/'],
        ['/\\evil.example', '/shop/global/pl-PL/'],
    ])('validates the application-relative destination with an MRT base %s', async (target, expected) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const response = await submitPasswordSignup(target);
        expect(response.headers.get('Location')).toBe(expected);
    });

    it.each([
        ['password', 'Close'],
        ['password', 'Complete verification'],
        ['passwordless', 'Complete verification'],
    ])('honors an explicit alternate locale through the %s OTP flow on %s', async (registrationMode, button) => {
        const target = '/global/en-GB/checkout?source=signup#payment';
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        vi.mocked(requestOtp).mockResolvedValue(undefined);
        vi.mocked(authorizePasswordless).mockResolvedValue({ data: '', response: new Response() });
        const signupResponse = await action(
            createActionArgs<SignupRoute.ActionArgs>(
                new Request(`http://localhost/shop/global/pl-PL/signup?${new URLSearchParams({ returnUrl: target })}`, {
                    method: 'POST',
                    body: new URLSearchParams({
                        firstName: 'Jane',
                        lastName: 'Doe',
                        email: 'jane@example.com',
                        password: 'Test123!',
                        confirmPassword: 'Test123!',
                        registrationMode,
                    }),
                }),
                context,
                {
                    params: {},
                    pattern: '/:siteId/:localeId/signup',
                }
            )
        );
        expect(signupResponse).toBeInstanceOf(Response);
        const otpUrl = new URL((signupResponse as Response).headers.get('Location') ?? '', 'http://localhost');
        expect(otpUrl.pathname).toBe('/shop/global/pl-PL/signup');
        expect(otpUrl.searchParams.get('otp')).toBe('true');
        const data = await loader(
            createLoaderArgs<SignupRoute.LoaderArgs>(new Request(otpUrl), context, {
                params: {},
                pattern: '/:siteId/:localeId/signup',
            })
        );
        expect(data).not.toBeInstanceOf(Response);
        vi.unstubAllGlobals();
        useRealNavigate = true;
        const config = mockGetConfig<AppConfig>(context);
        const current = context.get(siteContext);
        if (!current) throw new Error('Expected the signup site context');
        const router = createMemoryRouter(
            [
                { path: '/global/pl-PL/signup', element: <Signup loaderData={data as typeof defaultLoaderData} /> },
                { path: '*', element: <p>Destination reached</p> },
            ],
            { basename: '/shop', initialEntries: ['/shop/global/pl-PL/signup'] }
        );
        try {
            render(
                <AllProvidersWrapper config={config}>
                    <SiteProvider site={current.site} locale={current.locale} language="pl-PL" currency="PLN">
                        <RouterProvider router={router} />
                    </SiteProvider>
                </AllProvidersWrapper>
            );
            await userEvent.setup().click(await screen.findByRole('button', { name: button }));
            await screen.findByText('Destination reached');
            expect(router.state.location.pathname).toBe('/shop/global/en-GB/checkout');
            expect(router.state.location.search).toBe('?source=signup');
            expect(router.state.location.hash).toBe('#payment');
        } finally {
            router.dispose();
            useRealNavigate = false;
        }
    });

    it.each([
        {
            prefix: '/:siteId',
            search: '?locale=:localeId',
            signupPath: '/global/signup?locale=pl-PL',
            target: '/global/checkout?locale=en-GB#payment',
        },
        {
            prefix: '/:localeId',
            search: '?site=:siteId',
            signupPath: '/pl-PL/signup?site=global',
            target: '/en-US/checkout?site=us#payment',
        },
        {
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            signupPath: '/signup?site=global&locale=pl-PL',
            target: '/checkout?site=us&locale=en-US#payment',
        },
    ])('preserves configured query identity through signup and its OTP loader for $target', async ({
        prefix,
        search,
        signupPath,
        target,
    }) => {
        const queryContext = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix, search },
                localeAliasMap: { 'en-US': 'english' },
                siteDetectionConfig: { order: ['path', 'querystring', 'cookie', 'header'], lookupQuerystring: 'site' },
                localeDetectionConfig: {
                    order: ['path', 'querystring', 'cookie', 'header'],
                    lookupQuerystring: 'locale',
                    lookupFromPathIndex: prefix === '/:localeId' ? 0 : 1,
                },
            },
        });
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        vi.mocked(requestOtp).mockResolvedValue(undefined);
        const requestUrl = new URL(signupPath, 'http://localhost');
        requestUrl.searchParams.set('returnUrl', target);
        const response = await action(
            createActionArgs<SignupRoute.ActionArgs>(
                new Request(requestUrl, {
                    method: 'POST',
                    body: new URLSearchParams({
                        firstName: 'Jane',
                        lastName: 'Doe',
                        email: 'jane@example.com',
                        password: 'Test123!',
                        confirmPassword: 'Test123!',
                        registrationMode: 'password',
                    }),
                }),
                queryContext,
                {
                    params: {},
                    pattern: '/signup',
                }
            )
        );
        expect(response).toBeInstanceOf(Response);
        const otpUrl = new URL((response as Response).headers.get('Location') ?? '', 'http://localhost');
        expect(otpUrl.searchParams.get('otp')).toBe('true');
        const data = await loader(
            createLoaderArgs<SignupRoute.LoaderArgs>(new Request(otpUrl), queryContext, {
                params: {},
                pattern: '/signup',
            })
        );
        expect(data).toMatchObject({ returnUrl: target });
    });

    describe.each([
        {
            name: 'query-only identity',
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            basePath: '',
            signupPath: '/signup?site=RefArchGlobal&locale=pl-PL',
            expectedPath: '/signup',
            expectedHome: '/?site=global&locale=polish',
        },
        {
            name: 'query-only aliases with MRT',
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            basePath: '/shop',
            signupPath: '/shop/signup?site=global&locale=polish',
            expectedPath: '/shop/signup',
            expectedHome: '/?site=global&locale=polish',
        },
        {
            name: 'site path and locale query',
            prefix: '/:siteId',
            search: '?locale=:localeId',
            basePath: '',
            signupPath: '/global/signup?locale=polish',
            expectedPath: '/global/signup',
            expectedHome: '/global/?locale=polish',
        },
        {
            name: 'site path and locale query with MRT alias collision',
            prefix: '/:siteId',
            search: '?locale=:localeId',
            basePath: '/global',
            signupPath: '/global/global/signup?locale=polish',
            expectedPath: '/global/global/signup',
            expectedHome: '/global/?locale=polish',
        },
        {
            name: 'locale path and site query',
            prefix: '/:localeId',
            search: '?site=:siteId',
            basePath: '',
            signupPath: '/polish/signup?site=global',
            expectedPath: '/polish/signup',
            expectedHome: '/polish/?site=global',
        },
        {
            name: 'locale path and site query with MRT',
            prefix: '/:localeId',
            search: '?site=:siteId',
            basePath: '/shop',
            signupPath: '/shop/polish/signup?site=global',
            expectedPath: '/shop/polish/signup',
            expectedHome: '/polish/?site=global',
        },
        {
            name: 'query-first global path and US query',
            prefix: '/:siteId/:localeId',
            search: '?site=:siteId&locale=:localeId',
            basePath: '',
            signupPath: '/global/pl-PL/signup?site=us&locale=en-US',
            expectedPath: '/us/en-US/signup',
            expectedHome: '/us/en-US/?site=us&locale=en-US',
            queryFirst: true,
            siteId: 'RefArch',
            localeId: 'en-US',
        },
        {
            name: 'query-first US path and global query with MRT aliases',
            prefix: '/:siteId/:localeId',
            search: '?site=:siteId&locale=:localeId',
            basePath: '/shop',
            signupPath: '/shop/us/en-US/signup?site=global&locale=polish',
            expectedPath: '/shop/global/polish/signup',
            expectedHome: '/global/polish/?site=global&locale=polish',
            queryFirst: true,
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
        },
    ])('OTP continuation with $name', ({
        prefix,
        search,
        basePath,
        signupPath,
        expectedPath,
        expectedHome,
        queryFirst = false,
        siteId = 'RefArchGlobal',
        localeId = 'pl-PL',
    }) => {
        it.each([
            'password',
            'passwordless',
        ])('retains the resolved site and locale after %s signup without a return URL or cookies', async (registrationMode) => {
            // Losing configured query identity must fail at fresh runtime resolution, before the loader.
            vi.stubGlobal('window', undefined);
            vi.stubEnv('MRT_ENV_BASE_PATH', basePath);
            mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
            vi.mocked(requestOtp).mockResolvedValue(undefined);
            vi.mocked(authorizePasswordless).mockResolvedValue({ data: '', response: new Response() });
            const actionContext = createTestContext({
                appConfig: {
                    defaultSiteId: 'RefArch',
                    url: { prefix, search },
                    localeAliasMap: { 'pl-PL': 'polish' },
                    siteDetectionConfig: {
                        order: queryFirst
                            ? ['querystring', 'path']
                            : prefix === '/:siteId'
                              ? ['path']
                              : ['querystring'],
                        lookupQuerystring: 'site',
                        lookupFromPathIndex: 0,
                    },
                    localeDetectionConfig: {
                        order: queryFirst
                            ? ['querystring', 'path']
                            : prefix === '/:localeId'
                              ? ['path']
                              : ['querystring'],
                        lookupQuerystring: 'locale',
                        lookupFromPathIndex: prefix === '/:siteId/:localeId' ? 1 : 0,
                    },
                },
            });
            const config = mockGetConfig<AppConfig>(actionContext);
            const settings = createSiteSettings({
                sites: config.commerce.sites.map((site) => ({
                    ...site,
                    alias: config.siteAliasMap?.[site.id],
                    supportedLocales: site.supportedLocales.map((locale) => ({
                        ...locale,
                        alias: config.localeAliasMap?.[locale.id],
                    })),
                })),
                defaultSiteId: config.defaultSiteId,
                defaultLocale: 'en-US',
                siteDetectionConfig: config.siteDetectionConfig,
                localeDetectionConfig: config.localeDetectionConfig,
            });
            const requestUrl = new URL(signupPath, 'http://localhost');
            // Unconfigured query fields must not survive the same-page continuation.
            requestUrl.searchParams.set('campaign', 'discard-me');
            requestUrl.searchParams.set('siteId', 'us');
            const request = new Request(requestUrl, {
                method: 'POST',
                body: new URLSearchParams({
                    firstName: 'Jane',
                    lastName: 'Doe',
                    email: 'jane@example.com',
                    password: 'Test123!',
                    confirmPassword: 'Test123!',
                    registrationMode,
                }),
            });
            const initialIdentity = await resolveSiteContext(request, settings);
            expect(initialIdentity).toMatchObject({ site: { id: siteId }, locale: { id: localeId } });
            actionContext.set(siteContext, {
                ...initialIdentity,
                siteCookie: settings.siteCookie,
                localeCookie: settings.localeCookie,
                currencyCookie: settings.currencyCookie,
            });
            const response = await action(
                createActionArgs<SignupRoute.ActionArgs>(request, actionContext, { pattern: '/signup' })
            );
            expect(response).toBeInstanceOf(Response);
            const otpRequest = new Request(
                new URL((response as Response).headers.get('Location') ?? '', 'http://localhost')
            );
            expect(otpRequest.headers.get('Cookie')).toBeNull();
            const continuationIdentity = await resolveSiteContext(otpRequest, settings);
            expect(continuationIdentity).toMatchObject({ site: { id: siteId }, locale: { id: localeId } });
            const otpUrl = new URL(otpRequest.url);
            expect(otpUrl.pathname).toBe(expectedPath);
            expect(Object.fromEntries(otpUrl.searchParams)).toMatchObject({
                otp: 'true',
                email: 'jane@example.com',
                returnUrl: '/',
                registrationMode,
            });
            expect(otpUrl.searchParams.has('campaign')).toBe(false);
            expect(otpUrl.searchParams.has('siteId')).toBe(false);
            if (registrationMode === 'passwordless') {
                expect(otpUrl.searchParams.get('firstName')).toBe('Jane');
                expect(otpUrl.searchParams.get('lastName')).toBe('Doe');
                expect((response as Response).headers.get('Set-Cookie')).toContain('cc-pwdless-email');
            }
            const continuationContext = createTestContext({ appConfig: config });
            continuationContext.set(siteContext, {
                ...continuationIdentity,
                siteCookie: settings.siteCookie,
                localeCookie: settings.localeCookie,
                currencyCookie: settings.currencyCookie,
            });
            const data = await loader(
                createLoaderArgs<SignupRoute.LoaderArgs>(otpRequest, continuationContext, { pattern: '/signup' })
            );
            expect(data).toMatchObject({
                showOTPModal: true,
                email: 'jane@example.com',
                registrationMode,
                returnUrl: expectedHome,
            });
        });
    });

    it('preserves an application-relative site alias that matches the deployment base', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/global');
        const response = await submitPasswordSignup('/global/en-GB/checkout?source=signup#payment');
        expect(response.headers.get('Location')).toBe('/global/global/en-GB/checkout?source=signup#payment');
    });

    it('keeps MRT and site-alias collisions intact across the OTP query and loader', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/global');
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        vi.mocked(requestOtp).mockResolvedValue(undefined);
        const response = await submitPasswordSignup('/global/en-GB/checkout?source=signup#payment');
        const otpUrl = new URL(response.headers.get('Location') ?? '', 'http://localhost');
        const data = await loader(
            createLoaderArgs<SignupRoute.LoaderArgs>(new Request(otpUrl), context, {
                params: {},
                pattern: '/:siteId/:localeId/signup',
            })
        );
        expect(data).toMatchObject({ returnUrl: '/global/en-GB/checkout?source=signup#payment' });
    });

    it('preserves the deployment basename after successful password signup', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        const response = await submitPasswordSignup();

        expect(response.headers.get('Location')).toBe('/shop/global/pl-PL/');
    });

    it.each([
        ['/?source=signup', '/global/pl-PL/?source=signup&wishlistMerge=success'],
        [
            '/global/en-GB/checkout?source=signup#payment',
            '/global/en-GB/checkout?source=signup&wishlistMerge=success#payment',
        ],
    ])('preserves the destination, merge flag, and cookie after merging the guest wishlist for %s', async (target, expected) => {
        vi.mocked(captureGuestWishlistSnapshot).mockResolvedValue({
            guestCustomerId: 'guest-customer',
            guestListId: 'guest-list',
            items: [{ productId: 'product-1', quantity: 1, priority: 1, public: false }],
        });
        vi.mocked(mergeWishlist).mockResolvedValue({
            merged: 1,
            skipped: 0,
            failed: 0,
            mergedProductIds: ['product-1'],
            skippedProductIds: [],
            failedProductIds: [],
        });

        const response = await submitPasswordSignup(target);

        expect(response.headers.get('Location')).toBe(expected);
        const cookie = response.headers.get('Set-Cookie');
        expect(cookie).toContain('wishlist_merge_');
        expect(cookie).toContain('Path=/');
        expect(cookie).toContain('Max-Age=60');
        expect(decodeURIComponent(cookie ?? '')).toContain('"mergedProductIds":["product-1"]');
    });

    it('preserves the non-default locale when the OTP request fails after password signup', async () => {
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        vi.mocked(requestOtp).mockRejectedValue(new Error('OTP service unavailable'));

        const response = await submitPasswordSignup();

        expect(response.headers.get('Location')).toBe('/global/pl-PL/');
    });

    it('keeps a successful OTP request on the same contextual signup page', async () => {
        mockGetLoginPreferences.mockResolvedValue({ emailVerificationEnabled: true });
        vi.mocked(requestOtp).mockResolvedValue(undefined);

        const response = await submitPasswordSignup();
        const location = new URL(response.headers.get('Location') ?? '', 'http://localhost');

        expect(location.pathname).toBe('/global/pl-PL/signup');
        expect(location.searchParams.get('otp')).toBe('true');
        expect(location.searchParams.get('returnUrl')).toBe('/');
    });

    it('preserves the non-default locale after successful password signup', async () => {
        const response = await submitPasswordSignup();

        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/global/pl-PL/');
    });
});
