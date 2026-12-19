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
 * PageViewTracker Component Tests
 *
 * Tests the page view tracking functionality including:
 * - Page view event tracking
 * - Blocklist functionality
 * - Duplicate tracking prevention
 * - User context handling
 * - Error handling
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, MemoryRouter } from 'react-router';
import { PageViewTracker } from './page-view-tracker';
import type { SessionData } from '@/lib/api/types';
import { mockSiteObject } from '@/test-utils/config';

import { createEvent, sendViewPageEvent, getEventMediator } from '@salesforce/storefront-next-runtime/events';
import { getAllAdapters, buildConsentPreferences } from '@/lib/adapters';
import { initializeEngagementAdapters } from '@/lib/adapters/engagement/register';
import { ensureAdaptersInitialized } from '@/lib/adapters/engagement/initialize';
import { TrackingConsent } from '@/types/tracking-consent';
import { beginAnalyticsConsentUpdate, finishAnalyticsConsentUpdate } from '@/lib/analytics-consent';
import { resourceRoutes } from '@/route-paths';

const mockLogger = vi.hoisted(() => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
    createLogger: vi.fn(() => mockLogger),
}));

// Mock dependencies
const mockUseAuth = vi.fn();
const mockUseAnalyticsIdentity = vi.fn();
const mockUseConfig = vi.fn();
const mockUseTrackingConsent = vi.fn();
const mockUseSite = vi.fn();
const mockUseTranslation = vi.fn();

// Don't mock useLocation - let it use the actual router location

vi.mock('@/providers/auth', () => ({
    useAuth: () => mockUseAuth(),
    useAnalyticsIdentity: () => mockUseAnalyticsIdentity(),
}));

vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    useConfig: () => mockUseConfig(),
}));

vi.mock('@/hooks/use-tracking-consent', () => ({
    useTrackingConsent: () => mockUseTrackingConsent(),
}));

vi.mock('@salesforce/storefront-next-runtime/site-context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/site-context')>()),
    useSite: () => mockUseSite(),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => mockUseTranslation(),
}));

// Mock dynamic imports - these are loaded asynchronously
vi.mock('@salesforce/storefront-next-runtime/events', async () => {
    const actual = await vi.importActual('@salesforce/storefront-next-runtime/events');
    return {
        ...actual,
        createEvent: vi.fn(),
        sendViewPageEvent: vi.fn(),
        getEventMediator: vi.fn(),
    };
});

vi.mock('@/lib/adapters', () => ({
    getAllAdapters: vi.fn(),
    buildConsentPreferences: vi.fn(),
}));

vi.mock('@/lib/adapters/engagement/register', () => ({
    initializeEngagementAdapters: vi.fn(),
}));

vi.mock('@/lib/adapters/engagement/initialize', () => ({
    ensureAdaptersInitialized: vi.fn(),
}));

describe('PageViewTracker', () => {
    const mockEventMediator = {
        track: vi.fn(),
    };

    const mockEvent = {
        eventType: 'view_page' as const,
        path: '/test-page',
        payload: {
            userType: 'guest' as const,
            usid: undefined,
        },
    };

    const mockConsentCategories = ['necessary', 'analytics', 'marketing', 'personalization'];
    const mockConsentPreferences = [...mockConsentCategories];

    const defaultConfig = {
        engagement: {
            analytics: {
                pageViewsBlocklist: [],
                pageViewsResetDuration: 1500, // 1.5 seconds
                trackingConsent: {
                    consentCategories: mockConsentCategories,
                },
            },
        },
    };

    // Default guest auth object for tests (auth must be defined to track)
    const defaultGuestAuth: SessionData = {
        userType: 'guest',
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockUseAnalyticsIdentity.mockReset();
        document.cookie = 'currency=; Max-Age=0; path=/';
        document.cookie = 'currency.v2=; Max-Age=0; path=/';

        // Setup default mocks - auth must be defined for tracking to occur
        mockUseAuth.mockReturnValue(defaultGuestAuth);
        mockUseConfig.mockReturnValue(defaultConfig);
        mockUseSite.mockReturnValue({
            site: { id: mockSiteObject.id, supportedCurrencies: ['USD', 'EUR', 'GBP'] },
            locale: { id: mockSiteObject.defaultLocale },
            language: mockSiteObject.defaultLocale,
            currency: mockSiteObject.defaultCurrency,
        });
        mockUseTranslation.mockReturnValue({ i18n: { language: mockSiteObject.defaultLocale } });

        // Default to tracking consent accepted for all existing tests
        mockUseTrackingConsent.mockReturnValue({
            trackingConsent: TrackingConsent.Accepted,
            isTrackingConsentEnabled: true,
            shouldShowBanner: false,
            setTrackingConsent: vi.fn(),
            createConsentGuard: () => () => true,
            defaultTrackingConsent: TrackingConsent.Declined,
        });

        // Default: accepted consent returns all categories
        vi.mocked(buildConsentPreferences).mockReturnValue(mockConsentPreferences);

        // Setup dynamic import mocks
        vi.mocked(createEvent).mockReturnValue(mockEvent);
        vi.mocked(sendViewPageEvent).mockImplementation(() => {});
        vi.mocked(getAllAdapters).mockReturnValue([]);
        vi.mocked(initializeEngagementAdapters).mockResolvedValue(undefined);
        vi.mocked(ensureAdaptersInitialized).mockResolvedValue(undefined);
        vi.mocked(getEventMediator).mockReturnValue(mockEventMediator);

        // Ensure window is defined (client-side)
        Object.defineProperty(window, 'window', {
            value: globalThis,
            writable: true,
        });
    });

    it('uses the resolved shopper identity for the first page view', async () => {
        mockUseAnalyticsIdentity.mockReturnValue(() =>
            Promise.resolve({
                userType: 'guest',
                usid: 'verified',
                customerId: 'derived',
            })
        );
        const router = createMemoryRouter([{ path: '*', element: <PageViewTracker /> }], {
            initialEntries: ['/test-page'],
        });
        render(<RouterProvider router={router} />);
        await waitFor(() =>
            expect(createEvent).toHaveBeenCalledWith(
                'view_page',
                expect.objectContaining({
                    payload: expect.objectContaining({ usid: 'verified', customerId: 'derived' }),
                })
            )
        );
    });

    it('does not start a second page view while slow identity resolution is pending', async () => {
        let finish!: (identity: { userType: 'guest'; usid: string }) => void;
        const pending = new Promise<{ userType: 'guest'; usid: string }>((resolve) => {
            finish = resolve;
        });
        const resolveIdentity = vi.fn(() => pending);
        mockUseAnalyticsIdentity.mockReturnValue(resolveIdentity);
        const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const { rerender } = render(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        now.mockReturnValue(2600);
        mockUseAuth.mockReturnValue({ userType: 'guest', usid: 'verified' });
        rerender(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        expect(mockUseAnalyticsIdentity).toHaveBeenCalledTimes(2);
        expect(resolveIdentity).toHaveBeenCalledTimes(1);
        await act(async () => {
            finish({ userType: 'guest', usid: 'verified' });
            await pending;
        });
        await waitFor(() => expect(sendViewPageEvent).toHaveBeenCalled());
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(sendViewPageEvent).toHaveBeenCalledTimes(1);
        now.mockRestore();
    });

    it('does not send a page view for the previous shopper after a session change', async () => {
        mockUseConfig.mockReturnValue({ ...defaultConfig, auth: { clientContextTokenEnabled: true } });
        mockUseTrackingConsent.mockReturnValue({
            isTrackingConsentEnabled: false,
            createConsentGuard: () => () => true,
        });
        mockUseAnalyticsIdentity.mockReturnValue(() => Promise.resolve({ userType: 'guest', usid: 'old-usid' }));
        let finish!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        render(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        document.cookie = `__sfdc_wishlist_session_${mockSiteObject.id}=new-shopper; path=/`;
        await act(async () => {
            finish();
            await Promise.resolve();
        });
        expect(sendViewPageEvent).not.toHaveBeenCalled();
        document.cookie = `__sfdc_wishlist_session_${mockSiteObject.id}=; max-age=0; path=/`;
    });

    it('allows retry after consent is withdrawn while the page view is initializing', async () => {
        document.cookie = 'dw_dnt=0; path=/';
        mockUseConfig.mockReturnValue({ ...defaultConfig, auth: { clientContextTokenEnabled: true } });
        mockUseAnalyticsIdentity.mockReturnValue(() =>
            Promise.resolve({ userType: 'guest', usid: 'verified', trackingConsent: TrackingConsent.Accepted })
        );
        let finish!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const { rerender } = render(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        document.cookie = 'dw_dnt=1; path=/';
        await act(async () => {
            finish();
            await Promise.resolve();
        });
        expect(sendViewPageEvent).not.toHaveBeenCalled();
        document.cookie = 'dw_dnt=0; path=/';
        mockUseAuth.mockReturnValue({ userType: 'guest', usid: 'verified' });
        rerender(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        await waitFor(() => expect(sendViewPageEvent).toHaveBeenCalledTimes(1));
        document.cookie = 'dw_dnt=; max-age=0; path=/';
    });

    it('does not send a CCT page view when the verified session declines tracking', async () => {
        mockUseConfig.mockReturnValue({ ...defaultConfig, auth: { clientContextTokenEnabled: true } });
        mockUseAnalyticsIdentity.mockReturnValue(() =>
            Promise.resolve({
                userType: 'guest',
                usid: 'verified',
                customerId: 'derived',
                trackingConsent: TrackingConsent.Declined,
            })
        );
        const router = createMemoryRouter([{ path: '*', element: <PageViewTracker /> }], {
            initialEntries: ['/test-page'],
        });
        render(<RouterProvider router={router} />);
        await waitFor(() => expect(mockUseAnalyticsIdentity).toHaveBeenCalled());
        await act(async () => {
            await Promise.resolve();
        });
        expect(sendViewPageEvent).not.toHaveBeenCalled();
    });

    it('does not send an in-flight page view after decline is selected', async () => {
        mockUseConfig.mockReturnValue({ ...defaultConfig, auth: { clientContextTokenEnabled: true } });
        mockUseAnalyticsIdentity.mockReturnValue(() =>
            Promise.resolve({ userType: 'guest', usid: 'verified', trackingConsent: TrackingConsent.Accepted })
        );
        let complete!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(
            new Promise<void>((resolve) => {
                complete = resolve;
            })
        );
        render(
            <MemoryRouter initialEntries={['/test-page']}>
                <PageViewTracker />
            </MemoryRouter>
        );
        await waitFor(() => expect(complete).toBeTypeOf('function'));
        const revision = beginAnalyticsConsentUpdate(TrackingConsent.Declined);
        await act(async () => {
            complete();
            await Promise.resolve();
        });
        expect(sendViewPageEvent).not.toHaveBeenCalled();
        document.cookie = 'dw_dnt=1; path=/';
        finishAnalyticsConsentUpdate(revision, TrackingConsent.Declined);
        document.cookie = 'dw_dnt=; max-age=0; path=/';
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const renderPageViewTracker = (initialPath = '/test-page') => {
        const router = createMemoryRouter(
            [
                {
                    path: '*',
                    element: <PageViewTracker />,
                },
            ],
            {
                initialEntries: [initialPath],
            }
        );

        return { ...render(<RouterProvider router={router} />), router };
    };

    // Helper to wait for async tracking operations to complete
    const waitForAsyncTracking = async (delay = 100) => {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, delay));
        });
    };

    // Helper to wait for tracking to complete and verify call count
    const waitForTracking = async (expectedCallCount: number, timeout = 2000) => {
        await waitFor(
            () => {
                expect(createEvent).toHaveBeenCalledTimes(expectedCallCount);
            },
            { timeout }
        );
        await waitForAsyncTracking();
    };

    // Helper to wait and verify no tracking occurred
    const waitForNoTracking = async () => {
        await waitForAsyncTracking();
        expect(createEvent).not.toHaveBeenCalled();
        expect(sendViewPageEvent).not.toHaveBeenCalled();
    };

    // Helper to create an updated config object (new reference to trigger re-render)
    const createUpdatedConfig = (baseConfig = defaultConfig) => ({
        ...baseConfig,
        engagement: {
            ...baseConfig.engagement,
            analytics: {
                ...baseConfig.engagement.analytics,
                pageViewsBlocklist: [], // Same blocklist, but new object reference
            },
        },
    });

    // Helper to re-render the PageViewTracker component
    const rerenderPageViewTracker = (rerender: ReturnType<typeof render>['rerender'], path: string) => {
        const updatedConfig = createUpdatedConfig();
        mockUseConfig.mockReturnValue(updatedConfig);

        rerender(
            <RouterProvider
                router={createMemoryRouter(
                    [
                        {
                            path: '*',
                            element: <PageViewTracker />,
                        },
                    ],
                    {
                        initialEntries: [path],
                    }
                )}
            />
        );
    };

    // Helper to wait for the reset duration to pass
    const waitForResetDuration = async () => {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 1600));
        });
    };

    // Helper to verify a page view event was tracked
    const expectPageViewTracked = (
        path: string,
        payload: { userType: string; usid?: string; customerId?: string },
        callNumber?: number
    ) => {
        if (callNumber) {
            expect(createEvent).toHaveBeenNthCalledWith(callNumber, 'view_page', {
                path,
                payload,
                currency: mockSiteObject.defaultCurrency,
            });
        } else {
            expect(createEvent).toHaveBeenCalledWith('view_page', {
                path,
                payload,
                currency: mockSiteObject.defaultCurrency,
            });
        }
    };

    describe('event currency', () => {
        it.each(['currency', 'currency.v2'])('reads %s after adapter initialization', async (cookieName) => {
            mockUseConfig.mockReturnValue({ ...defaultConfig, siteContext: { currencyCookieName: cookieName } });
            let initialize!: () => void;
            vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    initialize = resolve;
                })
            );
            document.cookie = `${cookieName}=${encodeURIComponent(btoa(JSON.stringify('EUR')))}; path=/`;
            renderPageViewTracker();
            await waitFor(() => expect(ensureAdaptersInitialized).toHaveBeenCalled());
            document.cookie = `${cookieName}=${encodeURIComponent(btoa(JSON.stringify('GBP')))}; path=/`;
            initialize();
            await waitFor(() =>
                expect(createEvent).toHaveBeenCalledWith('view_page', expect.objectContaining({ currency: 'GBP' }))
            );
        });

        it.each([
            'bad',
            encodeURIComponent(btoa(JSON.stringify('JPY'))),
        ])('falls back for unusable currency %s', async (value) => {
            document.cookie = `currency=${value}; path=/`;
            renderPageViewTracker();
            await waitFor(() =>
                expect(createEvent).toHaveBeenCalledWith(
                    'view_page',
                    expect.objectContaining({ currency: mockSiteObject.defaultCurrency })
                )
            );
        });
    });

    describe('Basic tracking', () => {
        it('should wait for auth to be defined before tracking', async () => {
            mockUseAuth.mockReturnValue(undefined);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitForNoTracking();
        });

        it('should track page view for guest user', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expectPageViewTracked('/test-page', { userType: 'guest', usid: undefined });
            });

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: mockSiteObject.id,
                        localeId: mockSiteObject.defaultLocale,
                    },
                    mockConsentPreferences
                );
            });
        });

        it('should track page view for registered user', async () => {
            const mockAuth: SessionData = {
                accessToken: 'test-token',
                customerId: 'test-customer',
                usid: 'test-usid',
                userType: 'registered',
            };

            mockUseAuth.mockReturnValue(mockAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expectPageViewTracked('/test-page', {
                    userType: 'registered',
                    usid: 'test-usid',
                    customerId: 'test-customer',
                });
            });

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: mockSiteObject.id,
                        localeId: mockSiteObject.defaultLocale,
                    },
                    mockConsentPreferences
                );
            });
        });
    });

    describe('Blocklist functionality', () => {
        it('should not track page views for blocked paths', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue({
                engagement: {
                    analytics: {
                        pageViewsBlocklist: ['/action'],
                    },
                },
            });

            renderPageViewTracker(resourceRoutes.cartItemRemove);

            await waitForNoTracking();
        });

        it.each([
            '/search?q=shoes',
            '/category/mens',
            '/product/123',
            '/checkout',
            '/global/en-GB/search?q=shoes',
            '/global/en-GB/category/mens',
            '/global/en-GB/product/123',
            '/global/en-GB/checkout',
            '/action/cart-item-remove',
            '/oauth2/callback',
            '/resource/scapi',
        ])('should not track blocked prefixed or infrastructure path %s', async (path) => {
            mockUseConfig.mockReturnValue({
                ...defaultConfig,
                url: { prefix: '/:siteId/:localeId' },
                siteAliasMap: { [mockSiteObject.id]: 'global' },
                engagement: {
                    analytics: {
                        ...defaultConfig.engagement.analytics,
                        pageViewsBlocklist: [
                            '/action',
                            '/oauth2',
                            '/resource',
                            '/search',
                            '/category',
                            '/product',
                            '/checkout',
                        ],
                    },
                },
            });

            renderPageViewTracker(path);

            await waitForNoTracking();
        });

        it('should track near-prefix paths and preserve the actual relative URL', async () => {
            mockUseConfig.mockReturnValue({
                ...defaultConfig,
                url: { prefix: '/:siteId/:localeId' },
                siteAliasMap: { [mockSiteObject.id]: 'global' },
                engagement: {
                    analytics: {
                        ...defaultConfig.engagement.analytics,
                        pageViewsBlocklist: ['/product'],
                    },
                },
            });

            renderPageViewTracker('/global/en-GB/production?ref=summer#details');

            await waitFor(() => {
                expectPageViewTracked('/global/en-GB/production?ref=summer#details', {
                    userType: 'guest',
                    usid: undefined,
                });
            });
        });
    });

    describe('Duplicate tracking prevention', () => {
        it('should not track the same path twice if page re-renders before reset duration', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            const { rerender } = renderPageViewTracker('/test-page');

            await waitForTracking(1);

            // Force a re-render immediately (within reset duration of 1.5 seconds)
            rerenderPageViewTracker(rerender, '/test-page');

            await waitForAsyncTracking();

            expect(createEvent).toHaveBeenCalledTimes(1);
        });

        it('should track the same path again after reset duration when page re-renders', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            const { rerender } = renderPageViewTracker('/test-page');

            await waitForTracking(1);

            // Wait for the reset duration to pass (1.5 seconds + buffer)
            await waitForResetDuration();

            // Force a re-render by changing the config (which is a dependency of useEffect)
            rerenderPageViewTracker(rerender, '/test-page');

            await waitForTracking(2);

            // Verify both calls were for the exact same path /test-page (no query params, no hash)
            expectPageViewTracked('/test-page', { userType: 'guest', usid: undefined }, 1);
            expectPageViewTracked('/test-page', { userType: 'guest', usid: undefined }, 2);
        });

        it('should track different paths separately', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            const { router } = renderPageViewTracker('/page1');

            await waitForTracking(1);

            await act(async () => {
                await router.navigate('/page2');
            });

            await waitForTracking(2);
        });

        it('should track same pathname with different query params separately', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            const { router } = renderPageViewTracker('/test-page?param1=value1');

            await waitForTracking(1);

            await act(async () => {
                await router.navigate('/test-page?param2=value2');
            });

            await waitForTracking(2);
        });
    });

    // One `view_page` per distinct URL (path + query + hash) the shopper lands on. Adapters
    // (GA4/GTM, TikTok, Data 360) rely on this to emit exactly one page view per navigation.
    describe('SPA navigation contract', () => {
        const trackedPaths = () =>
            vi.mocked(createEvent).mock.calls.map(([, data]) => (data as { path?: string }).path);

        it('emits once on initial load under StrictMode', async () => {
            const router = createMemoryRouter([{ path: '*', element: <PageViewTracker /> }], {
                initialEntries: ['/'],
            });
            render(
                <StrictMode>
                    <RouterProvider router={router} />
                </StrictMode>
            );

            await waitForTracking(1);
            expect(sendViewPageEvent).toHaveBeenCalledTimes(1);
        });

        it('emits once per push, query, hash, back, and forward navigation', async () => {
            const { router } = renderPageViewTracker('/');
            await waitForTracking(1);

            const steps: Array<string | number> = ['/a', '/a?color=red', '/a?color=red#reviews', -1, -1, 1];
            for (const [index, to] of steps.entries()) {
                await act(async () => {
                    await (typeof to === 'number' ? router.navigate(to) : router.navigate(to));
                });
                await waitForTracking(index + 2);
            }

            expect(trackedPaths()).toEqual([
                '/',
                '/a',
                '/a?color=red',
                '/a?color=red#reviews',
                '/a?color=red',
                '/a',
                '/a?color=red',
            ]);
            expect(sendViewPageEvent).toHaveBeenCalledTimes(7);
        });

        it('does not emit again when navigating to the current URL', async () => {
            const { router } = renderPageViewTracker('/a?color=red');
            await waitForTracking(1);

            await act(async () => {
                await router.navigate('/a?color=red');
            });
            await waitForAsyncTracking();

            expect(sendViewPageEvent).toHaveBeenCalledTimes(1);
        });

        it('skips blocklisted routes and emits on return once the reset duration has passed', async () => {
            const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
            mockUseConfig.mockReturnValue({
                ...defaultConfig,
                engagement: {
                    analytics: { ...defaultConfig.engagement.analytics, pageViewsBlocklist: ['/product'] },
                },
            });
            const { router } = renderPageViewTracker('/');
            await waitForTracking(1);

            await act(async () => {
                await router.navigate('/product/123');
            });
            await waitForAsyncTracking();
            expect(trackedPaths()).toEqual(['/']);

            now.mockReturnValue(10_000 + defaultConfig.engagement.analytics.pageViewsResetDuration);
            await act(async () => {
                await router.navigate(-1);
            });
            await waitForTracking(2);

            expect(trackedPaths()).toEqual(['/', '/']);
            now.mockRestore();
        });
    });

    describe('Error handling', () => {
        it('should skip tracking when analytics initialization fails', async () => {
            vi.mocked(getEventMediator).mockReturnValue(undefined);
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitForNoTracking();
        });

        it('should handle sendPageViewEvent errors gracefully', async () => {
            vi.mocked(sendViewPageEvent).mockImplementation(() => {
                throw new Error('Send failed');
            });

            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expect(createEvent).toHaveBeenCalled();
            });

            await waitForAsyncTracking();

            if (import.meta.env.DEV) {
                expect(mockLogger.warn).toHaveBeenCalledWith('Failed to load and send page view tracking', {
                    error: expect.any(Error),
                });
            }
        });
    });

    describe('User context', () => {
        it('should use guest when userType is undefined', async () => {
            const mockAuth = {
                usid: 'test-usid',
                userType: undefined,
            };

            mockUseAuth.mockReturnValue(mockAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expectPageViewTracked('/test-page', { userType: 'guest', usid: 'test-usid' });
            });

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: mockSiteObject.id,
                        localeId: mockSiteObject.defaultLocale,
                    },
                    mockConsentPreferences
                );
            });
        });

        it('should handle undefined usid gracefully', async () => {
            const mockAuth: SessionData = {
                accessToken: 'test-token',
                customerId: 'test-customer',
                userType: 'registered',
                usid: undefined,
            };

            mockUseAuth.mockReturnValue(mockAuth);
            mockUseConfig.mockReturnValue(defaultConfig);

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expectPageViewTracked('/test-page', {
                    userType: 'registered',
                    usid: undefined,
                    customerId: 'test-customer',
                });
            });

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: mockSiteObject.id,
                        localeId: mockSiteObject.defaultLocale,
                    },
                    mockConsentPreferences
                );
            });
        });
    });

    describe('Component rendering', () => {
        it('should render nothing (returns null)', () => {
            const { container } = renderPageViewTracker('/test-page');
            expect(container.firstChild).toBeNull();
        });
    });

    describe('Tracking consent', () => {
        it('should not track when tracking consent is declined', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);
            mockUseTrackingConsent.mockReturnValue({
                trackingConsent: TrackingConsent.Declined,
                isTrackingConsentEnabled: true,
                shouldShowBanner: false,
                setTrackingConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });
            vi.mocked(buildConsentPreferences).mockReturnValue([]);

            renderPageViewTracker('/test-page');

            await waitForNoTracking();
        });

        it('should not track when tracking consent is undefined', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);
            mockUseTrackingConsent.mockReturnValue({
                trackingConsent: undefined,
                isTrackingConsentEnabled: true,
                shouldShowBanner: true,
                setTrackingConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });
            vi.mocked(buildConsentPreferences).mockReturnValue(undefined);

            renderPageViewTracker('/test-page');

            await waitForNoTracking();
        });

        it('should track when tracking consent is accepted', async () => {
            mockUseAuth.mockReturnValue(defaultGuestAuth);
            mockUseConfig.mockReturnValue(defaultConfig);
            mockUseTrackingConsent.mockReturnValue({
                trackingConsent: TrackingConsent.Accepted,
                isTrackingConsentEnabled: true,
                shouldShowBanner: false,
                setTrackingConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expectPageViewTracked('/test-page', { userType: 'guest', usid: undefined });
            });

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: mockSiteObject.id,
                        localeId: mockSiteObject.defaultLocale,
                    },
                    mockConsentPreferences
                );
            });
        });
    });

    describe('Dynamic site/locale', () => {
        it('uses the resolved commerce locale when the translation language differs', async () => {
            mockUseSite.mockReturnValue({
                site: { id: 'SiteGenesis' },
                locale: { id: 'fr-FR' },
                language: 'en-US',
                currency: 'USD',
            });
            mockUseTranslation.mockReturnValue({ i18n: { language: 'en-US' } });

            renderPageViewTracker('/test-page');

            await waitFor(() => {
                expect(sendViewPageEvent).toHaveBeenCalledWith(
                    mockEvent,
                    mockEventMediator,
                    {
                        siteId: 'SiteGenesis',
                        localeId: 'fr-FR',
                    },
                    mockConsentPreferences
                );
            });
        });

        it('should not track when useSite returns undefined site', async () => {
            mockUseSite.mockReturnValue({
                site: undefined,
                locale: { id: mockSiteObject.defaultLocale },
                language: mockSiteObject.defaultLocale,
                currency: mockSiteObject.defaultCurrency,
            });

            renderPageViewTracker('/test-page');

            await waitForAsyncTracking();
            expect(sendViewPageEvent).not.toHaveBeenCalled();
        });
    });
});
