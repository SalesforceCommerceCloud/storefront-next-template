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
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { createEvent, getEventMediator, sendViewPageEvent } from '@salesforce/storefront-next-runtime/events';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { resolvePrefix, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useAuth, useAnalyticsIdentity } from '@/providers/auth';
import { TrackingConsent } from '@/types/tracking-consent';
import Cookies from 'js-cookie';
import { captureAnalyticsSession } from '@/lib/analytics-session';
import { isAnalyticsConsentBlocked } from '@/lib/analytics-consent';
import { ensureAdaptersInitialized } from '@/lib/adapters/engagement/initialize';
import { getAllAdapters, buildConsentPreferences } from '@/lib/adapters';
import { useTrackingConsent } from '@/hooks/use-tracking-consent';
import { createLogger } from '@/lib/logger';
import { resolveAnalyticsCurrency } from '@/analytics/currency';
import { isPageViewBlocked } from '@/lib/url';

const logger = createLogger();

/**
 * Component that tracks page view events asynchronously
 *
 * Lazy-loads adapter implementations and tracks page views on location changes.
 * Event helpers are shared with the application consent infrastructure.
 *
 * Note: This is a non-visual component (returns null) and is located in lib/analytics
 * rather than components/ to avoid Storybook coverage issues.
 */
export function PageViewTracker() {
    const location = useLocation();
    const config = useConfig();
    const auth = useAuth();
    const resolveIdentity = useAnalyticsIdentity();
    const { trackingConsent, isTrackingConsentEnabled, createConsentGuard } = useTrackingConsent();
    const consentRef = useRef(trackingConsent);
    consentRef.current = trackingConsent;
    const { site, locale, currency } = useSite();
    const siteRef = useRef(site?.id ?? '');
    siteRef.current = site?.id ?? '';
    const trackedRef = useRef<{ path: string; timestamp: number } | null>(null);
    const pendingPathsRef = useRef(new Set<string>());
    const retryPathsRef = useRef(new Set<string>());
    const mountedRef = useRef(false);
    const [retryRevision, setRetryRevision] = useState(0);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const trackingResetDuration = config.engagement.analytics.pageViewsResetDuration;

    useEffect(() => {
        // Only track on client side
        if (typeof window === 'undefined') {
            return;
        }

        // Don't track if user has declined tracking or hasn't provided consent yet
        // (avoids unnecessary auth resolution and mediator initialization)
        const consentCategories = config.engagement.analytics.trackingConsent?.consentCategories ?? [];
        const consentPreferences = buildConsentPreferences(
            trackingConsent,
            consentCategories,
            isTrackingConsentEnabled
        );
        const cctEnabled = config.auth?.clientContextTokenEnabled;
        if (!cctEnabled && (!consentPreferences || consentPreferences.length === 0)) {
            return;
        }

        const pathname = location.pathname;
        const queryParams = location.search;
        const hash = location.hash;
        const fullPath = `${pathname}${queryParams}${hash}`;
        const now = Date.now();
        const consentAtStart = consentRef.current;
        const isCurrentAnalyticsSession = cctEnabled
            ? captureAnalyticsSession(site.id, () => siteRef.current)
            : undefined;

        // Wait for auth to be defined before tracking
        if (auth === undefined) {
            return;
        }

        // Skip if we've already tracked this exact path and it's within the reset duration
        if (pendingPathsRef.current.has(fullPath)) {
            retryPathsRef.current.add(fullPath);
            return;
        }
        if (trackedRef.current?.path === fullPath && now - trackedRef.current.timestamp < trackingResetDuration) {
            return;
        }

        // Check if this path should be tracked
        const currentPrefix =
            config.url?.prefix && site
                ? resolvePrefix({
                      prefix: config.url.prefix,
                      params: {
                          siteId: site.alias ?? config.siteAliasMap?.[site.id] ?? site.id,
                          localeId: config.localeAliasMap?.[locale.id] ?? locale.id,
                      },
                  })
                : '';
        if (isPageViewBlocked(pathname, currentPrefix, config.engagement.analytics.pageViewsBlocklist)) {
            return;
        }

        const consentIsCurrent = createConsentGuard();
        if (!consentIsCurrent()) return;

        // Track page view asynchronously
        const attempt = { path: fullPath, timestamp: now };
        pendingPathsRef.current.add(fullPath);
        trackedRef.current = attempt;
        const trackPageView = async () => {
            let sent = false;
            try {
                const identity = resolveIdentity ? await resolveIdentity() : auth;
                if (
                    !identity ||
                    (cctEnabled &&
                        isTrackingConsentEnabled &&
                        (identity.trackingConsent !== TrackingConsent.Accepted ||
                            (consentRef.current !== consentAtStart && consentRef.current === TrackingConsent.Declined)))
                ) {
                    return;
                }
                const resolvedConsent = cctEnabled
                    ? buildConsentPreferences(identity.trackingConsent, consentCategories, isTrackingConsentEnabled)
                    : consentPreferences;
                if (!resolvedConsent || resolvedConsent.length === 0) {
                    return;
                }
                // Ensure adapters are initialized before getting mediator so we have adapters to track the event
                await ensureAdaptersInitialized(config);
                if (!consentIsCurrent()) return;

                const mediator = getEventMediator(getAllAdapters);
                if (!mediator) {
                    return;
                }
                if (cctEnabled && isAnalyticsConsentBlocked()) return;
                if (isCurrentAnalyticsSession && !isCurrentAnalyticsSession()) return;
                if (
                    'expiresAt' in identity &&
                    typeof identity.expiresAt === 'number' &&
                    identity.expiresAt <= Date.now()
                )
                    return;
                if (cctEnabled && isTrackingConsentEnabled && Cookies.get('dw_dnt') === TrackingConsent.Declined)
                    return;

                // Create and send the page view event
                // Auth is guaranteed to be defined at this point due to the check above
                const event = createEvent('view_page', {
                    path: fullPath,
                    currency: resolveAnalyticsCurrency(
                        document.cookie,
                        config.siteContext?.currencyCookieName,
                        site.supportedCurrencies,
                        currency
                    ),
                    payload: {
                        userType: identity.userType ?? 'guest',
                        encUserId: identity.encUserId ?? undefined,
                        usid: identity.usid,
                        customerId: identity.customerId,
                    },
                });
                const eventSiteInfo = { siteId: site.id, localeId: locale.id };
                sendViewPageEvent(event, mediator, eventSiteInfo, resolvedConsent);
                sent = true;
            } catch (error) {
                // Silently fail - analytics should not break the app
                if (import.meta.env.DEV) {
                    logger.warn('Failed to load and send page view tracking', { error });
                }
            } finally {
                pendingPathsRef.current.delete(fullPath);
                const retry = retryPathsRef.current.delete(fullPath);
                if (trackedRef.current === attempt)
                    trackedRef.current = sent ? { path: fullPath, timestamp: Date.now() } : null;
                if (!sent && retry && mountedRef.current && consentIsCurrent())
                    setRetryRevision((revision) => revision + 1);
            }
        };

        void trackPageView();
    }, [
        location.pathname,
        location.search,
        location.hash,
        config.engagement.analytics.pageViewsBlocklist,
        config,
        auth,
        trackingConsent,
        trackingResetDuration,
        isTrackingConsentEnabled,
        createConsentGuard,
        site,
        locale,
        resolveIdentity,
        retryRevision,
        currency,
    ]);

    return null;
}
