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
import { StrictMode, useLayoutEffect, type PropsWithChildren } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
    createMemoryRouter,
    createStaticHandler,
    createStaticRouter,
    StaticRouterProvider,
    Outlet,
    RouterProvider,
    useRouteLoaderData,
    useLocation,
    useNavigate,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConsentAwareEventMediator, resetEventMediator } from '@salesforce/storefront-next-runtime/events';
import AuthProvider, { AuthContext, useAuth } from '@/providers/auth';
import { TrackingConsentLifetime, TrackingConsentProvider } from '@/providers/tracking-consent';
import { useTrackingConsent } from '@/hooks/use-tracking-consent';
import { useAnalytics } from '@/hooks/use-analytics';
import { useAttribution } from '@/hooks/use-attribution';
import { EngagementConsentObserver } from '@/analytics/engagement-consent-observer';
import { PageViewTracker } from '@/analytics/page-view-tracker';
import { TrackingConsentBanner } from '@/components/tracking-consent-banner';
import { ensureAdaptersInitialized } from '@/lib/adapters/engagement/initialize';
import { addAdapter, getAllAdapters, removeAdapter } from '@/lib/adapters/engagement/store';
import { resourceRoutes } from '@/route-paths';
import { mockConfig } from '@/test-utils/config';
import { TrackingConsent } from '@/types/tracking-consent';
import type { PublicSessionData } from '@/lib/api/types';
import { withRouter } from '../../.storybook/decorators/with-router';

vi.unmock('@/hooks/use-analytics');
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ useConfig: () => config }));
vi.mock('@salesforce/storefront-next-runtime/site-context', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/site-context')>()),
    useSite: () => ({ site: { id: 'test' }, locale: { id: 'en-US' } }),
}));
vi.mock('@/lib/adapters/engagement/initialize', () => ({ ensureAdaptersInitialized: vi.fn() }));

const accepted = TrackingConsent.Accepted;
const declined = TrackingConsent.Declined;
const consentConfig = {
    enabled: true,
    defaultTrackingConsent: declined,
    consentCategories: ['analytics', 'marketing'],
};
let config = {
    ...mockConfig,
    engagement: {
        ...mockConfig.engagement,
        analytics: {
            ...mockConfig.engagement.analytics,
            trackingConsent: consentConfig,
            pageViewsBlocklist: ['/', '/next'],
        },
    },
};
function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
const routers: ReturnType<typeof createMemoryRouter>[] = [];
const notify = vi.fn();
const send = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
    vi.clearAllMocks();
    document.cookie = 'dw_dnt=; Max-Age=0; path=/';
    resetEventMediator();
    for (const adapter of getAllAdapters()) removeAdapter(adapter.name);
    config = {
        ...config,
        auth: { ...config.auth, clientContextTokenEnabled: false },
        engagement: {
            ...config.engagement,
            analytics: {
                ...config.engagement.analytics,
                trackingConsent: { ...consentConfig },
                pageViewsBlocklist: ['/', '/next'],
            },
        },
    };
    vi.mocked(ensureAdaptersInitialized).mockResolvedValue(undefined);
    addAdapter('recording', { name: 'recording', onConsentChange: notify, sendEvent: send });
});
afterEach(() => {
    document.cookie = 'dw_dnt=; Max-Age=0; path=/';
    for (const router of routers.splice(0)) router.dispose();
});

async function mount(
    options: {
        consent?: TrackingConsent;
        enabled?: boolean;
        unknown?: boolean;
        banner?: boolean;
        attribution?: boolean;
    } = {}
) {
    if (options.enabled === false) config.engagement.analytics.trackingConsent.enabled = false;
    let session: PublicSessionData = {
        userType: 'guest',
        usid: 'shopper',
        authContextVersion: 'v1',
        trackingConsent: options.unknown ? undefined : (options.consent ?? accepted),
    };
    let loaderGate: ReturnType<typeof deferred<PublicSessionData>> | undefined;
    const requests: {
        choice: TrackingConsent;
        id: string;
        request: Request;
        result: ReturnType<typeof deferred<unknown>>;
    }[] = [];
    let latest!: ReturnType<typeof useTrackingConsent>;
    let second!: ReturnType<typeof useTrackingConsent>;
    let analytics!: ReturnType<typeof useAnalytics>;
    function Probe({ other = false }: { other?: boolean }) {
        const consent = useTrackingConsent();
        const tracker = useAnalytics();
        useLayoutEffect(() => {
            if (other) second = consent;
            else {
                latest = consent;
                analytics = tracker;
            }
        });
        return (
            <output aria-label={other ? 'second' : 'consent'}>
                {consent.trackingConsent}:{consent.persistenceStatus}
            </output>
        );
    }
    function AttributionProbe() {
        useAttribution();
        return null;
    }
    function Owner() {
        const auth = useRouteLoaderData<PublicSessionData>('session');
        return (
            <AuthContext value={auth}>
                <TrackingConsentProvider config={config.engagement.analytics.trackingConsent}>
                    <EngagementConsentObserver />
                    <Probe />
                    <Probe other />
                    <PageViewTracker />
                    {options.attribution && <AttributionProbe />}
                    {options.banner && <TrackingConsentBanner />}
                    <Outlet />
                </TrackingConsentProvider>
            </AuthContext>
        );
    }
    const router = createMemoryRouter([
        {
            path: '/',
            Component: Owner,
            ErrorBoundary: Owner,
            HydrateFallback: () => null,
            children: [
                {
                    id: 'session',
                    loader: () => loaderGate?.promise ?? session,
                    ErrorBoundary: () => <p>Session error</p>,
                    children: [
                        { index: true, element: <p>Home</p> },
                        { path: 'next', element: <p>Next</p> },
                    ],
                },
            ],
        },
        {
            path: resourceRoutes.updateTrackingConsent,
            action: async ({ request }) => {
                const form = await request.formData();
                const result = deferred<unknown>();
                requests.push({
                    choice: form.get('trackingConsent') as TrackingConsent,
                    id: String(form.get('consentIntent')),
                    request,
                    result,
                });
                const response = await result.promise;
                if (response instanceof Error) throw response;
                return response;
            },
        },
    ]);
    routers.push(router);
    // Initial loaders resolve asynchronously. Flush their render and Strict Mode effect replay
    // before the fixture exposes a setter, so replay cannot disconnect an already active save.
    await act(() => {
        render(
            <StrictMode>
                <TrackingConsentLifetime>
                    <RouterProvider router={router} />
                </TrackingConsentLifetime>
            </StrictMode>
        );
        return Promise.resolve();
    });
    await screen.findByLabelText('consent');
    return {
        router,
        requests,
        get latest() {
            return latest;
        },
        get second() {
            return second;
        },
        get analytics() {
            return analytics;
        },
        choose(choice: TrackingConsent, other = false) {
            const result = { status: 'pending' as 'pending' | 'resolved' | 'rejected' };
            let completion!: Promise<void>;
            act(() => {
                completion = (other ? second : latest).setTrackingConsent(choice).then(
                    () => {
                        result.status = 'resolved';
                    },
                    () => {
                        result.status = 'rejected';
                    }
                );
            });
            return { result, completion };
        },
        holdLoader() {
            loaderGate = deferred<PublicSessionData>();
            return loaderGate;
        },
        releaseLoader() {
            loaderGate = undefined;
        },
        get session() {
            return session;
        },
        async revalidate(patch: Partial<PublicSessionData> = {}) {
            session = { ...session, ...patch };
            await act(async () => {
                await router.revalidate();
            });
        },
        async finish(index: number, success = true) {
            const write = requests[index];
            if (success) session = { ...session, trackingConsent: write.choice };
            await act(async () => {
                write.result.resolve({ success, trackingConsent: write.choice, consentIntent: write.id });
                await write.result.promise;
            });
        },
        async respond(index: number, response: unknown) {
            await act(async () => {
                requests[index].result.resolve(response);
                await requests[index].result.promise;
            });
        },
    };
}

describe('shared TrackingConsentProvider', () => {
    it.each([
        'current',
        'unavailable',
        'different shopper',
        'superseded by decline',
        'decline during identity resolution',
        'decline without session marker',
        'customer change without session marker',
    ] as const)('confirms CCT consent through the current identity (%s)', async (identityResult) => {
        if (identityResult !== 'customer change without session marker') {
            document.cookie = '__sfdc_wishlist_session_test=stable; path=/';
        }
        let session: PublicSessionData = { userType: 'guest' };
        let latest!: ReturnType<typeof useTrackingConsent>;
        const identityGate = deferred<Response>();
        const logoutIdentityGate = deferred<Response>();
        let holdLogoutIdentity = false;
        let reads = 0;
        let writes = 0;
        let usid = 'shopper-a';
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            reads++;
            if (reads === 2) return identityGate.promise;
            if (holdLogoutIdentity) {
                holdLogoutIdentity = false;
                return logoutIdentityGate.promise;
            }
            return Response.json({
                siteId: 'test',
                userType: session.userType,
                usid,
                customerId: session.customerId,
                trackingConsent: session.trackingConsent,
            });
        });
        function Probe() {
            latest = useTrackingConsent();
            const auth = useAuth();
            return (
                <output>
                    {latest.persistenceStatus}:{auth?.usid}
                </output>
            );
        }
        function Owner() {
            const auth = useRouteLoaderData<PublicSessionData>('root');
            return (
                <AuthProvider value={auth} siteId="test" clientContextTokenEnabled>
                    <TrackingConsentProvider config={consentConfig} clientContextTokenEnabled siteId="test">
                        <Probe />
                        <Outlet />
                    </TrackingConsentProvider>
                </AuthProvider>
            );
        }
        const router = createMemoryRouter([
            {
                id: 'root',
                path: '/',
                loader: () => session,
                Component: Owner,
                children: [{ index: true, element: <p>Home</p> }],
            },
            {
                path: resourceRoutes.updateTrackingConsent,
                action: async ({ request }) => {
                    writes++;
                    const form = await request.formData();
                    const choice = form.get('trackingConsent') as TrackingConsent;
                    document.cookie = `dw_dnt=${choice}; path=/`;
                    session = { ...session, trackingConsent: choice };
                    return { success: true, trackingConsent: choice, consentIntent: form.get('consentIntent') };
                },
            },
        ]);
        routers.push(router);
        try {
            await act(async () => {
                render(
                    <TrackingConsentLifetime>
                        <RouterProvider router={router} />
                    </TrackingConsentLifetime>
                );
                await Promise.resolve();
            });
            await waitFor(() => expect(screen.getByText('idle:shopper-a')).toBeInTheDocument());
            let outcome = 'pending';
            act(() => {
                void latest.setTrackingConsent(accepted).then(
                    () => {
                        outcome = 'saved';
                    },
                    () => {
                        outcome = 'rejected';
                    }
                );
            });
            await waitFor(() => expect(reads).toBeGreaterThan(1));
            expect(outcome).toBe('pending');
            if (identityResult === 'superseded by decline') {
                act(() => {
                    void latest.setTrackingConsent(declined).catch(() => undefined);
                });
                await waitFor(() => expect(writes).toBe(2));
                expect(latest.createConsentGuard()()).toBe(false);
                return;
            }
            await act(async () => {
                identityGate.resolve(
                    identityResult !== 'unavailable'
                        ? Response.json({
                              siteId: 'test',
                              userType: 'guest',
                              usid: identityResult === 'different shopper' ? 'shopper-other' : 'shopper-a',
                              ...(identityResult === 'customer change without session marker' && {
                                  customerId: 'other-customer',
                              }),
                              trackingConsent: accepted,
                          })
                        : new Response(null, { status: 503 })
                );
                await identityGate.promise;
            });
            if (
                identityResult === 'unavailable' ||
                identityResult === 'different shopper' ||
                identityResult === 'customer change without session marker'
            ) {
                await waitFor(() => expect(outcome).toBe('rejected'));
                expect(latest.persistenceStatus).toBe('unknown');
                expect(latest.createConsentGuard()()).toBe(false);
                expect(writes).toBe(1);
                return;
            }
            await waitFor(() => expect(outcome).toBe('saved'));
            usid = 'registered-shopper';
            session = {
                userType: 'registered',
                authMode: 'shopper',
                customerId: 'registered-customer',
                usid,
                trackingConsent: accepted,
            };
            await act(async () => {
                await router.revalidate();
            });
            await waitFor(() => expect(screen.getByText('saved:registered-shopper')).toBeInTheDocument());
            document.cookie = 'dw_dnt=; Max-Age=0; path=/';
            if (identityResult === 'decline without session marker') {
                document.cookie = '__sfdc_wishlist_session_test=; Max-Age=0; path=/';
            }
            usid = 'shopper-b';
            session = { userType: 'guest' };
            holdLogoutIdentity = true;
            await act(async () => {
                await router.revalidate();
            });
            await waitFor(() => expect(holdLogoutIdentity).toBe(false));
            let afterLogout = 'pending';
            act(() => {
                void latest
                    .setTrackingConsent(
                        identityResult === 'decline during identity resolution' ||
                            identityResult === 'decline without session marker'
                            ? declined
                            : accepted
                    )
                    .then(
                        () => {
                            afterLogout = 'saved';
                        },
                        () => {
                            afterLogout = 'rejected';
                        }
                    );
            });
            if (identityResult === 'decline during identity resolution') {
                await waitFor(() => expect(writes).toBe(2));
            } else {
                expect(writes).toBe(1);
            }
            await act(async () => {
                logoutIdentityGate.resolve(Response.json({ siteId: 'test', userType: 'guest', usid: 'shopper-b' }));
                await logoutIdentityGate.promise;
            });
            await waitFor(() => expect(writes).toBe(2));
            await waitFor(() => expect(afterLogout).toBe('saved'));
            expect(writes).toBe(2);
        } finally {
            document.cookie = '__sfdc_wishlist_session_test=; Max-Age=0; path=/';
            fetchMock.mockRestore();
            identityGate.resolve(
                Response.json({ siteId: 'test', userType: 'guest', usid: 'shopper-a', trackingConsent: accepted })
            );
        }
    });
    it.each([false, true])('publishes denial synchronously during a delayed save with CCT=%s', async (cctEnabled) => {
        config.auth.clientContextTokenEnabled = cctEnabled;
        const h = await mount();
        expect(h.latest.createConsentGuard()()).toBe(true);
        const oldObserver = h.latest.publishConsent;
        expect(notify).toHaveBeenLastCalledWith(['analytics', 'marketing']);
        const operation = h.choose(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
        oldObserver();
        expect(notify).toHaveBeenLastCalledWith([]);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        expect(h.latest.trackingConsent).toBe(declined);
        expect(h.latest.createConsentGuard()()).toBe(false);
        expect(h.second.trackingConsent).toBe(declined);
        expect(h.latest.persistenceStatus).toBe('pending');
        await h.analytics.trackViewPage({ url: '/suppressed' });
        expect(send).not.toHaveBeenCalled();
        expect(ensureAdaptersInitialized).not.toHaveBeenCalled();
        expect(new URL(h.requests[0].request.url).searchParams.get('__authContext')).toBe('v1');
        await h.finish(0);
        await waitFor(() => expect(operation.result.status).toBe('resolved'));
        expect(h.latest.persistenceStatus).toBe('saved');
        expect(h.latest.trackingConsent).toBe(declined);
    });

    it('preserves the landing campaign during initial Accept and suppresses tracking until session confirmation', async () => {
        const campaign = 'dw_attribution=utm_campaign%3Dlanding-sale';
        document.cookie = `${campaign}; path=/`;
        try {
            const h = await mount({ unknown: true, attribution: true });
            await act(async () => {
                await h.router.navigate('/next');
            });
            const gate = h.holdLoader();
            expect(document.cookie).toContain(campaign);
            const grant = h.choose(accepted);
            await waitFor(() => expect(h.requests).toHaveLength(1));
            expect(h.latest.trackingConsent).toBeUndefined();
            expect(h.second.trackingConsent).toBeUndefined();
            expect(h.latest.shouldShowBanner).toBe(false);
            expect(document.cookie).toContain(campaign);
            expect(notify).toHaveBeenLastCalledWith([]);
            await h.analytics.trackViewPage({ url: '/pending-accept' });
            expect(send).not.toHaveBeenCalled();
            expect(ensureAdaptersInitialized).not.toHaveBeenCalled();

            await h.finish(0);
            expect(grant.result.status).toBe('pending');
            expect(h.latest.trackingConsent).toBeUndefined();
            expect(document.cookie).toContain(campaign);
            await h.analytics.trackViewPage({ url: '/awaiting-session' });
            expect(send).not.toHaveBeenCalled();
            expect(ensureAdaptersInitialized).not.toHaveBeenCalled();
            await act(async () => {
                h.releaseLoader();
                gate.resolve(h.session);
                await gate.promise;
            });
            await grant.completion;
            expect(grant.result.status).toBe('resolved');
            expect(h.latest.trackingConsent).toBe(accepted);
            expect(document.cookie).toContain(campaign);
            await h.analytics.trackViewPage({ url: '/confirmed-accept' });
            expect(send).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ path: '/confirmed-accept' }),
                expect.anything(),
                ['analytics', 'marketing']
            );
        } finally {
            document.cookie = 'dw_attribution=; Max-Age=0; path=/';
        }
    });

    it.each([
        'refused',
        'unknown',
    ] as const)('preserves campaign attribution after an initial Accept is %s', async (outcome) => {
        const campaign = 'dw_attribution=utm_campaign%3Dlanding-sale';
        document.cookie = `${campaign}; path=/`;
        try {
            const h = await mount({ unknown: true, attribution: true });
            const grant = h.choose(accepted);
            await waitFor(() => expect(h.requests).toHaveLength(1));
            if (outcome === 'refused') await h.finish(0, false);
            else await h.respond(0, null);
            await grant.completion;
            expect(grant.result.status).toBe('rejected');
            expect(h.latest.persistenceStatus).toBe(outcome === 'refused' ? 'error' : 'unknown');
            await h.revalidate({ trackingConsent: accepted });
            expect(h.latest.trackingConsent).toBeUndefined();
            expect(document.cookie).toContain(campaign);
            await h.analytics.trackViewPage({ url: '/unconfirmed-accept' });
            expect(send).not.toHaveBeenCalled();
            expect(ensureAdaptersInitialized).not.toHaveBeenCalled();
            expect(notify).toHaveBeenLastCalledWith([]);
        } finally {
            document.cookie = 'dw_attribution=; Max-Age=0; path=/';
        }
    });

    it.each([true, false])('clears attribution before a delayed Decline save with success=%s', async (success) => {
        document.cookie = `dw_dnt=${accepted}; path=/`;
        document.cookie = 'dw_attribution=utm_source%3Dcampaign; path=/';
        try {
            const h = await mount({ attribution: true });
            expect(document.cookie).toContain('dw_attribution=');
            const denial = h.choose(declined);
            expect(document.cookie).not.toContain('dw_attribution=');
            expect(document.cookie).toContain(`dw_dnt=${accepted}`);
            await waitFor(() => expect(h.requests).toHaveLength(1));
            await h.finish(0, success);
            await denial.completion;
            await h.revalidate({ trackingConsent: accepted });
            expect(document.cookie).not.toContain('dw_attribution=');
            expect(h.latest.trackingConsent).toBe(declined);
        } finally {
            document.cookie = 'dw_attribution=; Max-Age=0; path=/';
        }
    });

    it.each([
        false,
        true,
    ])('retains denial after a failed save and confirms re-grant with CCT=%s', async (cctEnabled) => {
        config.auth.clientContextTokenEnabled = cctEnabled;
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0, false);
        await waitFor(() => expect(denial.result.status).toBe('rejected'));
        expect(h.latest.persistenceStatus).toBe('error');
        expect(h.latest.createConsentGuard()()).toBe(false);
        await h.revalidate({ trackingConsent: accepted });
        expect(h.latest.trackingConsent).toBe(declined);
        const gate = h.holdLoader();
        const grant = h.choose(accepted, true);
        await waitFor(() => expect(h.requests).toHaveLength(2));
        await h.finish(1);
        expect(grant.result.status).toBe('pending');
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
        await act(async () => {
            gate.resolve({ ...h.session, trackingConsent: accepted });
            await gate.promise;
        });
        await waitFor(() => expect(grant.result.status).toBe('resolved'));
        expect(h.latest.trackingConsent).toBe(accepted);
        expect(h.latest.createConsentGuard()()).toBe(true);
        expect(notify).toHaveBeenLastCalledWith(['analytics', 'marketing']);
        expect(send).not.toHaveBeenCalled();
    });

    it.each([
        null,
        { success: true },
        { success: true, consentIntent: 'stale', trackingConsent: accepted },
    ])('latches an unknown outcome and refuses later re-grant for uncorrelated action data %j', async (response) => {
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.respond(0, response);
        await waitFor(() => expect(denial.result.status).toBe('rejected'));
        expect(h.latest.persistenceStatus).toBe('unknown');
        await h.revalidate({ trackingConsent: accepted });
        const grant = h.choose(accepted);
        await grant.completion;
        expect(grant.result.status).toBe('rejected');
        expect(h.requests).toHaveLength(1);
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
    });

    it('does not re-grant when the action succeeds but current session confirmation contradicts it', async () => {
        const h = await mount({ consent: declined });
        const gate = h.holdLoader();
        const grant = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await act(async () => {
            gate.resolve({ ...h.session, trackingConsent: declined });
            await gate.promise;
        });
        await waitFor(() => expect(grant.result.status).toBe('rejected'));
        expect(h.latest.persistenceStatus).toBe('unknown');
        expect(h.latest.trackingConsent).toBe(declined);
    });

    it.each([
        [accepted, declined],
        [declined, accepted],
    ])('serializes competing choices %s then %s across consumers and ignores superseded success', async (first, last) => {
        const h = await mount();
        const older = h.choose(first);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        const newer = h.choose(last, true);
        expect(h.requests).toHaveLength(1);
        expect(h.requests[0].request.signal.aborted).toBe(false);
        expect(h.latest.trackingConsent).toBe(declined);
        await h.finish(0);
        await waitFor(() => expect(h.requests).toHaveLength(2));
        expect(older.result.status).toBe('rejected');
        expect(h.latest.trackingConsent).toBe(declined);
        await h.finish(1);
        await waitFor(() => expect(newer.result.status).toBe('resolved'));
        expect(h.latest.trackingConsent).toBe(last);
        expect(h.session.trackingConsent).toBe(last);
        expect(h.requests.map(({ choice }) => choice)).toEqual([first, last]);
    });

    it.each([
        [accepted, declined],
        [declined, accepted],
    ])('preserves intent order when an adapter submits %s then %s synchronously', async (first, last) => {
        const h = await mount();
        let reenter = true;
        let newer!: ReturnType<typeof h.choose>;
        addAdapter('recording', {
            name: 'recording',
            sendEvent: send,
            onConsentChange: (preferences) => {
                notify(preferences);
                if (reenter && preferences?.length === 0) {
                    reenter = false;
                    newer = h.choose(last, true);
                }
            },
        });
        const older = h.choose(first);
        expect(notify).toHaveBeenLastCalledWith([]);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        expect(h.requests[0].choice).toBe(first);
        await h.finish(0);
        await waitFor(() => expect(h.requests).toHaveLength(2));
        expect(h.requests[1].choice).toBe(last);
        expect(h.requests[0].id).not.toBe(h.requests[1].id);
        expect(older.result.status).toBe('rejected');
        expect(h.latest.trackingConsent).toBe(declined);
        expect(h.latest.requestedConsent).toBe(last);
        await h.finish(1);
        await newer.completion;
        expect(newer.result.status).toBe('resolved');
        expect(h.session.trackingConsent).toBe(last);
        expect(h.latest.trackingConsent).toBe(last);
    });

    it('does not allow a queued Accept past an earlier unknown outcome', async () => {
        const h = await mount();
        const older = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        const newer = h.choose(accepted, true);
        await h.respond(0, null);
        await waitFor(() => expect(newer.result.status).toBe('rejected'));
        expect(older.result.status).toBe('rejected');
        expect(h.requests).toHaveLength(1);
        expect(h.latest.persistenceStatus).toBe('unknown');
        expect(h.latest.trackingConsent).toBe(declined);
    });

    it('preserves denial through SPA navigation and identity changes', async () => {
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0, false);
        await waitFor(() => expect(denial.result.status).toBe('rejected'));
        await act(async () => {
            await h.router.navigate('/next');
        });
        await h.revalidate({ authContextVersion: 'v2', usid: 'other', trackingConsent: accepted });
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
    });

    it('keeps denial after a thrown action replaces route content', async () => {
        const h = await mount();
        const retiredSetter = h.latest.setTrackingConsent;
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.respond(0, new Error('connection lost'));
        await waitFor(() => expect(denial.result.status).toBe('rejected'));
        await expect(retiredSetter(accepted)).rejects.toThrow('disconnected');
        expect(h.latest.persistenceStatus).toBe('unknown');
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
        await act(async () => {
            await h.router.navigate('/next');
        });
        expect(h.latest.trackingConsent).toBe(declined);
        expect(h.latest.persistenceStatus).toBe('unknown');
    });

    it('prevents an event awaiting adapter initialization from using its captured grant', async () => {
        const h = await mount();
        const gate = deferred<void>();
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(gate.promise);
        const event = h.analytics.trackViewPage({ url: '/captured' });
        await waitFor(() => expect(ensureAdaptersInitialized).toHaveBeenCalled());
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await act(async () => {
            gate.resolve();
            await event;
        });
        expect(send).not.toHaveBeenCalled();
        expect(getConsentAwareEventMediator(getAllAdapters)).toBeDefined();
        await h.finish(0);
        await denial.completion;
    });

    it.each([
        'before withdrawal',
        'while denied',
    ] as const)('never replays events captured %s after a confirmed re-grant', async (when) => {
        const h = await mount();
        const stalePageTracker = h.analytics.trackViewPage;
        const staleCartTracker = h.analytics.trackCartItemAdd;
        const gate = deferred<void>();
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(gate.promise);
        const track = () => [
            Promise.resolve(stalePageTracker({ url: '/suppressed' })),
            Promise.resolve(staleCartTracker({ cartItems: [] })),
        ];
        let events: ReturnType<typeof track> = [];
        if (when === 'before withdrawal') {
            events = track();
            await waitFor(() => expect(ensureAdaptersInitialized).toHaveBeenCalledTimes(2));
        }
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await denial.completion;
        if (when === 'while denied') {
            events = track();
            expect(ensureAdaptersInitialized).not.toHaveBeenCalled();
        }
        const grant = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(2));
        await h.finish(1);
        await grant.completion;
        expect(h.latest.trackingConsent).toBe(accepted);
        await act(async () => {
            gate.resolve();
            await Promise.all(events);
        });
        expect(send).not.toHaveBeenCalled();
        await h.analytics.trackViewPage({ url: '/new-after-grant' });
        expect(send).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ path: '/new-after-grant' }),
            expect.anything(),
            ['analytics', 'marketing']
        );
    });

    it('discards an automatic page view held across withdrawal and confirmed re-grant', async () => {
        config.engagement.analytics.pageViewsBlocklist = [];
        const gate = deferred<void>();
        vi.mocked(ensureAdaptersInitialized).mockReturnValue(gate.promise);
        const h = await mount();
        await waitFor(() => expect(ensureAdaptersInitialized).toHaveBeenCalled());
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await denial.completion;
        const grant = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(2));
        await h.finish(1);
        await grant.completion;
        await act(async () => {
            gate.resolve();
            await gate.promise;
        });
        expect(send).not.toHaveBeenCalled();
        await act(async () => {
            await h.router.navigate('/next');
        });
        await waitFor(() =>
            expect(send).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ path: '/next' }),
                expect.anything(),
                ['analytics', 'marketing']
            )
        );
    });

    it('drains the latest Accept after a superseded successful Decline gets stale Accepted revalidation', async () => {
        const h = await mount();
        const gate = h.holdLoader();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        const grant = h.choose(accepted, true);
        await h.finish(0);
        await act(async () => {
            h.releaseLoader();
            gate.resolve({ ...h.session, trackingConsent: accepted });
            await gate.promise;
        });
        await waitFor(() => expect(denial.result.status).toBe('rejected'));
        await waitFor(() => expect(h.requests).toHaveLength(2));
        expect(h.latest.trackingConsent).toBe(declined);
        expect(h.latest.persistenceStatus).toBe('pending');
        expect(notify).toHaveBeenLastCalledWith([]);
        await h.finish(1);
        await grant.completion;
        expect(grant.result.status).toBe('resolved');
        expect(h.session.trackingConsent).toBe(accepted);
        expect(h.latest.trackingConsent).toBe(accepted);
        expect(h.latest.persistenceStatus).toBe('saved');
    });

    it('retries the latest declined choice after an explicit failure', async () => {
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0, false);
        await denial.completion;
        let retry!: Promise<void>;
        act(() => {
            retry = h.second.retryTrackingConsent();
        });
        await waitFor(() => expect(h.requests).toHaveLength(2));
        expect(h.requests[1].choice).toBe(declined);
        await h.finish(1);
        await retry;
        expect(h.latest.persistenceStatus).toBe('saved');
        expect(h.latest.trackingConsent).toBe(declined);
    });

    it('preserves a local denial across assisted entry/exit and live disabling of the consent controls', async () => {
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await denial.completion;
        await h.revalidate({ authMode: 'trusted-agent' });
        await h.revalidate({ authMode: undefined, trackingConsent: accepted });
        config.engagement.analytics.trackingConsent.enabled = false;
        await h.revalidate();
        expect(h.latest.trackingConsent).toBe(declined);
        expect(h.latest.isTrackingConsentEnabled).toBe(true);
        await h.analytics.trackViewPage({ url: '/still-denied' });
        expect(send).not.toHaveBeenCalled();
        expect(notify).toHaveBeenLastCalledWith([]);
    });

    it('does not submit a competing choice until the previous revalidation completes', async () => {
        const h = await mount();
        const gate = h.holdLoader();
        const older = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        const newer = h.choose(declined, true);
        await h.finish(0);
        expect(h.requests).toHaveLength(1);
        expect(older.result.status).toBe('pending');
        await act(async () => {
            h.releaseLoader();
            gate.resolve(h.session);
            await gate.promise;
        });
        await waitFor(() => expect(h.requests).toHaveLength(2));
        expect(older.result.status).toBe('rejected');
        await h.finish(1);
        await newer.completion;
        expect(h.latest.persistenceStatus).toBe('saved');
        expect(h.latest.trackingConsent).toBe(declined);
    });

    it('retains denial when persistence succeeds but revalidation fails', async () => {
        const h = await mount({ consent: declined });
        const gate = h.holdLoader();
        const grant = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await act(async () => {
            gate.resolve(Promise.reject(new Error('session refresh failed')));
            await Promise.resolve();
        });
        await waitFor(() => expect(h.latest.persistenceStatus).toBe('unknown'));
        expect(grant.result.status).toBe('rejected');
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
    });

    it('rejects a receipt for the wrong choice even if the session already says Accepted', async () => {
        const h = await mount();
        const grant = h.choose(accepted);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.respond(0, { success: true, consentIntent: h.requests[0].id, trackingConsent: declined });
        await grant.completion;
        expect(grant.result.status).toBe('rejected');
        expect(h.latest.persistenceStatus).toBe('unknown');
        expect(h.latest.trackingConsent).toBeUndefined();
        await h.analytics.trackViewPage({ url: '/wrong-receipt' });
        expect(send).not.toHaveBeenCalled();
        expect(ensureAdaptersInitialized).not.toHaveBeenCalled();
        const retry = h.choose(accepted);
        await retry.completion;
        expect(retry.result.status).toBe('rejected');
        expect(h.requests).toHaveLength(1);
    });

    it('isolates SSR state and hydrates the server consent snapshot without publishing or mismatching', async () => {
        const h = await mount();
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        await h.finish(0);
        await denial.completion;
        const before = notify.mock.calls.length;
        function ServerProbe() {
            return <output>{useTrackingConsent().trackingConsent}</output>;
        }
        const routes = [
            {
                id: 'root',
                path: '/',
                element: (
                    <AuthContext value={{ trackingConsent: accepted }}>
                        <TrackingConsentProvider config={consentConfig}>
                            <ServerProbe />
                        </TrackingConsentProvider>
                    </AuthContext>
                ),
            },
        ];
        const handler = createStaticHandler(routes);
        const context = await handler.query(new Request('http://localhost/'));
        if (context instanceof Response) throw new Error('Expected static router context');
        const serverRouter = createStaticRouter(routes, context);
        const html = renderToString(
            <TrackingConsentLifetime>
                <StaticRouterProvider router={serverRouter} context={context} hydrate={false} />
            </TrackingConsentLifetime>
        );
        expect(html).toContain('>0</output>');
        expect(notify).toHaveBeenCalledTimes(before);
        const container = document.createElement('div');
        container.innerHTML = html;
        document.body.append(container);
        const clientRouter = createMemoryRouter(routes);
        routers.push(clientRouter);
        const recoverable = vi.fn();
        let root!: ReturnType<typeof hydrateRoot>;
        await act(async () => {
            root = hydrateRoot(
                container,
                <TrackingConsentLifetime>
                    <RouterProvider router={clientRouter} />
                </TrackingConsentLifetime>,
                { onRecoverableError: recoverable }
            );
            await Promise.resolve();
        });
        expect(container.textContent).toBe(accepted);
        expect(recoverable).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledTimes(before);
        await act(async () => {
            root.unmount();
            await Promise.resolve();
        });
        container.remove();
    });

    it('rejects a setter retained from an older auth context instead of rebinding it to the new shopper', async () => {
        const h = await mount();
        const staleSetter = h.latest.setTrackingConsent;
        await h.revalidate({ authContextVersion: 'v2', usid: 'different-shopper' });
        await expect(staleSetter(accepted)).rejects.toThrow('older session');
        expect(h.requests).toHaveLength(0);
        const denial = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        expect(new URL(h.requests[0].request.url).searchParams.get('__authContext')).toBe('v2');
        await h.finish(0);
        await denial.completion;
    });

    it('preserves the Storybook owner, focus, and saved consent when navigating to a prefixed URL', async () => {
        function Wrapper({ children }: PropsWithChildren) {
            const session = useRouteLoaderData<PublicSessionData>('__storybook_consent__');
            return (
                <AuthContext value={session}>
                    <TrackingConsentProvider config={consentConfig}>{children}</TrackingConsentProvider>
                </AuthContext>
            );
        }
        function Story() {
            const consent = useTrackingConsent();
            const navigate = useNavigate();
            const location = useLocation();
            return (
                <>
                    <input aria-label="Story input" defaultValue="draft" />
                    <output aria-label="Story state">
                        {location.pathname}:{consent.trackingConsent}:{consent.persistenceStatus}
                    </output>
                    <button onClick={() => void consent.setTrackingConsent(accepted).catch(() => undefined)}>
                        Save consent
                    </button>
                    <button onClick={() => void navigate('/site/en-GB/next')}>Navigate story</button>
                </>
            );
        }
        render(withRouter(Wrapper)(Story as never, { id: 'consent-navigation', parameters: {} } as never));
        fireEvent.click(screen.getByRole('button', { name: 'Save consent' }));
        await waitFor(() => expect(screen.getByLabelText('Story state')).toHaveTextContent('/:0:saved'));
        const input = screen.getByRole('textbox', { name: 'Story input' });
        input.focus();
        fireEvent.click(screen.getByRole('button', { name: 'Navigate story' }));
        await waitFor(() => expect(screen.getByLabelText('Story state')).toHaveTextContent('/site/en-GB/next'));
        expect(screen.getByRole('textbox', { name: 'Story input' })).toBe(input);
        expect(input).toHaveFocus();
        expect(screen.getByLabelText('Story state')).toHaveTextContent('/site/en-GB/next:0:saved');
    });

    it('keeps the Storybook router synchronous and confirms its per-story session fixture', async () => {
        function Wrapper({ children }: PropsWithChildren) {
            const session = useRouteLoaderData<PublicSessionData>('__storybook_consent__');
            return (
                <AuthContext value={session}>
                    <TrackingConsentProvider config={consentConfig}>
                        <EngagementConsentObserver />
                        {children}
                    </TrackingConsentProvider>
                </AuthContext>
            );
        }
        function Story() {
            const consent = useTrackingConsent();
            return (
                <>
                    <output aria-label="storybook-consent">
                        {consent.trackingConsent}:{consent.persistenceStatus}
                    </output>
                    <button
                        onClick={() => {
                            void consent.setTrackingConsent(accepted).catch(() => undefined);
                        }}>
                        Save story consent
                    </button>
                </>
            );
        }
        const decorate = withRouter(Wrapper);
        render(decorate(Story as never, { id: 'consent-fixture', parameters: {} } as never));
        // Snapshot callers can read the first paint without awaiting an added session loader.
        expect(screen.getByLabelText('storybook-consent')).toHaveTextContent(':idle');
        fireEvent.click(screen.getByRole('button', { name: 'Save story consent' }));
        await waitFor(() => expect(screen.getByLabelText('storybook-consent')).toHaveTextContent('0:saved'));
    });

    it.each([
        'failure',
        'unknown',
    ] as const)('keeps the existing cookie-hidden banner behavior after a consent save %s', async (outcome) => {
        document.cookie = `dw_dnt=${accepted}; path=/`;
        const h = await mount({ banner: true });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        const decline = h.choose(declined);
        await waitFor(() => expect(h.requests).toHaveLength(1));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        if (outcome === 'failure') await h.finish(0, false);
        else await h.respond(0, null);
        await decline.completion;
        expect(h.latest.persistenceStatus).toBe(outcome === 'failure' ? 'error' : 'unknown');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('status', { name: 'Tracking Consent' })).not.toBeInTheDocument();
        expect(h.latest.trackingConsent).toBe(declined);
        expect(notify).toHaveBeenLastCalledWith([]);
    });

    it('preserves disabled-consent behavior and blocks assisted sessions', async () => {
        const h = await mount({ enabled: false });
        expect(h.latest.isTrackingConsentEnabled).toBe(false);
        expect(notify).toHaveBeenLastCalledWith(['analytics', 'marketing']);
        const noOp = h.choose(declined);
        await noOp.completion;
        expect(h.requests).toHaveLength(0);
        await h.revalidate({ authMode: 'trusted-agent' });
        expect(notify).toHaveBeenLastCalledWith([]);
        const grant = h.choose(accepted);
        await grant.completion;
        expect(grant.result.status).toBe('rejected');
        expect(h.latest.trackingConsent).toBe(declined);
    });
});
