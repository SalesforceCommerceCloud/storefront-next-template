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
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useReducer,
    useRef,
    useState,
    type PropsWithChildren,
} from 'react';
import { useRouteError } from 'react-router';
import { getConsentAwareEventMediator, type ConsentCategory } from '@salesforce/storefront-next-runtime/events';
import { useAuthFetcher } from '@/hooks/use-auth-fetcher';
import { useAnalyticsIdentity, useAuth } from '@/providers/auth';
import { getAllAdapters, buildConsentPreferences } from '@/lib/adapters';
import { resourceRoutes } from '@/route-paths';
import { TrackingConsent } from '@/types/tracking-consent';
import { readWishlistSessionHint } from '@/lib/wishlist/session-hint';
import { resolveIdentityWithTimeout } from '@/lib/identity-resolution';

type ConsentConfig = {
    enabled?: boolean;
    defaultTrackingConsent?: TrackingConsent;
    consentCategories?: ConsentCategory[];
};
type PersistenceStatus = 'idle' | 'pending' | 'saved' | 'error' | 'unknown';
type ConsentContextValue = {
    trackingConsent: TrackingConsent | undefined;
    isTrackingConsentEnabled: boolean;
    shouldShowBanner: boolean;
    defaultTrackingConsent: TrackingConsent;
    persistenceStatus: PersistenceStatus;
    requestedConsent: TrackingConsent | undefined;
    setTrackingConsent: (consent: TrackingConsent) => Promise<void>;
    retryTrackingConsent: () => Promise<void>;
    publishConsent: () => void;
    createConsentGuard: () => () => boolean;
};
type Intent = {
    id: string;
    choice: TrackingConsent;
    identity: string;
    sessionMarker?: string | null;
    done: boolean;
    submissionError?: unknown;
    confirmationPending?: boolean;
    confirmationAttempted?: boolean;
    needsIdentity?: boolean;
    preparingIdentity?: boolean;
    resolve: () => void;
    reject: (error: Error) => void;
};
type ConsentReceipt = { success?: boolean; trackingConsent?: TrackingConsent; consentIntent?: string };

function createConsentState() {
    return {
        denied: false,
        withdrawn: false,
        unknown: false,
        latest: '',
        generation: 0,
        choice: undefined as TrackingConsent | undefined,
        status: 'idle' as PersistenceStatus,
        active: undefined as Intent | undefined,
        queue: [] as Intent[],
    };
}
const ConsentLifetimeContext = createContext<ReturnType<typeof createConsentState> | undefined>(undefined);

/**
 * Keeps consent state above router error boundaries. Create once around the router in each entry;
 * every SSR tree gets its own instance. Standalone providers also work with a local lifetime.
 */
export function TrackingConsentLifetime({ children }: PropsWithChildren) {
    const [state] = useState(createConsentState);
    return <ConsentLifetimeContext value={state}>{children}</ConsentLifetimeContext>;
}

/* oxlint-disable react-refresh/only-export-components */

const ConsentContext = createContext<ConsentContextValue | undefined>(undefined);

/**
 * Owns document-local consent and the only consent writer. Mount beneath AuthProvider in the stable
 * root Layout, above identity-keyed descendants. TrackingConsentLifetime in the entries
 * retains the denial if the router remounts Layout for a root error. Config is passed explicitly
 * because Layout also renders before the app config context exists (including early loader errors).
 * No state is shared between server requests. Cookies and token updates remain server-owned.
 *
 * Mutation promises resolve only for the latest, confirmed save; failures, superseded intents and
 * unknown outcomes reject. Unknown ordering permanently blocks re-grant for this document. A reload
 * starts from persisted server consent; it does not preserve an unsaved local denial.
 */
export function TrackingConsentProvider({
    children,
    config,
    clientContextTokenEnabled,
    siteId,
}: PropsWithChildren<{ config?: ConsentConfig; clientContextTokenEnabled?: boolean; siteId?: string }>) {
    const auth = useAuth();
    const resolveIdentity = useAnalyticsIdentity();
    const resolveRef = useRef(resolveIdentity);
    useLayoutEffect(() => {
        resolveRef.current = resolveIdentity;
    });
    const fetcher = useAuthFetcher<ConsentReceipt>();
    const routeError = useRouteError();
    const [revision, update] = useReducer((value: number) => value + 1, 0);
    const lifetime = useContext(ConsentLifetimeContext);
    const [local] = useState(createConsentState);
    const model = useRef(lifetime ?? local);
    const snapshot = model.current;
    const identity = JSON.stringify([auth?.authContextVersion, auth?.authMode, auth?.usid, auth?.customerId]);
    const assisted = auth?.authMode === 'trusted-agent';
    // A config change cannot silently clear a document-local denial.
    const enabled = Boolean(config?.enabled || snapshot.denied);
    // A pending Accept suppresses tracking without treating it as a destructive opt-out.
    // Earlier explicit/session denial remains Declined until a later Accept is confirmed.
    const consent =
        assisted || (snapshot.denied && snapshot.withdrawn)
            ? TrackingConsent.Declined
            : snapshot.denied || !config?.enabled
              ? undefined
              : auth?.trackingConsent;

    const publishConsent = useCallback(() => {
        // Consult the live latch even when invoked by an observer from an older render.
        const preferences =
            assisted || model.current.denied
                ? []
                : buildConsentPreferences(consent, config?.consentCategories ?? [], enabled);
        getConsentAwareEventMediator(getAllAdapters)?.notifyConsentChange(preferences);
    }, [assisted, consent, config, enabled]);

    // Bind new intents to committed auth, never to a newer identity than the caller rendered.
    const connected = useRef(true);
    const sessionConsent = auth?.trackingConsent;
    const current = useRef({ identity, assisted, enabled: Boolean(config?.enabled), consent: sessionConsent });
    useLayoutEffect(() => {
        const previous = current.current;
        if (
            previous.identity !== identity ||
            previous.assisted !== assisted ||
            previous.enabled !== Boolean(config?.enabled) ||
            previous.consent !== sessionConsent
        ) {
            model.current.generation++;
        }
        current.current = { identity, assisted, enabled: Boolean(config?.enabled), consent: sessionConsent };
    });

    // Each event keeps its own permission generation. Re-grant cannot revive work revoked in between.
    const createConsentGuard = useCallback(() => {
        const generation = model.current.generation;
        return () => {
            const live = current.current;
            return (
                connected.current &&
                generation === model.current.generation &&
                !model.current.denied &&
                !live.assisted &&
                (!live.enabled || live.consent === TrackingConsent.Accepted)
            );
        };
    }, []);

    const setTrackingConsent = useCallback(
        (choice: TrackingConsent): Promise<void> => {
            const live = current.current;
            if (!connected.current) return Promise.reject(new Error('Consent owner is disconnected'));
            if (live.identity !== identity)
                return Promise.reject(new Error('Consent caller belongs to an older session'));
            if (live.assisted) return Promise.reject(new Error('Tracking is disabled for assisted sessions'));
            if (!live.enabled && !model.current.denied) return Promise.resolve();
            const state = model.current;
            state.denied = true;
            state.withdrawn ||= choice === TrackingConsent.Declined || live.consent === TrackingConsent.Declined;
            state.generation++;
            state.choice = choice;
            const id = crypto.randomUUID();
            state.latest = id;
            if (choice === TrackingConsent.Declined) {
                for (const pending of state.queue.filter((intent) => intent.needsIdentity)) {
                    state.queue = state.queue.filter((intent) => intent !== pending);
                    pending.reject(new Error('Consent choice was superseded'));
                }
            }
            const blocked = state.unknown && choice === TrackingConsent.Accepted;
            state.status = blocked ? 'unknown' : 'pending';
            const marker =
                siteId && typeof document !== 'undefined'
                    ? readWishlistSessionHint(document.cookie, siteId)
                    : undefined;
            // Stage the intent before invoking customer adapter callbacks, which can submit a newer choice.
            const promise = blocked
                ? Promise.reject<void>(new Error('An earlier consent save has an unknown outcome'))
                : new Promise<void>((resolve, reject) => {
                      state.queue.push({
                          id,
                          choice,
                          identity: live.identity,
                          sessionMarker: marker,
                          done: false,
                          needsIdentity: Boolean(
                              (choice === TrackingConsent.Accepted || !marker) &&
                                  clientContextTokenEnabled &&
                                  resolveIdentity &&
                                  !auth?.usid
                          ),
                          resolve,
                          reject,
                      });
                  });
            // Publish before React commits and before any server submission or adapter initialization.
            getConsentAwareEventMediator(getAllAdapters)?.notifyConsentChange([]);
            update();
            return promise;
        },
        [identity, clientContextTokenEnabled, resolveIdentity, auth?.usid, siteId]
    );

    useEffect(() => {
        const state = model.current;
        let changed = false;
        const sameShopper = (intent: Intent) => {
            if (!clientContextTokenEnabled || !siteId || typeof document === 'undefined')
                return intent.identity === identity;
            const marker = readWishlistSessionHint(document.cookie, siteId);
            if (intent.sessionMarker !== marker) return false;
            const [oldVersion, oldMode, oldUsid, oldCustomerId] = JSON.parse(intent.identity) as (string | null)[];
            const [newVersion, newMode, newUsid, newCustomerId] = JSON.parse(identity) as (string | null)[];
            return Boolean(
                (marker || (oldUsid && newUsid)) &&
                    oldVersion === newVersion &&
                    oldMode === newMode &&
                    (!oldUsid || !newUsid || oldUsid === newUsid) &&
                    (marker
                        ? !oldCustomerId || !newCustomerId || oldCustomerId === newCustomerId
                        : oldCustomerId === newCustomerId)
            );
        };
        const job = state.active;
        if (job?.done && fetcher.state === 'idle') {
            const receipt = fetcher.data;
            const matched = receipt?.consentIntent === job.id && typeof receipt.success === 'boolean';
            const superseded = state.latest !== job.id;
            const newerDecline = superseded && state.queue.some((intent) => intent.choice === TrackingConsent.Declined);
            // A consent cookie change invalidates the CCT analytics snapshot. Wait for the
            // current identity before deciding whether a successful save was confirmed.
            if (
                matched &&
                receipt.success === true &&
                !newerDecline &&
                clientContextTokenEnabled &&
                !assisted &&
                !routeError &&
                (identity !== job.identity || auth?.trackingConsent !== job.choice) &&
                resolveIdentity &&
                !job.confirmationAttempted
            ) {
                job.confirmationAttempted = true;
                job.confirmationPending = true;
                const finishConfirmation = () => {
                    job.confirmationPending = false;
                    if (connected.current) update();
                };
                void resolveIdentityWithTimeout(resolveIdentity)
                    .then((resolved) =>
                        !resolved && resolveRef.current && resolveRef.current !== resolveIdentity
                            ? resolveIdentityWithTimeout(resolveRef.current)
                            : resolved
                    )
                    .then(finishConfirmation, finishConfirmation);
                return;
            }
            if (job.confirmationPending && !newerDecline) return;
            const writeConfirmed =
                matched &&
                receipt.success === true &&
                receipt.trackingConsent === job.choice &&
                sameShopper(job) &&
                !assisted &&
                !routeError;
            const confirmed = writeConfirmed && auth?.trackingConsent === job.choice;
            // A completed older write can be followed safely by the queued intent even if its loader
            // snapshot is stale. Only the latest intent may re-grant, and it still needs session agreement.
            // Missing receipts and interrupted writes remain ordering barriers, including when superseded.
            const orderedDecline =
                newerDecline &&
                matched &&
                receipt.success === true &&
                receipt.trackingConsent === job.choice &&
                sameShopper(job) &&
                !assisted &&
                !routeError;
            if (
                !(matched && receipt.success === false) &&
                !(superseded ? writeConfirmed || orderedDecline : confirmed)
            ) {
                state.unknown = true;
            }
            if (superseded) {
                job.reject(new Error('Consent choice was superseded', { cause: job.submissionError }));
            } else if (confirmed && !state.unknown) {
                state.denied = job.choice === TrackingConsent.Declined;
                state.withdrawn = state.denied;
                state.status = 'saved';
                job.resolve();
            } else {
                state.status = state.unknown ? 'unknown' : 'error';
                job.reject(
                    new Error(state.unknown ? 'Consent save could not be confirmed' : 'Consent save failed', {
                        cause: job.submissionError,
                    })
                );
            }
            state.active = undefined;
            changed = true;
        }
        const next = !state.active ? state.queue.shift() : undefined;
        if (next) {
            if (next.needsIdentity && resolveIdentity) {
                state.queue.unshift(next);
                if (!next.preparingIdentity) {
                    next.preparingIdentity = true;
                    void resolveIdentityWithTimeout(resolveIdentity)
                        .catch(() => undefined)
                        .then((resolved) => {
                            const [version, mode] = JSON.parse(next.identity) as [string | null, string | null];
                            const [currentVersion, currentMode] = JSON.parse(current.current.identity) as [
                                string | null,
                                string | null,
                            ];
                            const markerUnchanged =
                                !siteId ||
                                (typeof document !== 'undefined' &&
                                    next.sessionMarker === readWishlistSessionHint(document.cookie, siteId));
                            if (
                                resolved?.usid &&
                                markerUnchanged &&
                                version === currentVersion &&
                                mode === currentMode &&
                                connected.current
                            ) {
                                next.identity = JSON.stringify([version, mode, resolved.usid, resolved.customerId]);
                                next.needsIdentity = false;
                            } else {
                                state.queue = state.queue.filter((item) => item !== next);
                                next.reject(new Error('Consent identity could not be confirmed'));
                                if (state.latest === next.id) state.status = 'error';
                            }
                            if (connected.current) update();
                        });
                }
                return;
            }
            if (!sameShopper(next) || assisted || (state.unknown && next.choice === TrackingConsent.Accepted)) {
                next.reject(new Error('Consent choice cannot be saved in the current session'));
                if (state.latest === next.id) state.status = state.unknown ? 'unknown' : 'error';
                changed = true;
            } else {
                state.active = next;
                // The queue owns the fetcher exclusively; never replace/abort an earlier write.
                const complete = () => {
                    next.done = true;
                    update();
                };
                const fail = (error: unknown) => {
                    next.submissionError = error;
                    complete();
                };
                try {
                    void fetcher
                        .submit(
                            { trackingConsent: next.choice, consentIntent: next.id },
                            { method: 'POST', action: resourceRoutes.updateTrackingConsent }
                        )
                        .then(complete, fail);
                } catch (error) {
                    fail(error);
                }
            }
        }
        if (changed) update();
    }, [revision, fetcher, auth, identity, assisted, routeError, resolveIdentity, clientContextTokenEnabled, siteId]);

    // Restore connection before descendant passive effects retry tracking during Strict Mode replay.
    useLayoutEffect(() => {
        const state = model.current;
        connected.current = true;
        return () => {
            connected.current = false;
            if (!state.active && state.queue.length) state.status = 'error';
            if (state.active) {
                state.denied = true;
                state.unknown = true;
                getConsentAwareEventMediator(getAllAdapters)?.notifyConsentChange([]);
                state.status = 'unknown';
                state.active.reject(new Error('Consent owner disconnected before confirmation'));
                state.active = undefined;
            }
            for (const job of state.queue) job.reject(new Error('Consent owner disconnected'));
            state.queue = [];
        };
    }, []);

    const retryTrackingConsent = useCallback(() => {
        const choice = model.current.choice;
        return choice === undefined ? Promise.resolve() : setTrackingConsent(choice);
    }, [setTrackingConsent]);

    return (
        <ConsentContext
            value={{
                trackingConsent: consent,
                isTrackingConsentEnabled: enabled,
                shouldShowBanner: Boolean(config?.enabled) && !assisted && !snapshot.denied && consent === undefined,
                defaultTrackingConsent: config?.defaultTrackingConsent ?? TrackingConsent.Declined,
                persistenceStatus: snapshot.status,
                requestedConsent: snapshot.choice,
                setTrackingConsent,
                retryTrackingConsent,
                publishConsent,
                createConsentGuard,
            }}>
            {children}
        </ConsentContext>
    );
}

/** Read the shared controller; standalone consumers must mount the same provider as the root layout. */
export function useTrackingConsentContext(): ConsentContextValue {
    const context = useContext(ConsentContext);
    if (!context) throw new Error('useTrackingConsent requires TrackingConsentProvider');
    return context;
}
