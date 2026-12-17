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
import { useEffect, useRef } from 'react';
import { useFetchers, useNavigation } from 'react-router';
import { clearHistoryCaches } from '@/lib/history-cache';
import { getActionPath, isAmbientMutation } from '@/lib/revalidation/routes/shared';

/** Only the pathname of a form action is compared, so any base origin will do. */
const ACTION_BASE = 'http://localhost';

/** Tabs of one browser tell each other about ambient changes on this channel. */
export const HISTORY_CACHE_CHANNEL = 'history-cache-invalidation';

/**
 * Drops every in-memory history cache (loader data served on Back/Forward, and what is attached to it) as soon as an
 * ambient mutation is submitted - login/logout/signup, currency, shopper context. Their results depend on the
 * shopper identity and pricing context, so none of them may be served to the shopper afterwards.
 *
 * The change is announced to the other tabs too: after a logout and a login as another registered shopper in a
 * different tab, this tab's cookie hints look unchanged (they only tell guest from registered), so its cached
 * listings would otherwise still be served to the new shopper on Back.
 *
 * Mounted once at the root: the listing's own `shouldRevalidate` is not consulted while another route (e.g. a
 * product page) is on screen, which is exactly when these mutations can happen.
 */
export function useHistoryCacheInvalidation(): void {
    const navigation = useNavigation();
    const fetchers = useFetchers();

    const ambientStates = [navigation, ...fetchers].flatMap((pending) => {
        const actionPath = pending.state === 'idle' ? undefined : getActionPath(pending.formAction, ACTION_BASE);
        return actionPath !== undefined && isAmbientMutation(actionPath) ? [pending.state] : [];
    });
    const isAmbient = ambientStates.length > 0;
    const isSubmitting = ambientStates.includes('submitting');

    const channelRef = useRef<BroadcastChannel | null>(null);
    useEffect(() => {
        if (typeof BroadcastChannel === 'undefined') return;
        const channel = new BroadcastChannel(HISTORY_CACHE_CHANNEL);
        channel.onmessage = () => clearHistoryCaches();
        channelRef.current = channel;
        return () => {
            channel.close();
            channelRef.current = null;
        };
    }, []);

    // Cleared when the submission starts, and again when its action is done (the cookies are set, the revalidation
    // starts): whatever was loaded while it was pending still belongs to the old session. Not when the
    // revalidated page lands - that one is fetched under the new session and has to stay cacheable.
    const wasSubmittingRef = useRef(false);
    useEffect(() => {
        if (!isAmbient) return;
        clearHistoryCaches();
        channelRef.current?.postMessage('clear');
    }, [isAmbient]);
    useEffect(() => {
        const actionDone = wasSubmittingRef.current && !isSubmitting;
        wasSubmittingRef.current = isSubmitting;
        if (!actionDone) return;
        clearHistoryCaches();
        channelRef.current?.postMessage('clear');
    }, [isSubmitting]);
}
