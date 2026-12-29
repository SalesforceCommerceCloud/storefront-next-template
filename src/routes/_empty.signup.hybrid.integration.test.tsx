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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createMemoryRouter,
    Outlet,
    RouterProvider,
    RouterContextProvider,
    type MiddlewareFunction,
    type DataStrategyResult,
} from 'react-router';
import { action as signupAction, loader as signupLoader } from '@/routes/_empty.signup';
import StandardLoginForm from '@/components/login/standard-login-form';
import { AllProvidersWrapper } from '@/test-utils/context-provider';
import { publishRequestAuth } from '@/middlewares/auth.utils';
import { getAuth } from '@/middlewares/auth.server';
import legacyRoutesMiddleware from '@/middlewares/legacy-routes.client';
import { createTestContext } from '@/lib/test-utils';

// Registration and wishlist access cross the backend boundary; redirect construction and
// legacy matching remain real. This harness does not create an account or call SLAS.
vi.mock('@/lib/api/auth/register.server', () => ({
    registerCustomer: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/lib/api/wishlist.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/api/wishlist.server')>()),
    captureGuestWishlistSnapshot: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/login-preferences.server', () => ({
    getLoginPreferences: vi.fn().mockResolvedValue({ emailVerificationEnabled: false }),
}));

const routers: ReturnType<typeof createMemoryRouter>[] = [];

beforeEach(() => {
    vi.stubEnv('MRT_ENV_BASE_PATH', '');
});

afterEach(() => {
    for (const router of routers.splice(0)) router.dispose();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

/**
 * Mounts a real data router around the actual signup action and client legacy middleware.
 * Models the framework Single Fetch redirect boundary: getSingleFetchRedirect removes the
 * server deployment basename, then the client router adds it back. The middleware receives
 * the untouched router Request, including the basename, exactly as a page navigation does.
 * HTTP encoding, Set-Cookie persistence and the proxy/eCDN destination are outside this model.
 */
function mountSignupNavigation({
    basename = '',
    enabled = true,
    legacyRoutes = ['/'],
    returnUrl,
}: {
    basename?: string;
    enabled?: boolean;
    legacyRoutes?: string[];
    returnUrl?: string;
} = {}) {
    const context = createTestContext({
        locale: 'pl-PL',
        authSession: { userType: 'guest' },
        appConfig: {
            hybrid: { enabled, legacyRoutes },
            url: { prefix: '/:siteId/:localeId' },
        },
    }) as RouterContextProvider;
    const location = { href: '' };
    const originalWindow = window;
    vi.stubEnv('MRT_ENV_BASE_PATH', basename);
    // Preserve the jsdom DOM while observing the browser's full-document navigation boundary.
    vi.stubGlobal(
        'window',
        new Proxy(originalWindow, {
            get(target, key) {
                if (key === 'location') return location;
                if (key === '_BASE_PATH') return basename;
                return Reflect.get(target, key, target);
            },
        })
    );

    const middlewareRequests: string[] = [];
    const serverRedirects: string[] = [];
    let homeLoads = 0;
    const observeLegacyNavigation: MiddlewareFunction<Record<string, DataStrategyResult>> = (args, next) => {
        middlewareRequests.push(args.request.url);
        return legacyRoutesMiddleware(args, next);
    };
    const signupPath = `/global/pl-PL/signup${returnUrl === undefined ? '' : `?${new URLSearchParams({ returnUrl })}`}`;
    const router = createMemoryRouter(
        [
            {
                id: 'root',
                path: '/',
                Component: Outlet,
                // Data-router next() yields its data strategy results despite the public unknown default.
                middleware: [observeLegacyNavigation as MiddlewareFunction],
                children: [
                    {
                        path: 'global/pl-PL/signup',
                        element: <p>Signup</p>,
                        action: async (args) => {
                            const response = await signupAction({
                                ...args,
                                params: { siteId: 'global', localeId: 'pl-PL' },
                                pattern: '/global/pl-PL/signup',
                            });
                            if (!(response instanceof Response)) return response;
                            const destination = response.headers.get('Location');
                            if (!destination) return response;
                            serverRedirects.push(destination);
                            // React Router's server Single Fetch encoder strips basename before
                            // the browser consumes this redirect; a bare memory-router action
                            // would otherwise add the already-present basename a second time.
                            const headers = new Headers(response.headers);
                            if (basename && (destination === basename || destination.startsWith(`${basename}/`))) {
                                headers.set('Location', destination.slice(basename.length) || '/');
                            }
                            return new Response(response.body, { status: response.status, headers });
                        },
                    },
                    {
                        path: 'global/pl-PL',
                        loader: () => {
                            homeLoads++;
                            return null;
                        },
                        element: <p>Storefront Next home</p>,
                    },
                ],
            },
        ],
        { basename: basename || '/', initialEntries: [`${basename}${signupPath}`], getContext: () => context }
    );
    routers.push(router);
    render(<RouterProvider router={router} />);

    return {
        router,
        location,
        middlewareRequests,
        serverRedirects,
        get homeLoads() {
            return homeLoads;
        },
        submit() {
            // Legacy handoff intentionally never resolves; do not await router.navigate().
            const formData = new FormData();
            for (const [key, value] of Object.entries({
                firstName: 'Jane',
                lastName: 'Doe',
                email: 'jane@example.com',
                password: 'Test123!',
                confirmPassword: 'Test123!',
                registrationMode: 'password',
            })) {
                formData.set(key, value);
            }
            act(() => {
                void router.navigate(signupPath, { formMethod: 'POST', formData });
            });
        },
    };
}

describe('signup redirect to a hybrid legacy home through the router', () => {
    // Catches a regression to the old bare-root signup redirect or a lost full-document handoff.
    it.each([
        [undefined, '/global/pl-PL/'],
        ['/?source=signup&coupon=a%2Fb', '/global/pl-PL/?source=signup&coupon=a%2Fb'],
    ])('hands the site/locale home to legacy with returnUrl %s', async (returnUrl, destination) => {
        const harness = mountSignupNavigation({ returnUrl });
        await screen.findByText('Signup');
        harness.submit();
        await waitFor(() => expect(harness.location.href).toBe(`http://localhost${destination}`));
        expect(harness.serverRedirects).toEqual([destination]);
        expect(harness.middlewareRequests).toContain(`http://localhost${destination}`);
        expect(harness.homeLoads).toBe(0);
        expect(screen.queryByText('Storefront Next home')).not.toBeInTheDocument();
        expect(harness.router.state.errors).toBeNull();
    });

    // Catches accidental full-document navigation when the merchant leaves home on Storefront Next.
    it.each([
        ['hybrid disabled', false, ['/']],
        ['home owned by Storefront Next', true, ['/checkout']],
    ])('renders the locale home with an MRT basename when %s', async (_name, enabled, legacyRoutes) => {
        const harness = mountSignupNavigation({ basename: '/shop', enabled, legacyRoutes });
        await screen.findByText('Signup');
        harness.submit();
        await screen.findByText('Storefront Next home');
        expect(harness.router.state.location.pathname).toBe('/shop/global/pl-PL/');
        expect(harness.serverRedirects).toEqual(['/shop/global/pl-PL/']);
        expect(harness.middlewareRequests).toContain('http://localhost/shop/global/pl-PL/');
        expect(harness.location.href).toBe('');
        expect(harness.homeLoads).toBe(1);
        expect(harness.router.state.errors).toBeNull();
    });

    // Catches matching the deployment basename as the site rather than the active site's legacy root.
    it('hands the MRT-prefixed locale home to legacy without rendering the Storefront Next home', async () => {
        const harness = mountSignupNavigation({ basename: '/shop' });
        await screen.findByText('Signup');
        harness.submit();
        await waitFor(() => expect(harness.serverRedirects).toEqual(['/shop/global/pl-PL/']));
        await waitFor(() => expect(harness.middlewareRequests).toContain('http://localhost/shop/global/pl-PL/'));
        await waitFor(() => expect(harness.location.href).toBe('http://localhost/shop/global/pl-PL/'));
        expect(harness.homeLoads).toBe(0);
        expect(screen.queryByText('Storefront Next home')).not.toBeInTheDocument();
    });
});

// Exercise the real form, server handlers, and router where the site alias equals the basename.
it('carries the login form return target through signup and router navigation', async () => {
    const basename = '/global';
    vi.stubEnv('MRT_ENV_BASE_PATH', basename);
    const originalWindow = window;
    vi.stubGlobal(
        'window',
        new Proxy(originalWindow, {
            get(target, key) {
                if (key === '_BASE_PATH') return basename;
                return Reflect.get(target, key, target);
            },
        })
    );
    const context = createTestContext({ locale: 'pl-PL', appConfig: { url: { prefix: '/:siteId/:localeId' } } });
    publishRequestAuth(context, { userType: 'guest' });
    expect(getAuth(context).userType).toBe('guest');
    const target = '/global/pl-PL/checkout?step=1#payment';
    let serverLocation = '';
    let loaderTarget = '';
    const router = createMemoryRouter(
        [
            {
                path: '/global/pl-PL/login',
                element: (
                    <AllProvidersWrapper>
                        <StandardLoginForm isPasswordlessEnabled={false} returnUrl={target} />
                    </AllProvidersWrapper>
                ),
            },
            {
                path: '/global/en-GB/signup',
                loader: async (args) => {
                    const result = await signupLoader({
                        ...args,
                        context,
                        params: { siteId: 'global', localeId: 'en-GB' },
                        pattern: '/global/en-GB/signup',
                    });
                    if (!(result instanceof Response)) loaderTarget = result.returnUrl;
                    return result;
                },
                element: <p>Signup destination</p>,
                action: async (args) => {
                    const response = await signupAction({
                        ...args,
                        context,
                        params: { siteId: 'global', localeId: 'en-GB' },
                        pattern: '/global/en-GB/signup',
                    });
                    if (!(response instanceof Response)) return response;
                    serverLocation = response.headers.get('Location') ?? '';
                    const headers = new Headers(response.headers);
                    headers.set('Location', serverLocation.slice(basename.length));
                    return new Response(response.body, { status: response.status, headers });
                },
            },
            { path: '/global/pl-PL/checkout', element: <p>Checkout destination</p> },
        ],
        { basename, initialEntries: [`${basename}/global/pl-PL/login`] }
    );
    routers.push(router);
    render(<RouterProvider router={router} />);
    const link = await screen.findByRole('link', { name: /sign up/i });
    expect(new URL(link.getAttribute('href') ?? '', 'http://localhost').searchParams.get('returnUrl')).toBe(target);
    fireEvent.click(link);
    await screen.findByText('Signup destination');
    expect(loaderTarget).toBe(target);
    const formData = new FormData();
    for (const [key, value] of Object.entries({
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
        password: 'Test123!',
        confirmPassword: 'Test123!',
        registrationMode: 'password',
    }))
        formData.set(key, value);
    await act(async () => {
        await router.navigate(`/global/en-GB/signup${router.state.location.search}`, { formMethod: 'POST', formData });
    });
    await screen.findByText('Checkout destination');
    expect(serverLocation).toBe('/global/global/pl-PL/checkout?step=1#payment');
    expect(router.state.location.pathname).toBe('/global/global/pl-PL/checkout');
});
