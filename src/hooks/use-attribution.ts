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
import { useEffect } from 'react';
import Cookies from 'js-cookie';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { TrackingConsent } from '@/types/tracking-consent';
import { useTrackingConsent } from '@/hooks/use-tracking-consent';
import { captureAttribution, clearAttribution } from '@/lib/attribution';

// The tracking-consent cookie. Read directly (as `active-data.ts` does) so the decision is
// independent of the `engagement.analytics.trackingConsent.enabled` config flag — the removed
// server middleware honored `dw_dnt` unconditionally, and we keep that behavior.
const TRACKING_CONSENT_COOKIE_NAME = 'dw_dnt';

/**
 * Apply the first-touch attribution decision for an already-resolved cookie `Domain`: clear the
 * cookie when the shopper has opted out (`dw_dnt=1` / {@link TrackingConsent.Declined}), otherwise
 * capture first touch. Effective local denial takes precedence over a stale cookie; the raw DNT
 * cookie remains a fallback independent of the consent config flag (matching the removed server
 * middleware).
 *
 * Shared by {@link useAttribution} (the normal App path) and `root.tsx`'s `ErrorBoundary`: a
 * campaign link that lands directly on a 404/route error renders the ErrorBoundary instead of App,
 * where the Site/Config providers `useAttribution` needs are not mounted, so that path resolves the
 * cookie domain from loader data and calls this directly. Both callers invoke it from a
 * browser-only effect; `captureAttribution`/`clearAttribution` are themselves fail-open.
 */
export function applyAttribution(cookieDomain: string | undefined, trackingConsent?: TrackingConsent): void {
    if (
        trackingConsent === TrackingConsent.Declined ||
        Cookies.get(TRACKING_CONSENT_COOKIE_NAME) === TrackingConsent.Declined
    ) {
        clearAttribution({ cookieDomain });
        return;
    }
    captureAttribution({ cookieDomain });
}

/**
 * ⚠️ **Client-only hook.** Manages the first-touch `dw_attribution` marketing-attribution cookie
 * in the browser (W-23493124). Mount it once, high in the app tree, from a client-only component
 * (see `AttributionCapture` in `root.tsx`).
 *
 * On mount and effective-consent changes, clear attribution when local consent is Declined or
 * `dw_dnt=1`. Local denial takes effect before persistence, even if the cookie still says Accepted.
 * The cookie fallback preserves opt-out when consent controls are disabled. Otherwise capture
 * first touch optimistically, including campaign landings before any consent is recorded.
 */
export function useAttribution(): void {
    const { site } = useSite();
    const config = useConfig();
    const { trackingConsent } = useTrackingConsent();

    useEffect(() => {
        // Resolve the cookie `Domain` exactly as the server does for every storefront cookie: the
        // per-site override, else the global `app.cookies.domain` (see `resolveCookieDomain` /
        // `WishlistMergeToast`). It must match the write, or the browser won't drop the cookie on
        // an opt-out clear.
        const cookieDomain = site.cookies?.domain || config.cookies?.domain;

        applyAttribution(cookieDomain, trackingConsent);
    }, [trackingConsent, site.cookies?.domain, config.cookies?.domain]);
}
