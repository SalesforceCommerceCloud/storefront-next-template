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
 * Analytics Hook Tests
 *
 * Tests the useAnalytics hook functionality including event tracking,
 * user context integration, and analytics provider integration.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// Unmock useAnalytics for this specific test file (overrides global mock)
vi.unmock('@/hooks/use-analytics');
import { useAnalytics } from './use-analytics';
import type { SessionData } from '@/lib/api/types';
import type { ShopperBasketsV2, ShopperProducts, ShopperSearch } from '@/scapi';
import { TrackingConsent } from '@/types/tracking-consent';
import { beginAnalyticsConsentUpdate, finishAnalyticsConsentUpdate } from '@/lib/analytics-consent';
import { mockSiteObject } from '@/test-utils/config';

vi.mock('@/providers/auth', () => ({
    useAuth: vi.fn(),
    useAnalyticsIdentity: vi.fn(),
}));

vi.mock('react-router', () => ({
    useLocation: () => ({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
    }),
}));

vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    useConfig: vi.fn(),
}));

vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    useSite: vi.fn(() => ({
        site: { id: mockSiteObject.id, supportedCurrencies: ['USD', 'EUR', 'GBP'] },
        locale: { id: mockSiteObject.defaultLocale },
        language: mockSiteObject.defaultLocale,
        currency: mockSiteObject.defaultCurrency,
    })),
}));

vi.mock('react-i18next', () => ({
    useTranslation: vi.fn(),
}));

vi.mock('./use-tracking-consent', () => ({
    useTrackingConsent: vi.fn(),
}));

vi.mock('@salesforce/storefront-next-runtime/events', () => ({
    createEvent: vi.fn(),
    getEventMediator: vi.fn(),
}));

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

import { useAuth, useAnalyticsIdentity } from '@/providers/auth';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useTranslation } from 'react-i18next';
import { getAllAdapters, buildConsentPreferences } from '@/lib/adapters';
import { initializeEngagementAdapters } from '@/lib/adapters/engagement/register';
import { createEvent, getEventMediator, type EventMediator } from '@salesforce/storefront-next-runtime/events';
import { ensureAdaptersInitialized } from '@/lib/adapters/engagement/initialize';
import { useTrackingConsent } from './use-tracking-consent';

const mockAnalytics: EventMediator = {
    track: vi.fn(),
};

// Mock user
const mockAuth: SessionData = {
    accessToken: 'test-token',
    refreshToken: 'test-refresh-token',
    usid: 'test-usid',
    customerId: 'test-customer-id',
    idpAccessToken: 'test-idp-token',
    userType: 'registered',
};

// Mock product data
const mockProduct: ShopperProducts.schemas['Product'] = {
    id: 'test-product-id',
    name: 'Test Product',
    type: {
        master: true,
    },
} as ShopperProducts.schemas['Product'];

// Mock cart item data
const mockCartItem: ShopperBasketsV2.schemas['ProductItem'] = {
    itemId: 'test-cart-item-id',
    productId: 'test-product-id',
    quantity: 2,
    price: 29.99,
    product: {} as Partial<ShopperProducts.schemas['Product']>,
} as ShopperBasketsV2.schemas['ProductItem'];

// Mock basket data
const mockBasket: ShopperBasketsV2.schemas['Basket'] = {
    basketId: 'test-basket-id',
    productSubTotal: 59.98,
    productItems: [mockCartItem],
} as ShopperBasketsV2.schemas['Basket'];

// Mock search result data
const mockSearchResult: ShopperSearch.schemas['ProductSearchHit'] = {
    productId: 'test-product-id',
    productName: 'Test Product',
    currency: mockSiteObject.defaultCurrency,
    price: 29.99,
} as ShopperSearch.schemas['ProductSearchHit'];

// Mock category data
const mockCategory: ShopperProducts.schemas['Category'] = {
    id: 'test-category-id',
    name: 'Test Category',
} as ShopperProducts.schemas['Category'];

describe('useAnalytics', () => {
    const mockConsentCategories = ['necessary', 'analytics', 'marketing', 'personalization'];
    const mockConsentPreferences = [...mockConsentCategories];
    const mockConfig = {
        engagement: {
            adapters: {
                einstein: { enabled: true },
            },
            analytics: {
                trackingConsent: {
                    consentCategories: mockConsentCategories,
                },
            },
        },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useAnalyticsIdentity).mockReset();
        document.cookie = 'currency=; Max-Age=0; path=/';
        document.cookie = 'currency.v2=; Max-Age=0; path=/';

        // Setup default mocks
        vi.mocked(useConfig).mockReturnValue(mockConfig as any);
        vi.mocked(useSite).mockReturnValue({
            site: { id: mockSiteObject.id, supportedCurrencies: ['USD', 'EUR', 'GBP'] },
            locale: { id: mockSiteObject.defaultLocale },
            language: mockSiteObject.defaultLocale,
            currency: mockSiteObject.defaultCurrency,
        } as any);
        vi.mocked(useTranslation).mockReturnValue({ i18n: { language: mockSiteObject.defaultLocale } } as any);
        vi.mocked(getAllAdapters).mockReturnValue([]);
        vi.mocked(initializeEngagementAdapters).mockResolvedValue(undefined);
        vi.mocked(ensureAdaptersInitialized).mockResolvedValue(undefined);
        vi.mocked(getEventMediator).mockReturnValue(mockAnalytics);
        vi.mocked(createEvent).mockImplementation(
            (eventType, data) =>
                ({
                    eventType,
                    ...data,
                }) as any
        );

        // Default to tracking consent accepted for all existing tests
        vi.mocked(useTrackingConsent).mockReturnValue({
            trackingConsent: TrackingConsent.Accepted,
            isTrackingConsentEnabled: true,
            shouldShowBanner: false,
            setTrackingConsent: vi.fn(),
            persistenceStatus: 'idle',
            requestedConsent: undefined,
            retryTrackingConsent: vi.fn(),
            publishConsent: vi.fn(),
            createConsentGuard: () => () => true,
            defaultTrackingConsent: TrackingConsent.Declined,
        });

        // Default: accepted consent returns all categories
        vi.mocked(buildConsentPreferences).mockReturnValue(mockConsentPreferences);

        // Mock window.__APP_CONFIG__
        if (typeof window !== 'undefined') {
            (window as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
                engagement: {
                    adapters: {
                        einstein: { enabled: true },
                    },
                },
            };
        }
    });

    it('waits for the current shopper identity before sending a product event', async () => {
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() =>
            Promise.resolve({
                userType: 'guest',
                usid: 'verified',
                customerId: 'derived',
            })
        );
        const { result } = renderHook(() => useAnalytics());
        await act(async () => {
            await result.current.trackViewProduct({ product: mockProduct });
        });
        expect(createEvent).toHaveBeenCalledWith(
            'view_product',
            expect.objectContaining({
                payload: expect.objectContaining({ usid: 'verified', customerId: 'derived' }),
            })
        );
    });

    it('does not send an event when identity resolution fails', async () => {
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() => Promise.resolve(undefined));
        const { result } = renderHook(() => useAnalytics());
        await act(async () => {
            await result.current.trackViewProduct({ product: mockProduct });
        });
        expect(createEvent).not.toHaveBeenCalled();
    });

    it.each([
        TrackingConsent.Accepted,
        TrackingConsent.Declined,
    ])('respects server-resolved DNT %s for a CCT guest', async (consent) => {
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() =>
            Promise.resolve({
                userType: 'guest',
                usid: 'verified',
                customerId: 'derived',
                trackingConsent: consent,
            })
        );
        const { result } = renderHook(() => useAnalytics());
        await act(async () => {
            await result.current.trackViewProduct({ product: mockProduct });
        });
        expect(createEvent).toHaveBeenCalledTimes(consent === TrackingConsent.Accepted ? 1 : 0);
    });

    it('does not send a pending event after tracking consent is declined', async () => {
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        let finish!: (value: {
            userType: 'guest';
            usid: string;
            customerId: string;
            trackingConsent: TrackingConsent;
        }) => void;
        vi.mocked(useAnalyticsIdentity).mockReturnValue(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        let pending!: Promise<boolean>;
        act(() => {
            pending = Promise.resolve(result.current.trackViewProduct({ product: mockProduct }));
        });
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        vi.mocked(useTrackingConsent).mockReturnValue({
            trackingConsent: TrackingConsent.Declined,
            isTrackingConsentEnabled: true,
        } as never);
        rerender();
        await act(async () => {
            finish({
                userType: 'guest',
                usid: 'verified',
                customerId: 'derived',
                trackingConsent: TrackingConsent.Accepted,
            });
            await pending;
        });
        expect(createEvent).not.toHaveBeenCalled();
    });

    it('does not send a CCT event after DNT changes in another tab', async () => {
        document.cookie = 'dw_dnt=1; path=/';
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
            engagement: {
                ...mockConfig.engagement,
                analytics: { trackingConsent: { enabled: true, consentCategories: mockConsentCategories } },
            },
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() =>
            Promise.resolve({ userType: 'guest', usid: 'verified', trackingConsent: TrackingConsent.Accepted })
        );
        const { result } = renderHook(() => useAnalytics());
        await act(async () => {
            await result.current.trackViewProduct({ product: mockProduct });
        });
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        document.cookie = 'dw_dnt=; max-age=0; path=/';
    });

    it('does not send an event for the previous shopper when the session changes during adapter initialization', async () => {
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
        } as never);
        vi.mocked(useTrackingConsent).mockReturnValue({
            trackingConsent: undefined,
            isTrackingConsentEnabled: false,
            createConsentGuard: () => () => true,
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() =>
            Promise.resolve({ userType: 'guest', usid: 'old-usid', customerId: 'old-id' })
        );
        let finish!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const { result } = renderHook(() => useAnalytics());
        let pending!: Promise<boolean>;
        act(() => {
            pending = Promise.resolve(result.current.trackViewProduct({ product: mockProduct }));
        });
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        document.cookie = `__sfdc_wishlist_session_${mockSiteObject.id}=new-shopper; path=/`;
        await act(async () => {
            finish();
            await pending;
        });
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        document.cookie = `__sfdc_wishlist_session_${mockSiteObject.id}=; max-age=0; path=/`;
    });

    it('does not send an in-flight CCT event after the shopper selects decline', async () => {
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() =>
            Promise.resolve({ userType: 'guest', usid: 'verified', trackingConsent: TrackingConsent.Accepted })
        );
        let finish!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const { result } = renderHook(() => useAnalytics());
        let pending!: Promise<boolean>;
        act(() => {
            pending = Promise.resolve(result.current.trackViewProduct({ product: mockProduct }));
        });
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        const revision = beginAnalyticsConsentUpdate(TrackingConsent.Declined);
        await act(async () => {
            finish();
            await pending;
        });
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        document.cookie = 'dw_dnt=1; path=/';
        finishAnalyticsConsentUpdate(revision, TrackingConsent.Declined);
        document.cookie = 'dw_dnt=; max-age=0; path=/';
    });

    it('does not send an event after switching sites during adapter initialization', async () => {
        vi.mocked(useConfig).mockReturnValue({
            ...mockConfig,
            auth: { clientContextTokenEnabled: true },
        } as never);
        vi.mocked(useTrackingConsent).mockReturnValue({
            isTrackingConsentEnabled: false,
            createConsentGuard: () => () => true,
        } as never);
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest' });
        vi.mocked(useAnalyticsIdentity).mockReturnValue(() => Promise.resolve({ userType: 'guest', usid: 'old-usid' }));
        let finish!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(
            new Promise<void>((resolve) => {
                finish = resolve;
            })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        let pending!: Promise<boolean>;
        act(() => {
            pending = Promise.resolve(result.current.trackViewProduct({ product: mockProduct }));
        });
        await waitFor(() => expect(finish).toBeTypeOf('function'));
        vi.mocked(useSite).mockReturnValue({ site: { id: 'another-site' }, locale: { id: 'en-US' } } as never);
        rerender();
        await act(async () => {
            finish();
            await pending;
        });
        expect(mockAnalytics.track).not.toHaveBeenCalled();
    });

    describe('event currency', () => {
        const setCurrency = (value: string, name = 'currency') => {
            document.cookie = `${name}=${encodeURIComponent(btoa(JSON.stringify(value)))}; path=/`;
        };

        it('delivers creation-time currency through the real factory and mediator to an adapter', async () => {
            const events = await vi.importActual<typeof import('@salesforce/storefront-next-runtime/events')>(
                '@salesforce/storefront-next-runtime/events'
            );
            events.resetEventMediator();
            const sendEvent = vi.fn().mockResolvedValue(undefined);
            const mediator = events.getEventMediator(() => [{ name: 'recording', sendEvent }]);
            vi.mocked(getEventMediator).mockReturnValue(mediator);
            vi.mocked(createEvent).mockImplementation(events.createEvent);
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            const { result } = renderHook(() => useAnalytics());
            try {
                setCurrency('EUR');
                await result.current.trackViewProduct({ product: mockProduct });
                setCurrency('GBP');
                await result.current.trackCartItemAdd({ cartItems: [mockCartItem] });
                await result.current.trackCheckoutStart({ basket: mockBasket });
                await waitFor(() => expect(sendEvent).toHaveBeenCalledTimes(3));
                expect(sendEvent.mock.calls.map(([event]) => [event.eventType, event.currency])).toEqual([
                    ['view_product', 'EUR'],
                    ['cart_item_add', 'GBP'],
                    ['checkout_start', 'GBP'],
                ]);
            } finally {
                events.resetEventMediator();
            }
        });

        it('reads a custom cookie again after initialization without a re-render', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            vi.mocked(useConfig).mockReturnValue({
                ...mockConfig,
                siteContext: { currencyCookieName: 'currency.v2' },
            } as ReturnType<typeof useConfig>);
            let initialize!: () => void;
            vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    initialize = resolve;
                })
            );
            setCurrency('EUR', 'currency.v2');
            const { result } = renderHook(() => useAnalytics());
            const pending = result.current.trackViewProduct({ product: mockProduct });
            await act(async () => {
                await Promise.resolve();
            });
            setCurrency('GBP', 'currency.v2');
            initialize();
            await pending;
            expect(mockAnalytics.track).toHaveBeenLastCalledWith(
                expect.objectContaining({ currency: 'GBP' }),
                expect.anything(),
                expect.anything()
            );
            setCurrency('EUR', 'currency.v2');
            await result.current.trackViewPage({ url: '/next' });
            expect(mockAnalytics.track).toHaveBeenLastCalledWith(
                expect.objectContaining({ currency: 'EUR' }),
                expect.anything(),
                expect.anything()
            );
        });

        it.each([
            undefined,
            'garbage',
            encodeURIComponent(btoa(JSON.stringify('JPY'))),
        ])('uses site-context currency for unusable cookie %s', async (value) => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            if (value !== undefined) document.cookie = `currency=${value}; path=/`;
            const { result } = renderHook(() => useAnalytics());
            await result.current.trackViewPage({ url: '/' });
            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({ currency: mockSiteObject.defaultCurrency }),
                expect.anything(),
                expect.anything()
            );
        });
    });

    it('reports skipped consent and a successful mediator handoff after acceptance', async () => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        vi.mocked(buildConsentPreferences).mockReturnValue(undefined);
        const { result, rerender } = renderHook(() => useAnalytics());
        expect(await result.current.trackViewProduct({ product: mockProduct })).toBe(false);
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        vi.mocked(buildConsentPreferences).mockReturnValue(mockConsentPreferences);
        rerender();
        expect(await result.current.trackViewProduct({ product: mockProduct })).toBe(true);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(1);
    });

    it.each([
        'withdrawal',
        'navigation',
        'abort',
        'unmount',
    ])('cancels %s during adapter initialization', async (change) => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender, unmount } = renderHook(() => useAnalytics());
        const controller = new AbortController();
        const pending = result.current.trackViewProduct({ product: mockProduct }, controller.signal);
        await act(async () => {
            await Promise.resolve();
        });
        if (change === 'withdrawal') {
            vi.mocked(buildConsentPreferences).mockReturnValue([]);
            rerender();
        } else if (change === 'navigation') {
            window.history.replaceState({}, '', '/departed');
            rerender();
        } else if (change === 'abort') controller.abort();
        else unmount();
        initialize();
        expect(await pending).toBe(false);
        expect(mockAnalytics.track).not.toHaveBeenCalled();
    });

    it.each([
        'checkout_start',
        'checkout_step',
        'wishlist_viewed',
        'view_recommender',
        'view_search_suggestion',
    ])('cancels pending %s after consent withdrawal', async (eventType) => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        const analytics = result.current;
        const pending =
            eventType === 'checkout_start'
                ? analytics.trackCheckoutStart({ basket: mockBasket })
                : eventType === 'checkout_step'
                  ? analytics.trackCheckoutStep({ basket: mockBasket, stepName: 'PAYMENT', stepNumber: 4 })
                  : eventType === 'wishlist_viewed'
                    ? analytics.trackWishlistViewed()
                    : eventType === 'view_recommender'
                      ? analytics.trackViewRecommender({
                            recommenderId: 'reco',
                            recommenderName: 'similar',
                            products: [mockSearchResult],
                        })
                      : analytics.trackViewSearchSuggestions({ searchInputText: 'shoe', suggestions: ['Shoes'] });
        await act(async () => {
            await Promise.resolve();
        });
        vi.mocked(buildConsentPreferences).mockReturnValue([]);
        rerender();
        initialize();
        expect(await pending).toBe(false);
        expect(mockAnalytics.track).not.toHaveBeenCalled();
    });

    it('keeps pending category handoff eligible across filters-panel and hash changes', async () => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        window.history.replaceState({}, '', '/category/shoes');
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        const pending = result.current.trackViewCategory({
            category: mockCategory,
            searchResults: [],
            sort: '',
            refinements: {},
        });
        await act(async () => {
            await Promise.resolve();
        });
        window.history.replaceState({}, '', '/category/shoes?filters=true#grid');
        rerender();
        initialize();
        expect(await pending).toBe(true);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(1);
    });

    it('does not revive pending work after withdrawal and reacceptance', async () => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        const pending = result.current.trackViewProduct({ product: mockProduct });
        await act(async () => {
            await Promise.resolve();
        });
        vi.mocked(buildConsentPreferences).mockReturnValue([]);
        rerender();
        vi.mocked(buildConsentPreferences).mockReturnValue(mockConsentPreferences);
        rerender();
        initialize();
        expect(await pending).toBe(false);
        expect(await result.current.trackViewProduct({ product: mockProduct })).toBe(true);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(1);
    });

    it.each([
        'view',
        'action',
        'departed action',
    ])('uses current auth for a pending %s after adapter initialization', async (kind) => {
        vi.mocked(useAuth).mockReturnValue({ userType: 'guest', usid: 'guest-usid', customerId: 'guest-customer-id' });
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender, unmount } = renderHook(() => useAnalytics());
        const pending =
            kind === 'view'
                ? result.current.trackViewProduct({ product: mockProduct })
                : result.current.trackCartItemAdd({ cartItems: [mockCartItem] });
        await act(async () => {
            await Promise.resolve();
        });
        expect(ensureAdaptersInitialized).toHaveBeenCalledTimes(1);
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        const registeredAuth = { ...mockAuth, encUserId: 'registered-enc-user-id' };
        vi.mocked(useAuth).mockReturnValue(registeredAuth);
        rerender();
        if (kind === 'departed action') {
            window.history.replaceState({}, '', '/completed-action');
            rerender();
            unmount();
        }
        initialize();
        expect(await pending).toBe(true);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(1);
        expect(mockAnalytics.track).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: kind === 'view' ? 'view_product' : 'cart_item_add',
                payload: {
                    userType: registeredAuth.userType,
                    encUserId: registeredAuth.encUserId,
                    usid: registeredAuth.usid,
                    customerId: registeredAuth.customerId,
                },
            }),
            { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
            mockConsentPreferences
        );
    });

    it.each([
        false,
        true,
    ])('waits for auth that becomes unknown during initialization (cancelled: %s)', async (cancelled) => {
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        let initialize!: () => void;
        vi.mocked(ensureAdaptersInitialized).mockReturnValueOnce(
            new Promise<void>((resolve) => {
                initialize = resolve;
            })
        );
        const { result, rerender } = renderHook(() => useAnalytics());
        const controller = new AbortController();
        const pending = result.current.trackViewProduct({ product: mockProduct }, controller.signal);
        await act(async () => {
            await Promise.resolve();
        });
        vi.mocked(useAuth).mockReturnValue(undefined);
        rerender();
        await act(async () => {
            initialize();
            await Promise.resolve();
        });
        expect(mockAnalytics.track).not.toHaveBeenCalled();
        if (cancelled) controller.abort();
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        rerender();
        expect(await pending).toBe(!cancelled);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    });

    it('waits for available auth without losing the original pending view', async () => {
        vi.mocked(useAuth).mockReturnValue(undefined);
        const { result, rerender } = renderHook(() => useAnalytics());
        const pending = result.current.trackViewProduct({ product: mockProduct });
        rerender();
        vi.mocked(useAuth).mockReturnValue(mockAuth);
        rerender();
        expect(await pending).toBe(true);
        expect(mockAnalytics.track).toHaveBeenCalledTimes(1);
    });

    describe('trackViewPage', () => {
        it('uses the resolved commerce locale when the translation language differs', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            vi.mocked(useSite).mockReturnValue({
                site: { id: mockSiteObject.id, supportedCurrencies: ['USD', 'EUR', 'GBP'] },
                locale: { id: mockSiteObject.defaultLocale },
                language: 'en-US',
                currency: mockSiteObject.defaultCurrency,
            } as any);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.anything(),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });

        it('should track page view for user', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_page',
                    path: '/test-page',
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });

        it('should not track when auth is undefined', async () => {
            vi.mocked(useAuth).mockReturnValue(undefined);

            const { result } = renderHook(() => useAnalytics());

            // Call tracking function - promise will hang waiting for auth
            void result.current.trackViewPage({ url: '/test-page' });

            // Wait a bit to ensure no tracking happens when auth is undefined
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 100));
            });

            // Tracking should not have occurred because auth is undefined
            expect(mockAnalytics.track).not.toHaveBeenCalled();

            // The promise is still pending (won't resolve without auth)
            // We can't easily test the promise resolution in this scenario,
            // but we've verified that tracking doesn't happen when auth is undefined
        });

        it('should track page view for guest user', async () => {
            const guestAuth: SessionData = {
                userType: 'guest',
            };

            vi.mocked(useAuth).mockReturnValue(guestAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_page',
                    path: '/test-page',
                    payload: {
                        userType: 'guest',
                        usid: undefined,
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackViewProduct', () => {
        it('should track product view with correct user context', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            window.history.replaceState({}, '', '/global/en-GB/product/test-product-id?color=blue#details');

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewProduct({ product: mockProduct });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_product',
                    path: '/global/en-GB/product/test-product-id?color=blue#details',
                    product: mockProduct,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackCartItemAdd', () => {
        it('should track add to cart with cart items', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackCartItemAdd({ cartItems: [mockCartItem] });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'cart_item_add',
                    cartItems: [mockCartItem],
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackCheckoutStart', () => {
        it('should track checkout start with basket data', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackCheckoutStart({ basket: mockBasket });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'checkout_start',
                    basket: mockBasket,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackCheckoutStep', () => {
        it('should track checkout step with step name, number, and basket', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackCheckoutStep({
                stepName: 'shipping',
                stepNumber: 1,
                basket: mockBasket,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'checkout_step',
                    stepName: 'shipping',
                    stepNumber: 1,
                    basket: mockBasket,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackViewSearch', () => {
        it('should track search with query and results', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            window.history.replaceState({}, '', '/global/en-GB/search?q=test%20search#results');

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewSearch({
                searchResultId: 'search-result-id',
                startsSearchExecution: true,
                searchInputText: 'test search',
                searchResults: [mockSearchResult],
                sort: 'price-asc',
                refinements: {},
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_search',
                    path: '/global/en-GB/search?q=test%20search#results',
                    searchResultId: 'search-result-id',
                    startsSearchExecution: true,
                    searchInputText: 'test search',
                    searchResults: [mockSearchResult],
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackViewCategory', () => {
        it('should track category view with category and search results', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
            window.history.replaceState({}, '', '/global/en-GB/category/shoes?color=blue#grid');

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewCategory({
                category: mockCategory,
                searchResults: [mockSearchResult],
                sort: 'price-asc',
                refinements: {},
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_category',
                    path: '/global/en-GB/category/shoes?color=blue#grid',
                    category: mockCategory,
                    searchResults: [mockSearchResult],
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('paging fields (FU4)', () => {
        it('forwards offset/limit/total on trackViewSearch', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewSearch({
                searchResultId: 'search-result-id',
                startsSearchExecution: false,
                searchInputText: 'test search',
                searchResults: [mockSearchResult],
                sort: 'price-asc',
                refinements: {},
                offset: 24,
                limit: 12,
                total: 100,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_search',
                    offset: 24,
                    limit: 12,
                    total: 100,
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });

        it('forwards offset/limit/total on trackViewCategory', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewCategory({
                category: mockCategory,
                searchResults: [mockSearchResult],
                sort: 'price-asc',
                refinements: {},
                offset: 24,
                limit: 12,
                total: 100,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_category',
                    offset: 24,
                    limit: 12,
                    total: 100,
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackViewRecommender', () => {
        it('tracks a recommender impression with recommender ids and products', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewRecommender({
                recommenderId: 'reco-uuid-1',
                recommenderName: 'pdp-similar-items',
                products: [mockSearchResult],
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_recommender',
                    recommenderId: 'reco-uuid-1',
                    recommenderName: 'pdp-similar-items',
                    products: [mockSearchResult],
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackClickProductInRecommender', () => {
        it('tracks a recommender product click with recommender ids and product', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackClickProductInRecommender({
                recommenderId: 'reco-uuid-1',
                recommenderName: 'pdp-similar-items',
                product: mockSearchResult,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'click_product_in_recommender',
                    recommenderId: 'reco-uuid-1',
                    recommenderName: 'pdp-similar-items',
                    product: mockSearchResult,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackClickProductInSearch', () => {
        it('should track product click in search with search text and product', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackClickProductInSearch({
                searchInputText: 'test search',
                product: mockSearchResult,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'click_product_in_search',
                    searchInputText: 'test search',
                    product: mockSearchResult,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('trackClickProductInCategory', () => {
        it('should track product click in category with category and product', async () => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackClickProductInCategory({
                category: mockCategory,
                product: mockSearchResult,
            });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'click_product_in_category',
                    category: mockCategory,
                    product: mockSearchResult,
                    payload: {
                        userType: 'registered',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('user context handling', () => {
        it('should use guest as fallback when userType is undefined', async () => {
            const mockAuthWithUndefinedUserType = {
                ...mockAuth,
                userType: undefined,
            };

            vi.mocked(useAuth).mockReturnValue(mockAuthWithUndefinedUserType);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: {
                        userType: 'guest',
                        usid: 'test-usid',
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });

        it('should handle undefined usid gracefully', async () => {
            const mockAuthWithUndefinedUsid = {
                ...mockAuth,
                usid: undefined,
            };

            vi.mocked(useAuth).mockReturnValue(mockAuthWithUndefinedUsid);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    payload: {
                        userType: 'registered',
                        usid: undefined,
                        customerId: 'test-customer-id',
                    },
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });
    });

    describe('tracking consent', () => {
        beforeEach(() => {
            vi.mocked(useAuth).mockReturnValue(mockAuth);
        });

        it('should not track when tracking consent is declined', async () => {
            vi.mocked(useTrackingConsent).mockReturnValue({
                trackingConsent: TrackingConsent.Declined,
                isTrackingConsentEnabled: true,
                shouldShowBanner: false,
                setTrackingConsent: vi.fn(),
                persistenceStatus: 'idle',
                requestedConsent: undefined,
                retryTrackingConsent: vi.fn(),
                publishConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });
            vi.mocked(buildConsentPreferences).mockReturnValue([]);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).not.toHaveBeenCalled();
        });

        it('should not track when tracking consent is undefined', async () => {
            vi.mocked(useTrackingConsent).mockReturnValue({
                trackingConsent: undefined,
                isTrackingConsentEnabled: true,
                shouldShowBanner: true,
                setTrackingConsent: vi.fn(),
                persistenceStatus: 'idle',
                requestedConsent: undefined,
                retryTrackingConsent: vi.fn(),
                publishConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });
            vi.mocked(buildConsentPreferences).mockReturnValue(undefined);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).not.toHaveBeenCalled();
        });

        it('should track when tracking consent is accepted', async () => {
            vi.mocked(useTrackingConsent).mockReturnValue({
                trackingConsent: TrackingConsent.Accepted,
                isTrackingConsentEnabled: true,
                shouldShowBanner: false,
                setTrackingConsent: vi.fn(),
                persistenceStatus: 'idle',
                requestedConsent: undefined,
                retryTrackingConsent: vi.fn(),
                publishConsent: vi.fn(),
                createConsentGuard: () => () => true,
                defaultTrackingConsent: TrackingConsent.Declined,
            });

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewPage({ url: '/test-page' });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_page',
                    path: '/test-page',
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                mockConsentPreferences
            );
        });

        it('should pass consentPreferences to mediator.track', async () => {
            const customPreferences = ['necessary', 'analytics'];
            vi.mocked(buildConsentPreferences).mockReturnValue(customPreferences);

            const { result } = renderHook(() => useAnalytics());

            await result.current.trackViewProduct({ product: mockProduct });

            expect(mockAnalytics.track).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: 'view_product',
                }),
                { siteId: mockSiteObject.id, localeId: mockSiteObject.defaultLocale },
                customPreferences
            );
        });
    });
});
