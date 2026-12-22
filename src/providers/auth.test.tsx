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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { memo, useLayoutEffect, type ReactNode } from 'react';
import AuthProvider, { useAuth, useAnalyticsIdentity } from './auth';
import { getUserTypeCookieName } from '@/lib/auth/user-type-hint';
import type { PublicSessionData } from '@/lib/api/types';

const SITE_ID = 'RefArchGlobal';
const cookieName = getUserTypeCookieName(SITE_ID);

// The hint is written as base64(JSON) and read via the shared `parseCookie`, so seeded cookies must
// use the same on-the-wire encoding as a real request (matching the currency/basket companion cookies).
const encode = (value: unknown) => btoa(JSON.stringify(value));

// AuthProvider takes siteId as an explicit prop (not from SiteProvider) to resolve the namespaced
// `__sfdc_usertype` hint cookie, so it stays free of a provider-order coupling. Omitting siteId makes
// the hint fallback inert.
const withProviders = (value?: PublicSessionData, siteId: string | undefined = SITE_ID) => {
    const Wrapper = ({ children }: { children: ReactNode }) => (
        <AuthProvider value={value} siteId={siteId}>
            {children}
        </AuthProvider>
    );
    return Wrapper;
};

const clearCookies = () => {
    for (const cookie of document.cookie.split(';')) {
        const name = cookie.split('=')[0]?.trim();
        if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
};

describe('providers/auth.tsx', () => {
    afterEach(() => {
        clearCookies();
        vi.restoreAllMocks();
    });

    describe('AuthProvider', () => {
        it('refreshes public identity when another tab changes the session and this tab regains focus', async () => {
            const fetchSpy = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'first', customerId: 'first-id' })
                )
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'second', customerId: 'second-id' })
                );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => useAuth(), { wrapper });
            await waitFor(() => expect(result.current?.usid).toBe('first'));
            document.cookie = `__sfdc_wishlist_session_${SITE_ID}=new-shopper; path=/`;
            act(() => {
                window.dispatchEvent(new Event('focus'));
            });
            await waitFor(() => expect(result.current?.usid).toBe('second'));
            expect(fetchSpy).toHaveBeenCalledTimes(2);
        });

        it('refreshes consent in context when DNT changes in another tab', async () => {
            document.cookie = 'dw_dnt=0; path=/';
            vi.spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified', trackingConsent: '0' })
                )
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified', trackingConsent: '1' })
                );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => useAuth(), { wrapper });
            await waitFor(() => expect(result.current?.trackingConsent).toBe('0'));
            document.cookie = 'dw_dnt=1; path=/';
            act(() => {
                window.dispatchEvent(new Event('focus'));
            });
            await waitFor(() => expect(result.current?.trackingConsent).toBe('1'));
        });
        it('resolves the cookie-restored user type when the cached loader value is absent and CCT is disabled', async () => {
            document.cookie = `${cookieName}=${encode('registered')}`;
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), {
                wrapper: withProviders(),
            });
            expect(result.current.auth?.userType).toBe('registered');
            expect(await result.current.resolve?.()).toEqual({ userType: 'registered' });
        });

        it('revalidates consent when the DNT cookie changes independently of shopper identity', async () => {
            document.cookie = 'dw_dnt=0; path=/';
            const fetchSpy = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified', trackingConsent: '0' })
                )
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified', trackingConsent: '1' })
                );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => useAnalyticsIdentity(), { wrapper });
            await act(async () => {
                expect((await result.current?.())?.trackingConsent).toBe('0');
            });
            document.cookie = 'dw_dnt=1; path=/';
            await act(async () => {
                expect((await result.current?.())?.trackingConsent).toBe('1');
            });
            expect(fetchSpy).toHaveBeenCalledTimes(2);
        });

        it('uses the site-prefixed resource URL for path-based site detection', async () => {
            const fetchSpy = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValue(Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified' }));
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider
                    value={{ userType: 'guest' }}
                    siteId={SITE_ID}
                    clientContextTokenEnabled
                    analyticsIdentityUrl="/global/en-US/analytics-identity">
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => useAnalyticsIdentity(), { wrapper });
            await act(async () => {
                await result.current?.();
            });
            expect(fetchSpy).toHaveBeenCalledWith(
                expect.stringContaining('/global/en-US/analytics-identity'),
                expect.objectContaining({ headers: { 'X-Site-Id': SITE_ID } })
            );
        });

        it('discards a response when DNT changes while it is in flight', async () => {
            document.cookie = 'dw_dnt=0; path=/';
            let finish!: (response: Response) => void;
            vi.spyOn(globalThis, 'fetch').mockReturnValue(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => useAnalyticsIdentity(), { wrapper });
            const pending = result.current?.();
            document.cookie = 'dw_dnt=1; path=/';
            await act(async () => {
                finish(Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'verified', trackingConsent: '0' }));
                expect(await pending).toBeUndefined();
            });
        });
        it('keeps the existing identity without an analytics request when CCT is disabled', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch');
            const existing = { userType: 'guest' as const, usid: 'slas-usid', customerId: 'slas-customer' };
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), {
                wrapper: withProviders(existing),
            });
            expect(await result.current.resolve?.()).toEqual(existing);
            expect(fetchSpy).not.toHaveBeenCalled();
        });
        it('loads verified CCT identity once and makes both IDs available in auth context', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
                Response.json({
                    siteId: SITE_ID,
                    userType: 'guest',
                    usid: 'verified-usid',
                    customerId: 'derived-id',
                    expiresAt: Date.now() + 60000,
                })
            );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), { wrapper });
            let identity: unknown;
            await act(async () => {
                identity = await result.current.resolve?.();
            });
            expect(identity).toMatchObject({ usid: 'verified-usid', customerId: 'derived-id' });
            await waitFor(() =>
                expect(result.current.auth).toMatchObject({ usid: 'verified-usid', customerId: 'derived-id' })
            );
            await act(async () => {
                await result.current.resolve?.();
            });
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            fetchSpy.mockRestore();
        });

        it('discards an identity response when the shopper changes while it is in flight', async () => {
            let finish!: (response: Response) => void;
            vi.spyOn(globalThis, 'fetch').mockReturnValue(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), { wrapper });
            let pending!: Promise<unknown>;
            act(() => {
                pending = Promise.resolve(result.current.resolve?.());
            });
            document.cookie = `__sfdc_wishlist_session_${SITE_ID}=new-shopper`;
            await act(async () => {
                finish(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'old-usid', customerId: 'old-customer' })
                );
                expect(await pending).toBeUndefined();
            });
            expect(result.current.auth?.usid).toBeUndefined();
        });

        it('fetches a new identity after the current USID expires', async () => {
            const fetchSpy = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(
                    Response.json({
                        siteId: SITE_ID,
                        userType: 'guest',
                        usid: 'first',
                        customerId: 'first-id',
                        expiresAt: Date.now() + 100,
                    })
                )
                .mockResolvedValueOnce(
                    Response.json({
                        siteId: SITE_ID,
                        userType: 'guest',
                        usid: 'second',
                        customerId: 'second-id',
                        expiresAt: Date.now() + 60000,
                    })
                );
            const now = vi.spyOn(Date, 'now');
            const start = Date.now();
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), { wrapper });
            await act(async () => {
                await result.current.resolve?.();
            });
            now.mockReturnValue(start + 200);
            await act(async () => {
                await result.current.resolve?.();
            });
            expect(fetchSpy).toHaveBeenCalledTimes(2);
            expect(result.current.auth?.usid).toBe('second');
        });

        it('resolves a new shopper after login and logout markers change', async () => {
            const fetchSpy = vi
                .spyOn(globalThis, 'fetch')
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'guest', customerId: 'guest-id' })
                )
                .mockResolvedValueOnce(
                    Response.json({
                        siteId: SITE_ID,
                        userType: 'registered',
                        usid: 'registered',
                        customerId: 'registered-id',
                    })
                )
                .mockResolvedValueOnce(
                    Response.json({ siteId: SITE_ID, userType: 'guest', usid: 'new-guest', customerId: 'new-guest-id' })
                );
            const wrapper = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID} clientContextTokenEnabled>
                    {children}
                </AuthProvider>
            );
            const { result } = renderHook(() => ({ auth: useAuth(), resolve: useAnalyticsIdentity() }), { wrapper });
            await act(async () => {
                await result.current.resolve?.();
            });
            expect(result.current.auth?.customerId).toBe('guest-id');
            document.cookie = `__sfdc_wishlist_session_${SITE_ID}=login`;
            await act(async () => {
                await result.current.resolve?.();
            });
            expect(result.current.auth).toMatchObject({
                userType: 'registered',
                usid: 'registered',
                customerId: 'registered-id',
            });
            document.cookie = `__sfdc_wishlist_session_${SITE_ID}=logout`;
            await act(async () => {
                await result.current.resolve?.();
            });
            expect(result.current.auth).toMatchObject({
                userType: 'guest',
                usid: 'new-guest',
                customerId: 'new-guest-id',
            });
            expect(fetchSpy).toHaveBeenCalledTimes(3);
        });
        it('should provide session data to children via useAuth hook', () => {
            const mockSessionData: PublicSessionData = {
                customerId: 'test-customer',
                userType: 'registered',
                usid: 'test-usid',
            };

            const { result } = renderHook(() => useAuth(), { wrapper: withProviders(mockSessionData) });

            expect(result.current).toEqual(mockSessionData);
            // PublicSessionData doesn't include accessToken - it's server-only
            expect(result.current?.customerId).toBe('test-customer');
            expect(result.current?.userType).toBe('registered');
        });

        it('should provide undefined when no value is passed and no hint cookie is present', () => {
            const { result } = renderHook(() => useAuth(), { wrapper: withProviders() });

            expect(result.current).toBeUndefined();
        });
    });

    describe('__sfdc_usertype hint fallback', () => {
        it('overrides only userType from the hint cookie, preserving the loader value', () => {
            // Simulates a cached app shell: loader baked in a neutral guest value, but this visitor is
            // actually registered per their own cookie.
            document.cookie = `${cookieName}=${encode('registered')}`;

            const { result } = renderHook(() => useAuth(), {
                wrapper: withProviders({ userType: 'guest', usid: 'loader-usid' }),
            });

            expect(result.current?.userType).toBe('registered');
            // Non-userType fields are untouched — the hint carries userType only.
            expect(result.current?.usid).toBe('loader-usid');
            // customerId is never carried in the hint, so it stays whatever the loader provided (absent here).
            expect(result.current?.customerId).toBeUndefined();
        });

        it('keeps the loader value object when the hint confirms its userType', () => {
            document.cookie = `${cookieName}=${encode('guest')}`;
            const value: PublicSessionData = { userType: 'guest', usid: 'loader-usid' };

            const { result } = renderHook(() => useAuth(), { wrapper: withProviders(value) });

            expect(result.current).toBe(value);
        });

        it('creates a new value when the hint differs from the loader userType', () => {
            document.cookie = `${cookieName}=${encode('registered')}`;
            const value: PublicSessionData = { userType: 'guest', usid: 'loader-usid' };

            const { result } = renderHook(() => useAuth(), { wrapper: withProviders(value) });

            expect(result.current).not.toBe(value);
            expect(result.current).toEqual({ userType: 'registered', usid: 'loader-usid' });
        });

        it('restores userType even when the loader value is undefined (fully cached shell)', () => {
            document.cookie = `${cookieName}=${encode('registered')}`;

            const { result } = renderHook(() => useAuth(), { wrapper: withProviders() });

            expect(result.current).toEqual({ userType: 'registered' });
        });

        it('defers to the loader value when no hint cookie is present', () => {
            const { result } = renderHook(() => useAuth(), {
                wrapper: withProviders({ userType: 'guest' }),
            });

            expect(result.current?.userType).toBe('guest');
        });

        it('ignores a tampered hint value and keeps the loader value', () => {
            // A JS-readable cookie is user-editable; a bad value must never reach an auth branch. Use a
            // well-encoded value so this exercises the validator, not the base64/JSON decode guard.
            document.cookie = `${cookieName}=${encode('admin')}`;

            const { result } = renderHook(() => useAuth(), {
                wrapper: withProviders({ userType: 'guest' }),
            });

            expect(result.current?.userType).toBe('guest');
        });

        it('ignores a hint namespaced for a different site', () => {
            document.cookie = `${getUserTypeCookieName('OtherSite')}=${encode('registered')}`;

            const { result } = renderHook(() => useAuth(), {
                wrapper: withProviders({ userType: 'guest' }),
            });

            expect(result.current?.userType).toBe('guest');
        });

        it('is inert without a siteId, using the loader value verbatim', () => {
            // Mounted with no siteId (e.g. above/without SiteProvider), the fallback cannot resolve the
            // namespaced cookie and must stay off rather than throw.
            document.cookie = `${cookieName}=${encode('registered')}`;

            const { result } = renderHook(() => useAuth(), {
                wrapper: ({ children }: { children: ReactNode }) => (
                    <AuthProvider value={{ userType: 'guest' }}>{children}</AuthProvider>
                ),
            });

            expect(result.current?.userType).toBe('guest');
        });

        it('re-parses when only siteId changes and the cookie header is unchanged', () => {
            // Two site-namespaced hints coexist in one identical document.cookie string. The parse cache
            // must key on siteId, not just the raw header — otherwise a client navigation that flips the
            // active site (without mutating document.cookie) would keep returning the prior site's value.
            document.cookie = `${getUserTypeCookieName('SiteA')}=${encode('guest')}`;
            document.cookie = `${getUserTypeCookieName('SiteB')}=${encode('registered')}`;

            const ShowUserType = () => <span>{useAuth()?.userType ?? 'none'}</span>;
            const Tree = ({ siteId }: { siteId: string }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={siteId}>
                    <ShowUserType />
                </AuthProvider>
            );

            const { getByText, rerender } = render(<Tree siteId="SiteA" />);
            expect(getByText('guest')).toBeInTheDocument();

            rerender(<Tree siteId="SiteB" />);
            expect(getByText('registered')).toBeInTheDocument();
        });

        // The load-bearing property of the asymmetric useSyncExternalStore snapshots: SSR emits the
        // neutral loader value (matching a cached app shell), then the client corrects to the cookie
        // value after hydration WITHOUT a hydration-mismatch warning. getServerSnapshot → null is what
        // makes the first client commit match the SSR HTML; a useState/useEffect implementation would
        // render 'registered' on the first commit and mismatch. Mirrors the currency provider's test
        // (lib/currency/use-currency.test.tsx).
        it('hydrates the cached shell and restores userType from the cookie without a hydration warning', () => {
            const Harness = ({ children }: { children: ReactNode }) => (
                <AuthProvider value={{ userType: 'guest' }} siteId={SITE_ID}>
                    {children}
                </AuthProvider>
            );
            const ShowUserType = () => (
                <output data-testid="usertype" aria-label="User type">
                    {useAuth()?.userType ?? 'none'}
                </output>
            );

            // SSR renders with the cookie unreadable server-side → server snapshot → loader guest value.
            const serverHtml = renderToString(
                <Harness>
                    <ShowUserType />
                </Harness>
            );
            expect(serverHtml).toContain('guest');

            // The shopper's own registered hint is present in the browser cookie on the cached shell.
            document.cookie = `${cookieName}=${encode('registered')}`;

            const container = document.createElement('div');
            container.innerHTML = serverHtml;
            document.body.appendChild(container);

            // React 19 surfaces hydration text mismatches via console.error AND onRecoverableError.
            const recoverableErrors: string[] = [];
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                let root: ReturnType<typeof hydrateRoot>;
                act(() => {
                    root = hydrateRoot(
                        container,
                        <Harness>
                            <ShowUserType />
                        </Harness>,
                        { onRecoverableError: (error) => recoverableErrors.push(String(error)) }
                    );
                });

                // First commit matched the SSR HTML (no mismatch), then the cookie corrected the value.
                expect(container.querySelector('[data-testid="usertype"]')?.textContent).toBe('registered');
                const complaints = [...errorSpy.mock.calls.map((call) => String(call[0])), ...recoverableErrors];
                expect(complaints.filter((message) => /hydrat/i.test(message))).toEqual([]);

                act(() => root.unmount());
            } finally {
                errorSpy.mockRestore();
                document.body.removeChild(container);
            }
        });
    });

    // A new object with the same data would change the context identity right after hydration and re-render every
    // consumer, potentially interrupting hydration of pending Suspense boundaries.
    it('keeps one context value through hydration when the hint confirms the loader value', () => {
        document.cookie = `${cookieName}=${encode('guest')}`;
        const value: PublicSessionData = { userType: 'guest' };
        const seen: Array<PublicSessionData | undefined> = [];
        const committed: Array<PublicSessionData | undefined> = [];
        const Probe = () => {
            const auth = useAuth();
            seen.push(auth);
            useLayoutEffect(() => {
                committed.push(auth);
            });
            return <span>probe</span>;
        };
        const tree = (
            <AuthProvider value={value} siteId={SITE_ID}>
                <Probe />
            </AuthProvider>
        );
        const container = document.createElement('div');
        container.innerHTML = renderToString(tree);
        document.body.appendChild(container);
        let root: ReturnType<typeof hydrateRoot> | undefined;
        try {
            act(() => {
                root = hydrateRoot(container, tree);
            });

            expect(seen.length).toBeGreaterThan(0);
            expect(seen.every((seenValue) => seenValue === value)).toBe(true);
            expect(committed).toEqual([value]);
        } finally {
            act(() => root?.unmount());
            document.body.removeChild(container);
        }
    });

    it('skips consumer commits for a confirming hint but propagates hint and loader changes', () => {
        const committed: Array<PublicSessionData | undefined> = [];
        const Probe = memo(function Probe() {
            const auth = useAuth();
            useLayoutEffect(() => {
                committed.push(auth);
            });
            return null;
        });
        const child = <Probe />;
        const value: PublicSessionData = { userType: 'guest', usid: 'loader-usid' };
        const tree = (session: PublicSessionData) => (
            <AuthProvider value={session} siteId={SITE_ID}>
                {child}
            </AuthProvider>
        );
        const { rerender } = render(tree(value));
        expect(committed).toEqual([value]);

        document.cookie = `${cookieName}=${encode('guest')}`;
        rerender(tree(value));
        expect(committed).toEqual([value]);

        document.cookie = `${cookieName}=${encode('registered')}`;
        rerender(tree(value));
        expect(committed.at(-1)).toEqual({ ...value, userType: 'registered' });
        const hintCommits = committed.length;
        expect(hintCommits).toBeGreaterThan(1);

        const registered: PublicSessionData = { ...value, userType: 'registered', customerId: 'new-customer' };
        rerender(tree(registered));
        expect(committed.length).toBeGreaterThan(hintCommits);
        expect(committed.at(-1)).toBe(registered);

        const loaderCommits = committed.length;
        clearCookies();
        rerender(tree(value));
        expect(committed.length).toBeGreaterThan(loaderCommits);
        expect(committed.at(-1)).toBe(value);
    });

    describe('useAuth', () => {
        it('should return undefined when used outside AuthProvider', () => {
            const { result } = renderHook(() => useAuth());
            expect(result.current).toBeUndefined();
        });
    });
});
