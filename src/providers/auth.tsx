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
    createContext,
    type PropsWithChildren,
    useCallback,
    useContext,
    useMemo,
    useRef,
    useState,
    useEffect,
    useSyncExternalStore,
} from 'react';
import type { PublicSessionData } from '@/lib/api/types';
import { parseUserTypeCookie, type UserType } from '@/lib/auth/user-type-hint';
import { readWishlistSessionHint } from '@/lib/wishlist/session-hint';
import { getBasePath } from '@/lib/utils';
import { resourceRoutes } from '@/route-paths';
import Cookies from 'js-cookie';

/* oxlint-disable react-refresh/only-export-components */

export const AuthContext = createContext<PublicSessionData | undefined>(undefined);
type AnalyticsIdentity = Pick<
    PublicSessionData,
    'usid' | 'customerId' | 'userType' | 'trackingConsent' | 'encUserId'
> & { expiresAt?: number; siteId?: string };
const AnalyticsIdentityContext = createContext<(() => Promise<AnalyticsIdentity | undefined>) | undefined>(undefined);

// Cookie changes are not observable via an event; the store returns a noop unsubscribe and relies on
// existing re-render triggers to refresh. useSyncExternalStore guarantees the SSR/first-hydration
// snapshot (null) and the post-hydration client snapshot (cookie) can diverge without a
// hydration-mismatch warning — the same mechanism the basket provider uses (`providers/basket.tsx`).
// oxlint-disable-next-line @typescript-eslint/no-empty-function
const subscribeUserTypeCookie = () => () => {};
const getServerUserTypeSnapshot = (): UserType | null => null;
const getServerSessionSnapshot = () => '';
const subscribeSessionCookies = (notify: () => void) => {
    window.addEventListener('focus', notify);
    window.addEventListener('pageshow', notify);
    document.addEventListener('visibilitychange', notify);
    return () => {
        window.removeEventListener('focus', notify);
        window.removeEventListener('pageshow', notify);
        document.removeEventListener('visibilitychange', notify);
    };
};

/**
 * Provider for public (non-sensitive) auth/session data.
 *
 * In a server-only auth architecture:
 * - Server middleware reads cookies and populates full session data
 * - Root loader extracts only non-sensitive fields (userType, customerId, usid, etc.)
 * - These non-sensitive fields are serialized and sent to the client
 * - AuthProvider makes this data available to components via useAuth()
 *
 * This provider does NOT have access to sensitive data like accessToken or refreshToken.
 * Server actions should use getAuth(context) from auth.server.ts for authenticated operations.
 *
 * ## App-shell caching: client-side userType fallback
 *
 * When a shared, non-personalized app-shell HTML document is served from cache, the loader-baked
 * `userType` in `value` is frozen for the whole cache-TTL window — every shopper who hits that entry
 * sees whatever `userType` was baked in (typically the neutral guest value the caching layer emits).
 *
 * To render the correct header auth state and wishlist-icon path per shopper, the provider overrides
 * `userType` **only** from the JS-readable `__sfdc_usertype` companion cookie (written by the hints
 * middleware) when present:
 *
 *   cookieUserType && cookieUserType !== value?.userType ? { ...value, userType: cookieUserType } : value
 *
 * When the cookie confirms the loader value, `value` is kept as is. A new object with the same data would
 * still change the context identity right after hydration, re-rendering consumers and potentially
 * interrupting hydration of pending Suspense boundaries.
 *
 * The read uses `useSyncExternalStore` with asymmetric snapshots so SSR and the first hydration commit
 * both return `null` (matching server output — no hydration warning), and a post-hydration read then
 * surfaces the visitor's own cookie. On uncached routes the cookie simply confirms the loader value,
 * so this is inert until a route is actually cached. Only `userType` is overridden — `customerId`,
 * `usid`, etc. are never carried in the hint (see the App Shell Caching LLD §8).
 *
 * @param props.siteId - Site id used to resolve the namespaced hint cookie name
 *   (`__sfdc_usertype_{siteId}`), matching how the hints middleware writes it. Passed explicitly
 *   (rather than read from SiteProvider) so this provider stays free of a provider-order coupling —
 *   it is mounted above/without SiteProvider in some contexts. When omitted, the hint fallback is
 *   inert and the loader `value` is used verbatim (the pre-caching behavior).
 */
const AuthProvider = ({
    children,
    value,
    siteId,
    clientContextTokenEnabled = false,
    siteQueryParameter = 'site',
    siteHeader = 'X-Site-Id',
    analyticsIdentityUrl = resourceRoutes.analyticsIdentity,
}: PropsWithChildren<{
    value?: PublicSessionData;
    siteId?: string;
    clientContextTokenEnabled?: boolean;
    siteQueryParameter?: string;
    siteHeader?: string;
    analyticsIdentityUrl?: string;
}>) => {
    const [identity, setIdentity] = useState<AnalyticsIdentity | undefined>();
    const identityRef = useRef<
        | {
              siteId: string;
              marker: string | null;
              revision: string;
              consent: string | undefined;
              identity: AnalyticsIdentity;
          }
        | undefined
    >(undefined);
    const inFlight = useRef<
        | {
              siteId: string;
              marker: string | null;
              revision: string;
              consent: string | undefined;
              promise: Promise<AnalyticsIdentity | undefined>;
          }
        | undefined
    >(undefined);
    const currentSite = useRef(siteId);
    currentSite.current = siteId;
    const revision = JSON.stringify([value?.userType, value?.customerId, value?.usid, value?.trackingConsent]);
    const currentRevision = useRef(revision);
    currentRevision.current = revision;
    // Per-provider cache for the parsed cookie value. useSyncExternalStore compares successive
    // getSnapshot return values via Object.is; a primitive UserType is compared by value, but the
    // cache still lets us skip re-parsing the cookie header when nothing changed. Ref-scoped (not
    // module scope) so concurrent SSR requests can't observe each other's state.
    const cookieCacheRef = useRef<{ header?: string; siteId?: string; userType: UserType | null }>({
        userType: null,
    });

    // Stable identity across renders: useSyncExternalStore re-subscribes if getSnapshot changes.
    const getClientUserTypeSnapshot = useCallback((): UserType | null => {
        // Without a siteId we cannot resolve the namespaced cookie, so the fallback is inert.
        if (!siteId) return null;
        const header = document.cookie;
        const cache = cookieCacheRef.current;
        // Key the cache on siteId as well as the raw header: the namespaced cookie name is derived from
        // siteId, so under a multi-site client navigation siteId can change while document.cookie stays
        // byte-identical — keying on the header alone would return the value parsed for the old site.
        if (header !== cache.header || siteId !== cache.siteId) {
            cache.header = header;
            cache.siteId = siteId;
            cache.userType = parseUserTypeCookie(header, siteId);
        }
        return cache.userType;
    }, [siteId]);

    const cookieUserType = useSyncExternalStore(
        subscribeUserTypeCookie,
        getClientUserTypeSnapshot,
        getServerUserTypeSnapshot
    );
    const getSessionSnapshot = useCallback(
        () =>
            clientContextTokenEnabled && siteId
                ? JSON.stringify([readWishlistSessionHint(document.cookie, siteId), Cookies.get('dw_dnt')])
                : '',
        [clientContextTokenEnabled, siteId]
    );
    const cookieSnapshot = useSyncExternalStore(subscribeSessionCookies, getSessionSnapshot, getServerSessionSnapshot);

    // Post-hydration, the cookie hint wins for `userType` only. `{ ...value, userType }` also handles
    // the cached-shell case where `value` is undefined (no per-visitor auth baked in) — the spread of
    // undefined yields `{ userType }`, which is the correct restored state.
    const effectiveValue = useMemo<PublicSessionData | undefined>(() => {
        const base =
            value?.authContextVersion || value?.authMode === 'trusted-agent'
                ? value
                : cookieUserType && cookieUserType !== value?.userType
                  ? { ...value, userType: cookieUserType }
                  : value;
        const current = identityRef.current;
        if (
            !clientContextTokenEnabled ||
            !identity ||
            !current ||
            current.siteId !== siteId ||
            current.revision !== revision ||
            (typeof document !== 'undefined' && cookieSnapshot !== JSON.stringify([current.marker, current.consent])) ||
            (identity.expiresAt !== undefined && identity.expiresAt <= Date.now()) ||
            (typeof document !== 'undefined' &&
                siteId &&
                readWishlistSessionHint(document.cookie, siteId) !== current.marker)
        )
            return clientContextTokenEnabled && identity
                ? { ...base, usid: undefined, customerId: undefined, encUserId: undefined, trackingConsent: undefined }
                : base;
        return {
            ...base,
            userType: identity.userType,
            usid: identity.usid,
            customerId: identity.customerId,
            trackingConsent: identity.trackingConsent,
            encUserId: identity.encUserId,
        };
    }, [value, cookieUserType, clientContextTokenEnabled, identity, siteId, revision, cookieSnapshot]);

    const resolveIdentity = useCallback(async (): Promise<AnalyticsIdentity | undefined> => {
        if (!clientContextTokenEnabled) return effectiveValue;
        if (!siteId || typeof document === 'undefined') return undefined;
        const marker = readWishlistSessionHint(document.cookie, siteId);
        const consent = Cookies.get('dw_dnt');
        const cached = identityRef.current;
        if (
            cached?.siteId === siteId &&
            cached.marker === marker &&
            cached.revision === revision &&
            cached.consent === consent &&
            (cached.identity.expiresAt === undefined || cached.identity.expiresAt > Date.now())
        )
            return cached.identity;
        if (
            inFlight.current?.siteId === siteId &&
            inFlight.current.marker === marker &&
            inFlight.current.revision === revision &&
            inFlight.current.consent === consent
        )
            return inFlight.current.promise;
        const promise = (async () => {
            try {
                const query = new URLSearchParams({ [siteQueryParameter]: siteId });
                const response = await fetch(
                    `${getBasePath()}${analyticsIdentityUrl}${analyticsIdentityUrl.includes('?') ? '&' : '?'}${query}`,
                    {
                        cache: 'no-store',
                        headers: { [siteHeader]: siteId },
                    }
                );
                if (!response.ok) return undefined;
                const result: unknown = await response.json();
                if (!result || typeof result !== 'object') return undefined;
                const candidate = result as AnalyticsIdentity;
                if (
                    candidate.siteId !== siteId ||
                    !candidate.usid ||
                    typeof candidate.usid !== 'string' ||
                    (candidate.customerId !== undefined && typeof candidate.customerId !== 'string') ||
                    (candidate.userType !== 'guest' && candidate.userType !== 'registered') ||
                    (candidate.expiresAt !== undefined &&
                        (typeof candidate.expiresAt !== 'number' ||
                            !Number.isFinite(candidate.expiresAt) ||
                            candidate.expiresAt <= Date.now())) ||
                    currentSite.current !== siteId ||
                    currentRevision.current !== revision ||
                    Cookies.get('dw_dnt') !== consent ||
                    readWishlistSessionHint(document.cookie, siteId) !== marker
                )
                    return undefined;
                identityRef.current = { siteId, marker, revision, consent, identity: candidate };
                setIdentity(candidate);
                return candidate;
            } catch {
                return undefined;
            }
        })();
        inFlight.current = { siteId, marker, revision, consent, promise };
        try {
            return await promise;
        } finally {
            if (inFlight.current?.promise === promise) inFlight.current = undefined;
        }
    }, [
        clientContextTokenEnabled,
        siteId,
        effectiveValue,
        revision,
        siteQueryParameter,
        siteHeader,
        analyticsIdentityUrl,
    ]);

    useEffect(() => {
        if (clientContextTokenEnabled) void resolveIdentity();
    }, [clientContextTokenEnabled, resolveIdentity, cookieSnapshot]);

    useEffect(() => {
        if (!clientContextTokenEnabled || identity?.expiresAt === undefined) return;
        const expiresAt = identity.expiresAt;
        let timer: ReturnType<typeof setTimeout>;
        const schedule = () => {
            const delay = Math.max(0, Math.min(expiresAt - Date.now(), 2_147_483_647));
            timer = setTimeout(() => {
                if (expiresAt > Date.now()) return schedule();
                setIdentity(undefined);
                void resolveIdentity();
            }, delay);
        };
        schedule();
        return () => clearTimeout(timer);
    }, [clientContextTokenEnabled, identity, resolveIdentity]);

    return (
        <AuthContext.Provider value={effectiveValue}>
            <AnalyticsIdentityContext.Provider value={resolveIdentity}>{children}</AnalyticsIdentityContext.Provider>
        </AuthContext.Provider>
    );
};

/**
 * Hook to access public (non-sensitive) session data.
 *
 * Returns non-sensitive user info: userType, customerId, usid, encUserId, trackingConsent.
 * Does NOT include tokens - those are server-only.
 *
 * @returns PublicSessionData or undefined if not available
 */
export const useAuth = (): PublicSessionData | undefined => {
    return useContext(AuthContext);
};

/** Resolve the current shopper for analytics without trusting cached document data. */
export const useAnalyticsIdentity = () => useContext(AnalyticsIdentityContext);

export default AuthProvider;
