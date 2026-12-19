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

import { createLogger } from '@/lib/logger';
import {
    buildConversationStorageKeys,
    clearCimulateConversationStorage,
    nextCimulateLinkGeneration,
    readCimulateConversationId,
    readCimulateConversationToken,
    isCurrentCimulateLinkGeneration,
    type CimulateIdentitySnapshot,
} from './cimulate-conversation';
import {
    buildCimulateContextKey,
    buildCimulateShopperKey,
    observeCimulateContextSession,
    readCimulateContextSession,
    rememberCimulateContextConversation,
    CIMULATE_CONTEXT_OBSERVED_EVENT,
    type CimulateContextSession,
} from './cimulate-context-session';
import {
    invalidateCimulateRestoration,
    isCimulateRestoring,
    isCimulateWidgetQuarantined,
    quarantineCimulateWidget,
    subscribeCimulateQuarantine,
    subscribeCimulateRestoration,
} from './cimulate-availability';
import {
    buildCimulatePrechatFields,
    flushPendingCimulateActions,
    hasPendingCimulateOpenIntent,
    setCimulateActionsBlocked,
    subscribeCimulateOpenIntent,
    toWidgetBoolean,
    type CimulateConfig,
    type CimulatePrechatDetail,
    type CimulateSessionUpdate,
    type CimulateStorefrontContext,
} from './cimulate.utils';

const logger = createLogger();
// The SDK performs authentication and SSE setup before prechat; one REST attempt alone can take 15 seconds.
// These are bounded host budgets, including retries, rather than assumptions about SDK request duration.
const CONFIRMATION_TIMEOUTS = { STARTUP: 90000, CREATION: 75000, RESET: 120000, END: 75000 } as const;
type ConfirmationPhase = keyof typeof CONFIRMATION_TIMEOUTS;
interface ConfirmationDeadline {
    phase: ConfirmationPhase;
    overallPhase: ConfirmationPhase;
    overallDeadline: number;
}

export interface CimulateActiveConversation {
    id: string;
    token: string;
    session: CimulateContextSession;
    generation: number;
    sequence: number;
    reason: 'created' | 'resumed';
}

interface CreationAttempt {
    session: CimulateContextSession;
    generation: number;
    previousId?: string;
    excludedToken?: string;
}

/** One SDK lifetime, independent of React mounting and route visibility. */
export class CimulateSessionController {
    private readonly keys;
    private config: CimulateConfig;
    private desired?: { session: CimulateContextSession; identity?: CimulateIdentitySnapshot };
    private prepared = false;
    private injected = false;
    private engaged = false;
    private observing = false;
    private resetting = false;
    private sdkInitialized = false;
    private loggingOut = false;
    private retired?: { id: string; token: string };
    private endPollTimer?: ReturnType<typeof setTimeout>;
    private openRequested = false;
    private active?: CimulateActiveConversation;
    private physical?: CimulateActiveConversation;
    private attempt?: CreationAttempt;
    private resumeCandidate?: CreationAttempt & { id: string; shopperKey: string };
    private confirmationTimer?: ReturnType<typeof setTimeout>;
    private confirmationDeadline?: ConfirmationDeadline;
    private settleTimer?: ReturnType<typeof setTimeout>;
    private blocked = true;
    private hidden = false;
    private version = 0;
    private sequence = 0;
    private readonly listeners = new Set<() => void>();
    private readonly inertPortals = new Set<Element>();
    private portalObserver?: MutationObserver;
    private restoring = false;
    private restorationSnapshot?: {
        metadata: string | undefined;
        id: string | undefined;
        token: string | undefined;
        storage: string;
        sdk: typeof window.CimulateMessaging;
    };

    constructor(config: CimulateConfig) {
        this.config = config;
        this.keys = buildConversationStorageKeys(config.salesforceOrgId, config.esDeveloperName);
        subscribeCimulateOpenIntent(() => this.engage());
        subscribeCimulateRestoration((phase) => {
            if (phase === 'suspend') return this.suspendForRestoration();
            if (phase === 'validate') return this.validateRestoration();
            this.restoring = false;
            this.restorationSnapshot = undefined;
            if (this.active && this.active === this.physical) {
                // Keep the SDK's mount intact while asking the mounted Window to relink this verified session.
                this.physical = { ...this.active, sequence: ++this.sequence };
                this.active = this.physical;
            }
            this.refreshAvailability();
        });
        subscribeCimulateQuarantine(() => {
            this.cancelConfirmation();
            if (this.settleTimer !== undefined) clearTimeout(this.settleTimer);
            if (this.endPollTimer !== undefined) clearTimeout(this.endPollTimer);
            this.active = undefined;
            this.setAvailability(true, true, true);
        });
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        this.refreshAvailability();
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size === 0 && this.prepared) this.setAvailability(true, false, true);
        };
    };

    getSnapshot = (): number => this.version;
    isHidden = (): boolean => this.hidden || isCimulateRestoring() || isCimulateWidgetQuarantined();
    getActive = (): CimulateActiveConversation | undefined =>
        this.blocked || this.restoring || isCimulateRestoring() || isCimulateWidgetQuarantined()
            ? undefined
            : this.active;

    updateDesired(
        config: CimulateConfig,
        context: CimulateStorefrontContext,
        identity?: CimulateIdentitySnapshot
    ): void {
        if (this.restoring || isCimulateWidgetQuarantined()) return;
        this.config = config;
        try {
            this.observing = true;
            const session = observeCimulateContextSession(this.keys, context);
            this.observing = false;
            this.adoptDesired(session, identity);
        } catch {
            this.observing = false;
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
        }
    }

    private adoptDesired(session: CimulateContextSession, identity?: CimulateIdentitySnapshot): void {
        const changed = this.desired !== undefined && !this.sameSession(this.desired.session, session);
        this.desired = { session, identity };
        this.validateIdleResume();
        if (changed) {
            nextCimulateLinkGeneration();
            if (this.prepared && !this.engaged && !this.physical && !this.attempt && !this.loggingOut) {
                // Closed injection has not connected yet: reject the prior context before any remote resume.
                this.resumeCandidate = undefined;
                clearCimulateConversationStorage(this.keys);
            }
            this.setAvailability(true, true, this.engaged || this.physical !== undefined);
        } else if (!this.prepared) {
            setCimulateActionsBlocked(true);
        }
        this.reconcile();
    }

    private validateIdleResume(): void {
        const candidate = this.resumeCandidate;
        if (!candidate || this.engaged || this.physical || this.attempt || !this.desired) return;
        const current = readCimulateContextSession(this.keys);
        const shopperKey = buildCimulateShopperKey(this.desired.identity);
        if (
            shopperKey === candidate.shopperKey &&
            current?.conversation?.id === candidate.id &&
            this.sameSession(candidate.session, this.desired.session) &&
            this.sameSession(candidate.session, current) &&
            readCimulateConversationId(this.keys.conversationIdKey) === candidate.id
        )
            return;
        const token = readCimulateConversationToken(this.keys.conversationTokenKey);
        if (token) this.retired = { id: candidate.id, token };
        this.resumeCandidate = undefined;
        clearCimulateConversationStorage(this.keys);
    }

    /** Called immediately before the one SDK injection, never after initialization has begun. */
    prepare(): boolean {
        if (this.restoring || this.prepared || !this.desired || isCimulateWidgetQuarantined()) return false;
        const readyEvent = window.CimulateMessaging?.CIMULATE_WIDGET_READY_EVENT;
        if (typeof readyEvent !== 'string' || readyEvent.trim() === '') {
            this.fail('PRECHAT_EVENT_UNAVAILABLE');
            return false;
        }
        try {
            const session = readCimulateContextSession(this.keys);
            const id = readCimulateConversationId(this.keys.conversationIdKey);
            const token = readCimulateConversationToken(this.keys.conversationTokenKey);
            const shopperKey = buildCimulateShopperKey(this.desired.identity);
            if (
                session &&
                id &&
                token &&
                shopperKey &&
                this.sameSession(session, this.desired.session) &&
                session.conversation?.id === id &&
                session.conversation.shopperKey === shopperKey
            ) {
                this.resumeCandidate = { session, id, shopperKey, generation: nextCimulateLinkGeneration() };
            } else {
                clearCimulateConversationStorage(this.keys);
            }
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
            return false;
        }
        this.prepared = true;
        window.addEventListener(readyEvent, this.handleReady);
        window.addEventListener(CIMULATE_CONTEXT_OBSERVED_EVENT, this.handleObservedContext);
        document.addEventListener('click', this.handleLauncherClick, true);
        window.addEventListener('cimulate:ui-state-update', this.handleUiState);
        this.openRequested ||= hasPendingCimulateOpenIntent() || toWidgetBoolean(this.config.cc_isOpen) === true;
        if (this.openRequested) this.engage();
        return true;
    }

    didInject(): void {
        if (this.restoring) {
            invalidateCimulateRestoration();
            return;
        }
        this.injected = true;
        if (this.openRequested && !this.active && !this.attempt) this.engage();
    }

    engage(nativeOpen = false): void {
        if (this.restoring || isCimulateWidgetQuarantined()) return;
        this.openRequested = true;
        if (this.loggingOut) return;
        try {
            this.validateIdleResume();
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
            return;
        }
        if (
            this.active &&
            this.desired &&
            this.sameSession(this.active.session, this.desired.session) &&
            !this.loggingOut
        )
            return;
        this.engaged = true;
        this.setAvailability(true, false, true);
        if (!this.prepared) return;
        if (!this.confirmationDeadline) this.armConfirmation('STARTUP');
        if (!nativeOpen && this.injected && !this.attempt && !this.resetting) {
            try {
                window.CimulateMessaging?.eventHandlers?.components?.toggleWidgetOpen?.(true);
            } catch {
                this.fail('CONVERSATION_OPEN_FAILED');
            }
        }
    }

    private handleLauncherClick = (event: Event): void => {
        if (event.target instanceof Element && event.target.closest('.cim-widget-minimized-button')) this.engage(true);
    };

    private handleUiState = (event: Event): void => {
        if (this.restoring) return;
        const detail = (event as CustomEvent<{ property?: string; value?: unknown }>).detail;
        if (detail?.property === 'isOpen' && detail.value === false) this.openRequested = false;
        if (detail?.property === 'isOpen' && detail.value === true && !this.attempt) this.engage(true);
    };

    private handleObservedContext = (event: Event): void => {
        if (this.restoring || this.observing || isCimulateWidgetQuarantined()) return;
        if (
            (event as CustomEvent<{ conversationIdKey?: string }>).detail?.conversationIdKey !==
            this.keys.conversationIdKey
        )
            return;
        try {
            const session = readCimulateContextSession(this.keys);
            if (!session) {
                this.fail('CONTEXT_STORAGE_UNAVAILABLE');
                return;
            }
            this.adoptDesired(session, this.desired?.identity);
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
        }
    };

    private handleReady = (event: Event): void => {
        if (isCimulateWidgetQuarantined()) return;
        if (this.restoring) {
            // Returning alone would let the SDK create a conversation with its frozen prechat.
            event.preventDefault();
            invalidateCimulateRestoration();
            try {
                (event as CustomEvent<CimulatePrechatDetail>).detail?.abort?.();
            } catch {
                // The restoration gate remains closed until the host reloads.
            }
            return;
        }
        if (!this.desired) return;
        const detail = (event as CustomEvent<CimulatePrechatDetail>).detail;
        const reject = (): void => {
            event.preventDefault();
            try {
                detail?.abort?.();
            } catch {
                /* Host quarantine also covers unsupported abort implementations. */
            }
            this.fail('PRECHAT_FIELDS_UNAVAILABLE');
        };
        if (
            !event.cancelable ||
            typeof detail?.setHiddenPrechatFields !== 'function' ||
            typeof detail.abort !== 'function'
        ) {
            reject();
            return;
        }
        if (this.attempt) {
            // One creation owns its captured context until its SDK callback settles.
            event.preventDefault();
            try {
                detail.abort();
            } catch {
                this.fail('PRECHAT_FIELDS_UNAVAILABLE');
            }
            return;
        }
        this.engaged = true;
        this.loggingOut = false;
        this.setAvailability(true, false, true);
        try {
            const current = readCimulateContextSession(this.keys);
            if (!current) {
                reject();
                return;
            }
            if (!this.sameSession(this.desired.session, current)) this.adoptDesired(current, this.desired?.identity);
            const session = this.desired.session;
            const fields = buildCimulatePrechatFields(this.config, session.context, this.desired.identity);
            detail.setHiddenPrechatFields(fields);
            if (import.meta.env.DEV) {
                logger.info('Shopper Agent prechat', {
                    SiteId: session.context.siteId,
                    Locale: session.context.localeId,
                    Currency: session.context.currency,
                });
            }
            const resumeId = this.resumeCandidate?.id;
            this.resumeCandidate = undefined;
            this.attempt = {
                session,
                generation: nextCimulateLinkGeneration(),
                previousId: this.physical?.id ?? this.retired?.id ?? resumeId ?? current.retiredConversationId,
                excludedToken: this.physical?.token ?? this.retired?.token,
            };
            this.active = undefined;
            this.armConfirmation('CREATION');
        } catch {
            reject();
        }
    };

    /** SDK callback retained in the injected configuration across Window remounts. */
    onSessionUpdate = (update: CimulateSessionUpdate): void => {
        if (this.restoring) {
            invalidateCimulateRestoration();
            return;
        }
        if (isCimulateWidgetQuarantined() || !this.desired) return;
        if (update.reason === 'ended' || update.reason === 'reset') {
            if (this.resetting) return;
            if (this.loggingOut) {
                this.finishLogout();
                return;
            }
            if (this.physical && this.storageCleared()) this.completeEnd(update.reason === 'reset');
            return;
        }
        const id = update.snapshot?.conversationId;
        const storedId = readCimulateConversationId(this.keys.conversationIdKey);
        const token = readCimulateConversationToken(this.keys.conversationTokenKey);
        if (!id || id !== storedId || !token) return;
        let currentMetadata: CimulateContextSession | undefined;
        try {
            currentMetadata = readCimulateContextSession(this.keys);
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
            return;
        }
        const ownedContinuation =
            this.physical?.id === id &&
            currentMetadata?.conversation?.id === id &&
            this.sameSession(this.physical.session, this.desired.session) &&
            this.sameSession(this.physical.session, currentMetadata);
        if (
            update.reason === 'refreshed' ||
            (update.reason === 'resumed' && !this.resumeCandidate && !this.attempt && ownedContinuation)
        ) {
            // Refresh/reconnect can advance an established session's token, never establish ownership.
            if (ownedContinuation && this.physical) this.physical.token = token;
            return;
        }
        if (update.reason !== 'created' && update.reason !== 'resumed') return;
        let captured: CreationAttempt;
        if (update.reason === 'resumed') {
            const candidate = this.resumeCandidate;
            if (!candidate || candidate.id !== id || this.attempt) {
                this.fail('CONVERSATION_OWNERSHIP_UNKNOWN');
                return;
            }
            captured = candidate;
        } else {
            const attempt = this.attempt;
            if (!attempt) {
                if (this.physical?.id !== id) this.fail('CONVERSATION_OWNERSHIP_UNKNOWN');
                return;
            }
            if (id === attempt.previousId || token === attempt.excludedToken) return;
            captured = attempt;
        }
        this.cancelConfirmation();
        this.attempt = undefined;
        this.resumeCandidate = undefined;
        this.sdkInitialized = false;
        this.physical = {
            id,
            token,
            session: captured.session,
            generation: captured.generation,
            sequence: ++this.sequence,
            reason: update.reason,
        };
        const physical = this.physical;
        // The SDK sets its initialized latch only after this callback returns.
        this.settleTimer = setTimeout(() => {
            this.settleTimer = undefined;
            if (this.restoring) {
                invalidateCimulateRestoration();
                return;
            }
            if (isCimulateWidgetQuarantined() || this.physical !== physical) return;
            this.sdkInitialized = true;
            this.resetting = false;
            try {
                const current = readCimulateContextSession(this.keys);
                if (!current) {
                    this.fail('CONTEXT_STORAGE_UNAVAILABLE');
                    return;
                }
                if (!this.desired || !this.sameSession(this.desired.session, current))
                    this.adoptDesired(current, this.desired?.identity);
                if (this.desired && this.sameSession(physical.session, this.desired.session)) {
                    const shopperKey = update.reason === 'resumed' ? current.conversation?.shopperKey : undefined;
                    if (!rememberCimulateContextConversation(this.keys, physical.session, id, shopperKey)) {
                        this.fail('CONVERSATION_CONTEXT_MISMATCH');
                        return;
                    }
                    this.active = physical;
                    this.refreshAvailability();
                } else {
                    this.active = undefined;
                    this.reconcile();
                }
            } catch {
                this.fail('CONTEXT_STORAGE_UNAVAILABLE');
            }
        }, 0);
    };

    private reconcile(): void {
        if (this.restoring || isCimulateWidgetQuarantined() || !this.desired || !this.physical || this.loggingOut)
            return;
        if (this.sameSession(this.physical.session, this.desired.session)) {
            this.refreshAvailability();
            return;
        }
        this.active = undefined;
        this.setAvailability(true, false, true);
        if (this.attempt || this.resetting || !this.sdkInitialized) return;
        // A changed stored ID is foreign; never reset somebody else's resumed session.
        if (
            readCimulateConversationId(this.keys.conversationIdKey) !== this.physical.id ||
            readCimulateConversationToken(this.keys.conversationTokenKey) !== this.physical.token
        ) {
            this.fail('CONVERSATION_OWNERSHIP_UNKNOWN');
            return;
        }
        const reset = window.CimulateMessaging?.eventHandlers?.session?.resetConversation;
        if (typeof reset !== 'function') {
            this.fail('CONVERSATION_RESET_UNAVAILABLE');
            return;
        }
        this.resetting = true;
        this.cancelConfirmation();
        this.armConfirmation('RESET');
        try {
            void Promise.resolve(reset()).catch(() => this.fail('CONVERSATION_RESET_FAILED'));
        } catch {
            this.fail('CONVERSATION_RESET_FAILED');
        }
    }

    isActive(record: CimulateActiveConversation): boolean {
        if (this.getActive() !== record || !this.desired || !this.sameSession(record.session, this.desired.session))
            return false;
        if (
            readCimulateConversationId(this.keys.conversationIdKey) !== record.id ||
            readCimulateConversationToken(this.keys.conversationTokenKey) !== record.token
        ) {
            this.fail('CONVERSATION_OWNERSHIP_UNKNOWN');
            return false;
        }
        return true;
    }

    acknowledgeIdentity(
        identity: CimulateIdentitySnapshot | undefined,
        generation: number,
        expected = this.active
    ): void {
        if (!expected || !isCurrentCimulateLinkGeneration(generation) || !this.isActive(expected)) return;
        const shopperKey = buildCimulateShopperKey(identity);
        if (!shopperKey) return;
        try {
            rememberCimulateContextConversation(this.keys, expected.session, expected.id, shopperKey);
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
        }
    }

    beginLogout(): void {
        if (this.restoring) {
            invalidateCimulateRestoration();
            return;
        }
        this.loggingOut = true;
        this.openRequested = false;
        this.active = undefined;
        this.setAvailability(true, true, true);
        this.cancelConfirmation();
        this.armConfirmation('END');
    }

    /** Dispatch success is not completion: wait for cleared SDK state or its owned end callback. */
    finishLogout(): void {
        if (this.restoring || isCimulateWidgetQuarantined() || !this.loggingOut) return;
        if (this.storageCleared()) {
            this.completeEnd(false);
            return;
        }
        if (isCimulateWidgetQuarantined()) return;
        if (this.endPollTimer === undefined) {
            this.endPollTimer = setTimeout(() => {
                this.endPollTimer = undefined;
                this.finishLogout();
            }, 100);
        }
    }

    private storageCleared(): boolean {
        try {
            return [window.localStorage, window.sessionStorage].every((storage) =>
                [this.keys.conversationIdKey, this.keys.conversationTokenKey].every(
                    (key) => storage.getItem(key) === null
                )
            );
        } catch {
            this.fail('CONTEXT_STORAGE_UNAVAILABLE');
            return false;
        }
    }

    private completeEnd(replacementPending: boolean): void {
        const requested = this.loggingOut && this.openRequested;
        if (this.physical) this.retired = { id: this.physical.id, token: this.physical.token };
        this.physical = undefined;
        this.active = undefined;
        this.attempt = undefined;
        this.resumeCandidate = undefined;
        this.sdkInitialized = false;
        this.resetting = false;
        this.loggingOut = false;
        this.engaged = replacementPending;
        this.openRequested = requested;
        this.cancelConfirmation();
        if (this.endPollTimer !== undefined) clearTimeout(this.endPollTimer);
        this.endPollTimer = undefined;
        nextCimulateLinkGeneration();
        this.setAvailability(true, !requested, replacementPending);
        if (replacementPending) this.armConfirmation('RESET');
        else if (requested) setTimeout(() => this.engage(), 0);
    }

    fail(code: string): void {
        if (this.restoring) {
            invalidateCimulateRestoration();
            return;
        }
        logger.error('Cimulate context session unavailable', { code });
        quarantineCimulateWidget();
    }

    private suspendForRestoration(): boolean {
        this.restoring = true;
        const stable =
            !this.attempt &&
            !this.resetting &&
            !this.loggingOut &&
            this.settleTimer === undefined &&
            this.endPollTimer === undefined &&
            this.confirmationDeadline === undefined &&
            (!this.prepared || this.injected) &&
            ((!this.engaged && !this.openRequested) ||
                (this.physical !== undefined && this.active === this.physical && this.sdkInitialized));
        this.cancelConfirmation();
        if (this.settleTimer !== undefined) clearTimeout(this.settleTimer);
        this.settleTimer = undefined;
        if (this.endPollTimer !== undefined) clearTimeout(this.endPollTimer);
        this.endPollTimer = undefined;
        this.setAvailability(true, true, true);
        try {
            this.restorationSnapshot = {
                metadata: JSON.stringify(readCimulateContextSession(this.keys)),
                id: readCimulateConversationId(this.keys.conversationIdKey),
                token: readCimulateConversationToken(this.keys.conversationTokenKey),
                storage: this.readRestorationStorage(),
                sdk: window.CimulateMessaging,
            };
            return stable && this.validateRestoration();
        } catch {
            return false;
        }
    }

    private validateRestoration(): boolean {
        const snapshot = this.restorationSnapshot;
        if (!this.restoring || !snapshot) return false;
        try {
            const metadata = readCimulateContextSession(this.keys);
            if (
                snapshot.sdk !== window.CimulateMessaging ||
                snapshot.metadata !== JSON.stringify(metadata) ||
                snapshot.storage !== this.readRestorationStorage() ||
                snapshot.id !== readCimulateConversationId(this.keys.conversationIdKey) ||
                snapshot.token !== readCimulateConversationToken(this.keys.conversationTokenKey)
            )
                return false;
            if (!this.physical) return !this.engaged;
            return (
                this.active === this.physical &&
                this.sdkInitialized &&
                this.desired !== undefined &&
                metadata !== undefined &&
                this.sameSession(this.physical.session, this.desired.session) &&
                this.sameSession(this.physical.session, metadata) &&
                metadata.conversation?.id === this.physical.id &&
                snapshot.id === this.physical.id &&
                snapshot.token === this.physical.token
            );
        } catch {
            return false;
        }
    }

    private readRestorationStorage(): string {
        // Both SDK copies must be unchanged and readable; the normal readers tolerate unavailable stores.
        return JSON.stringify(
            [window.localStorage, window.sessionStorage].map((storage) => [
                storage.getItem(this.keys.conversationIdKey),
                storage.getItem(this.keys.conversationTokenKey),
            ])
        );
    }

    private sameSession(a: CimulateContextSession, b: CimulateContextSession): boolean {
        return a.revision === b.revision && buildCimulateContextKey(a.context) === buildCimulateContextKey(b.context);
    }

    private armConfirmation(phase: ConfirmationPhase): void {
        if (this.restoring) return;
        const previous = this.confirmationDeadline;
        // Repeated open/UI events cannot renew an in-flight operation's deadline.
        if (previous?.phase === phase) return;
        const now = Date.now();
        const overallDeadline =
            previous?.overallDeadline ??
            now +
                (phase === 'STARTUP'
                    ? CONFIRMATION_TIMEOUTS.STARTUP + CONFIRMATION_TIMEOUTS.CREATION
                    : CONFIRMATION_TIMEOUTS[phase]);
        const overallPhase = previous?.overallPhase ?? phase;
        const deadline = Math.min(now + CONFIRMATION_TIMEOUTS[phase], overallDeadline);
        this.confirmationDeadline = { phase, overallPhase, overallDeadline };
        if (this.confirmationTimer !== undefined) clearTimeout(this.confirmationTimer);
        this.confirmationTimer = setTimeout(
            () => {
                const timedOutPhase = deadline === overallDeadline ? overallPhase : phase;
                this.fail(`CONVERSATION_${timedOutPhase}_TIMEOUT`);
            },
            Math.max(0, deadline - now)
        );
    }

    private cancelConfirmation(): void {
        if (this.confirmationTimer !== undefined) clearTimeout(this.confirmationTimer);
        this.confirmationTimer = undefined;
        this.confirmationDeadline = undefined;
    }

    private refreshAvailability(): void {
        if (this.restoring || isCimulateWidgetQuarantined()) {
            this.setAvailability(true, false, true);
            return;
        }
        const available =
            this.active &&
            this.desired &&
            this.sameSession(this.active.session, this.desired.session) &&
            this.listeners.size > 0;
        this.setAvailability(!available, false, !available && this.engaged);
        if (available && !isCimulateWidgetQuarantined()) flushPendingCimulateActions();
    }

    private setAvailability(blocked: boolean, discard: boolean, hidden: boolean): void {
        setCimulateActionsBlocked(blocked, discard);
        const wasHidden = this.hidden;
        const changed = this.blocked !== blocked || wasHidden !== hidden;
        this.blocked = blocked;
        this.hidden = hidden;
        if (typeof document !== 'undefined') {
            if (hidden) {
                if (!document.querySelector('[data-cimulate-context-pending]')) {
                    const style = document.createElement('style');
                    style.setAttribute('data-cimulate-context-pending', '');
                    style.textContent = '.commerce-client-shopper-agent { display: none !important; }';
                    document.head.appendChild(style);
                }
                if (!wasHidden) {
                    const selector = '.commerce-client-shopper-agent';
                    const markPortal = (portal: Element): void => {
                        if (!portal.hasAttribute('inert')) {
                            portal.setAttribute('inert', '');
                            this.inertPortals.add(portal);
                        }
                    };
                    // Discover existing portals once; later mutations only inspect the inserted subtrees.
                    for (const portal of document.querySelectorAll(selector)) markPortal(portal);
                    if (!isCimulateWidgetQuarantined()) {
                        this.portalObserver ??= new MutationObserver((records) => {
                            for (const record of records) {
                                for (const node of record.addedNodes) {
                                    if (!(node instanceof Element) || !node.isConnected) continue;
                                    if (node.matches(selector)) markPortal(node);
                                    for (const portal of node.querySelectorAll(selector)) markPortal(portal);
                                }
                            }
                        });
                        this.portalObserver.observe(document.body, { childList: true, subtree: true });
                    }
                }
                if (isCimulateWidgetQuarantined()) this.portalObserver?.disconnect();
            } else {
                document.querySelector('[data-cimulate-context-pending]')?.remove();
                this.portalObserver?.disconnect();
                for (const portal of this.inertPortals) portal.removeAttribute('inert');
                this.inertPortals.clear();
            }
        }
        if (changed) {
            this.version += 1;
            for (const notify of this.listeners) notify();
        }
    }
}

let controller: CimulateSessionController | undefined;

export function getCimulateSessionController(config: CimulateConfig): CimulateSessionController {
    controller ??= new CimulateSessionController(config);
    return controller;
}
