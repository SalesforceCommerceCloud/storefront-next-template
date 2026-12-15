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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import {
    createContext,
    lazy,
    Suspense,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useCallback,
    useState,
    useMemo,
    type PropsWithChildren,
} from 'react';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useTranslation } from 'react-i18next';
import type { StoreChangeChoice, StoreChangeInspection } from '@/extensions/store-locator/lib/store-change';

import { Link } from '@/components/link';
import { routes, resourceRoutes } from '@/route-paths';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { buildUrl, isExcludedRoute, useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useAuth } from '@/providers/auth';
import { withStoreChangeQuery } from '@/extensions/store-locator/lib/store-change-recovery-path';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { useStoreLocator, useStoreLocatorApi } from '@/extensions/store-locator/providers/store-locator';
import {
    SELECTED_STORE_FETCHER_KEY,
    type SelectedStoreInfo,
} from '@/extensions/store-locator/stores/store-locator-store';
import {
    createSelectionCoordinator,
    type SelectionResult,
} from '@/extensions/store-locator/stores/selection-coordinator';

const BasketPaymentRemoval = lazy(() => import('@/components/checkout/basket-payment-removal'));

const PaymentResetConfirmation = lazy(() =>
    import('@/components/confirmation-dialog').then((module) => ({ default: module.ConfirmationDialog }))
);

const SelectionContext = createContext<{
    select: (store: SelectedStoreInfo | null) => void;
    retry: () => void;
    recover: (choice: StoreChangeChoice) => void;
    confirmedChangesEnabled: boolean;
    registerFeedback: () => () => void;
} | null>(null);

/** Only mounted for an explicit radio choice after an uncertain write. */
function ReadSelectionRecovery({ onResult }: { onResult: (result?: StoreChangeInspection) => void }) {
    const config = useConfig();
    const { site, locale, currency } = useSite();
    const authVersion = useAuth()?.authContextVersion;
    const scope = JSON.stringify([site?.id, locale?.id, currency, authVersion]);
    const originalScope = useRef(scope);
    const delivered = useRef(false);
    const { load, reset, state, data } = useFetcher<StoreChangeInspection>();
    const [settled, setSettled] = useState(false);
    const url = buildUrl({
        to: resourceRoutes.storeChangeStatus,
        urlConfig: isExcludedRoute(resourceRoutes.storeChangeStatus, config.url)
            ? { ...config.url, prefix: undefined }
            : config.url,
        params: { siteId: site?.id, localeId: locale?.id },
    });
    useEffect(() => {
        if (originalScope.current !== scope) return;
        let active = true;
        const finish = () => {
            if (active) setSettled(true);
        };
        void load(withStoreChangeQuery(withStoreChangeQuery(url, 'view', 'current'), 'choices', '1')).then(
            finish,
            finish
        );
        return () => {
            active = false;
            reset();
        };
    }, [load, reset, url, scope]);
    useEffect(() => {
        if (delivered.current) return;
        if (scope !== originalScope.current) {
            delivered.current = true;
            onResult();
        } else if (settled && state === 'idle') {
            delivered.current = true;
            onResult(data);
        }
    }, [settled, state, data, scope, onResult]);
    return null;
}

/** Always mounted inside StoreLocatorProvider. Owns preference persistence only. */
export default function StoreSelectionCoordinator({
    children,
    confirmedChangesEnabled = false,
    preserveContextForPickupChoices = false,
}: PropsWithChildren<{ confirmedChangesEnabled?: boolean; preserveContextForPickupChoices?: boolean }>) {
    const { t } = useTranslation('extStoreLocator');
    const { addToast } = useToast();
    const [paymentConfirmation, setPaymentConfirmation] = useState<{
        version: string;
        requestId: number;
        storeName: string;
        scope: string | undefined;
        generation: number;
    } | null>(null);
    const store = useStoreLocatorApi();
    const generation = useStoreLocator((state) => state.generation);
    const scope = useStoreLocator((state) => state.identityScope);
    const session = useStoreLocator((state) => state.session);
    const isOpen = useStoreLocator((state) => state.isOpen);
    const selectionRevision = useStoreLocator((state) => state.selectionRevision);
    type RecoveryRequest = {
        initial: boolean;
        id: string;
        choice: SelectedStoreInfo;
        scope: typeof scope;
        generation: number;
        session: number;
        revision: number;
        open: boolean;
    };
    const [inspection, setInspection] = useState<RecoveryRequest | null>(null);
    const inspectionRef = useRef<RecoveryRequest | null>(null);
    const [instance] = useState(() => crypto.randomUUID());
    const coordinator = useRef<ReturnType<typeof createSelectionCoordinator> | null>(null);
    // Currency changes can enable this workflow without unmounting the provider.
    const policyKey = JSON.stringify([confirmedChangesEnabled, preserveContextForPickupChoices]);
    const coordinatorPolicy = useRef(policyKey);
    if (!coordinator.current || coordinatorPolicy.current !== policyKey) {
        coordinator.current = createSelectionCoordinator(store, {
            confirmedChangesEnabled,
            preserveContextForPickupChoices,
        });
        coordinatorPolicy.current = policyKey;
    }
    const preferenceKey = `${SELECTED_STORE_FETCHER_KEY}:${instance}:${scope}:${generation}:${policyKey}`;
    const fetcher = useFetcher<SelectionResult>({ key: preferenceKey });
    type Transport = {
        scope: typeof scope;
        generation: number;
        preferenceKey: string;
        preference: typeof fetcher;
    };
    const fetchers = useRef<Transport | null>(null);
    const queued = useRef<{ scope: typeof scope; generation: number; dispatch: (transport: Transport) => void }[]>([]);
    const operation = useRef<{
        id: number;
        generation: number;
        scope: typeof scope;
        key: string | null;
        previous: unknown;
        started: boolean;
        settled: boolean;
        awaitsSettlement: boolean;
    } | null>(null);
    const [settlement, notifySettlement] = useState(0);
    useLayoutEffect(
        () =>
            store.subscribe(() => {
                const liveGeneration = store.getState().generation;
                coordinator.current?.invalidate();
                if (operation.current?.generation !== liveGeneration) operation.current = null;
                queued.current = queued.current.filter(
                    (entry) => entry.generation === liveGeneration && entry.scope === store.getState().identityScope
                );
            }),
        [store]
    );
    const [feedbackHosts, setFeedbackHosts] = useState(0);
    const registerFeedback = useCallback(() => {
        setFeedbackHosts((count) => count + 1);
        return () => setFeedbackHosts((count) => count - 1);
    }, []);

    // Descendant layout effects run before ours. Queue their new-scope intents until
    // useFetcher has committed that scope's transport; never publish transports in render.
    const dispatch = useCallback(
        (entry: (typeof queued.current)[number]) => {
            const live = store.getState();
            if (entry.generation !== live.generation || entry.scope !== live.identityScope) return;
            const transport = fetchers.current;
            if (transport?.generation === entry.generation && transport.scope === entry.scope)
                entry.dispatch(transport);
            else queued.current.push(entry);
        },
        [store]
    );
    useLayoutEffect(() => {
        fetchers.current = { scope, generation, preferenceKey, preference: fetcher };
        const waiting = queued.current;
        queued.current = [];
        for (const entry of waiting) dispatch(entry);
    });

    const submit = useCallback(
        (next: ReturnType<ReturnType<typeof createSelectionCoordinator>['begin']> | undefined) => {
            if (!next) return;
            const active = {
                id: next.id,
                generation: next.generation,
                scope: store.getState().identityScope,
                key: null as string | null,
                previous: undefined as unknown,
                started: false,
                settled: false,
                awaitsSettlement: false,
            };
            operation.current = active;
            const owns = () =>
                operation.current === active &&
                active.generation === store.getState().generation &&
                active.scope === store.getState().identityScope;
            const failed = () => {
                if (!owns()) return;
                operation.current = null;
                coordinator.current?.complete(next.id);
            };
            dispatch({
                scope: active.scope,
                generation: active.generation,
                dispatch: (transport) => {
                    if (!owns()) return;
                    active.key = transport.preferenceKey;
                    active.previous = transport.preference.data;
                    try {
                        const submission = transport.preference.submit(next.formData, {
                            method: 'POST',
                            action: resourceRoutes.setSelectedStore,
                        });
                        active.awaitsSettlement = submission !== undefined;
                        if (submission !== undefined)
                            void submission.then(() => {
                                if (!owns()) return;
                                active.settled = true;
                                notifySettlement((count) => count + 1);
                            }, failed);
                    } catch {
                        failed();
                    }
                },
            });
        },
        [store, dispatch]
    );
    const ownsInspection = useCallback(
        (request: RecoveryRequest) => {
            const live = store.getState();
            return (
                live.generation === request.generation &&
                live.identityScope === request.scope &&
                live.session === request.session &&
                live.selectionRevision === request.revision &&
                live.isOpen === request.open &&
                (request.initial ? !live.unverifiedStoreChange : !!live.unverifiedStoreChange)
            );
        },
        [store]
    );
    useLayoutEffect(() => {
        const request = inspectionRef.current;
        if (!request || ownsInspection(request)) return;
        inspectionRef.current = null;
        setInspection(null);
        const live = store.getState();
        if (
            live.generation === request.generation &&
            live.identityScope === request.scope &&
            live.selectionRevision === request.revision
        )
            store.setState({ selectionPending: false, selectionError: request.initial ? null : 'outcome_unknown' });
    }, [generation, scope, session, isOpen, selectionRevision, ownsInspection, store]);
    const select = useCallback(
        (info: SelectedStoreInfo | null) => {
            const live = store.getState();
            if (live.selectionPending) return;
            setPaymentConfirmation(null);
            if (confirmedChangesEnabled && (live.unverifiedStoreChange || !live.contextRevision)) {
                if (!info || inspectionRef.current) return;
                const request: RecoveryRequest = {
                    initial: !live.unverifiedStoreChange,
                    id: crypto.randomUUID(),
                    choice: info,
                    scope: live.identityScope,
                    generation: live.generation,
                    session: live.session,
                    revision: live.selectionRevision + 1,
                    open: live.isOpen,
                };
                inspectionRef.current = request;
                store.setState({
                    selectionPending: true,
                    selectionError: null,
                    selectionIntent: 'reconcile',
                    selectionRevision: request.revision,
                    selectionTarget: {
                        storeId: info.id,
                        fulfillmentMode: info.fulfillmentMode,
                        generation: live.generation,
                        session: live.session,
                    },
                });
                setInspection(request);
                return;
            }
            submit(coordinator.current?.begin(info?.id ?? null, generation, undefined, info?.fulfillmentMode));
        },
        [generation, submit, store, confirmedChangesEnabled]
    );
    const finishInspection = useCallback(
        (request: RecoveryRequest, result?: StoreChangeInspection) => {
            if (inspectionRef.current !== request) return;
            inspectionRef.current = null;
            setInspection(null);
            if (!ownsInspection(request)) {
                const live = store.getState();
                if (
                    live.generation === request.generation &&
                    live.identityScope === request.scope &&
                    live.selectionRevision === request.revision &&
                    live.unverifiedStoreChange
                )
                    store.setState({ selectionPending: false, selectionError: 'outcome_unknown' });
                return;
            }
            const choices = result?.status === 'observed' ? result.choices : undefined;
            const mode = request.choice.fulfillmentMode;
            if (
                choices?.expectedRevision &&
                (mode === 'pickup' || mode === 'delivery') &&
                choices.stores.some((candidate) => candidate.id === request.choice.id) &&
                choices.modes.includes(mode)
            ) {
                const next = request.initial
                    ? coordinator.current?.begin(
                          request.choice.id,
                          request.generation,
                          undefined,
                          mode,
                          choices.expectedRevision
                      )
                    : coordinator.current?.recover(
                          {
                              storeId: request.choice.id,
                              fulfillmentMode: mode,
                              expectedRevision: choices.expectedRevision,
                          },
                          request.generation
                      );
                if (next) {
                    submit(next);
                    return;
                }
            }
            if (request.initial && result?.status === 'observed' && result.lineCount === 0 && !choices) {
                submit(coordinator.current?.begin(request.choice.id, request.generation, undefined, mode));
                return;
            }
            store.setState({ selectionPending: false, selectionError: 'outcome_unknown' });
            // A fresh document re-establishes an emptied basket without replaying the uncertain write.
            if (result?.status === 'observed' && result.lineCount === 0 && !choices) window.location.reload();
        },
        [ownsInspection, store, submit]
    );
    const retry = useCallback(() => submit(coordinator.current?.retry(generation)), [generation, submit]);
    const recover = useCallback(
        (choice: StoreChangeChoice) => {
            setPaymentConfirmation(null);
            submit(coordinator.current?.recover(choice, generation));
        },
        [generation, submit]
    );

    // Route prices and this fetcher's result commit together. Settle the existing selection
    // before paint. Independently reloaded resource consumers must hide their retained data while loading.
    useLayoutEffect(() => {
        const active = operation.current;
        if (
            !active ||
            active.key !== preferenceKey ||
            active.generation !== store.getState().generation ||
            active.scope !== store.getState().identityScope
        )
            return;
        if (fetcher.state !== 'idle') active.started = true;
        if (fetcher.state !== 'idle') return;
        const fresh = fetcher.data !== active.previous && fetcher.data !== undefined;
        // An idle render can precede the action-data commit. A promise-backed submission
        // must settle before missing data can establish an unknown outcome.
        if (!fresh && !active.settled && (!active.started || active.awaitsSettlement)) return;
        operation.current = null;
        coordinator.current?.complete(active.id, fresh ? fetcher.data : undefined);
        if (fresh && fetcher.data?.code === 'STORE_CHANGE_PAYMENT_RESET_REQUIRED' && fetcher.data.paymentReset) {
            setPaymentConfirmation({
                ...fetcher.data.paymentReset,
                requestId: active.id,
                scope: active.scope,
                generation: active.generation,
            });
        }
        if (
            fresh &&
            fetcher.data?.storeChange?.status === 'completed' &&
            store.getState().completedChange?.result === fetcher.data.storeChange &&
            fetcher.data.storeChange.paymentReset
        ) {
            addToast(t('storeLocator.selection.paymentResetDone'), 'info', 10000);
        }
        if (
            fresh &&
            fetcher.data?.storeChange?.status === 'completed' &&
            store.getState().completedChange?.result === fetcher.data.storeChange &&
            fetcher.data.storeChange.removedBonusNames?.length
        )
            addToast(
                t('storeLocator.selection.bonusRemoved', {
                    items: fetcher.data.storeChange.removedBonusNames.join(', '),
                }),
                'info',
                10000
            );
    }, [fetcher.data, fetcher.state, preferenceKey, store, settlement, addToast, t]);

    const actions = useMemo(
        () => ({ select, retry, recover, confirmedChangesEnabled, registerFeedback }),
        [select, retry, recover, confirmedChangesEnabled, registerFeedback]
    );
    return (
        <SelectionContext.Provider value={actions}>
            {children}
            <StoreChangeAnnouncement />
            {inspection && (
                <ReadSelectionRecovery
                    key={inspection.id}
                    onResult={(result) => finishInspection(inspection, result)}
                />
            )}
            {paymentConfirmation && (
                <Suspense fallback={null}>
                    <PaymentResetConfirmation
                        className="sm:max-w-xl [&_button]:h-auto [&_button]:min-h-9 [&_button]:whitespace-normal"
                        open={
                            !!paymentConfirmation &&
                            paymentConfirmation.scope === scope &&
                            paymentConfirmation.generation === generation
                        }
                        onOpenChange={(open) => {
                            if (!open) {
                                setPaymentConfirmation(null);
                                coordinator.current?.cancelPaymentReset();
                            }
                        }}
                        title={t('storeLocator.selection.paymentResetTitle', { store: paymentConfirmation?.storeName })}
                        description={t('storeLocator.selection.paymentResetDescription')}
                        cancelButtonText={t('storeLocator.selection.paymentResetCancel')}
                        confirmButtonText={t('storeLocator.selection.paymentResetConfirm')}
                        onCancel={() => {
                            setPaymentConfirmation(null);
                            coordinator.current?.cancelPaymentReset();
                        }}
                        onConfirm={() => {
                            const confirmation = paymentConfirmation;
                            if (!confirmation || confirmation.scope !== scope || confirmation.generation !== generation)
                                return;
                            setPaymentConfirmation(null);
                            submit(
                                coordinator.current?.confirmPaymentReset(
                                    confirmation.version,
                                    generation,
                                    confirmation.requestId
                                )
                            );
                        }}
                    />
                </Suspense>
            )}
            {!isOpen && feedbackHosts === 0 && <SelectionFeedback retry={retry} />}
        </SelectionContext.Provider>
    );
}

// oxlint-disable-next-line react-refresh/only-export-components
export function useStoreSelectionFeedbackHost() {
    const context = useContext(SelectionContext);
    const registerFeedback = context?.registerFeedback;
    useEffect(() => registerFeedback?.(), [registerFeedback]);
}

export function SelectionFeedback({ retry }: { retry: () => void }) {
    const { t } = useTranslation(['extStoreLocator', 'account', 'routeError']);
    const store = useStoreLocatorApi();
    const generation = useStoreLocator((state) => state.generation);
    const revision = useStoreLocator((state) => state.selectionRevision);
    const authVersion = useAuth()?.authContextVersion;
    const [paymentRemovalRetained, setPaymentRemovalRetained] = useState(false);
    const selectionPending = useStoreLocator((state) => state.selectionPending);
    const selectionIntent = useStoreLocator((state) => state.selectionIntent);
    const selectionError = useStoreLocator((state) => state.selectionError);
    const close = useStoreLocator((state) => state.close);
    useEffect(() => {
        if (selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED') setPaymentRemovalRetained(true);
        else if (selectionPending) setPaymentRemovalRetained(false);
    }, [selectionError, selectionPending]);
    // begin() clears the error synchronously. Keep the Retry control mounted (and focusable) for the
    // retry's duration so keyboard focus is not dropped to the body if the retry fails again.
    const [retryRetained, setRetryRetained] = useState(false);
    useEffect(() => {
        if (selectionError) setRetryRetained(true);
        else if (!selectionPending) setRetryRetained(false);
    }, [selectionError, selectionPending]);
    const unverifiedOperation = useStoreLocator((state) => state.unverifiedStoreChange);
    const selectionActions = useContext(SelectionContext);
    const confirmedChangesEnabled = selectionActions?.confirmedChangesEnabled;
    const confirmationRequired = selectionError === 'STORE_CHANGE_CONFIRMATION_REQUIRED';
    const showRetry =
        !confirmedChangesEnabled &&
        !unverifiedOperation &&
        !confirmationRequired &&
        (!!selectionError || (selectionPending && retryRetained));
    return (
        <div className="text-center">
            <p aria-live="polite" data-store-selection-status aria-atomic="true">
                {selectionPending &&
                    t(
                        selectionIntent === 'reconcile'
                            ? 'storeLocator.selection.checking'
                            : selectionIntent === 'clear'
                              ? 'storeLocator.selection.clearing'
                              : 'storeLocator.selection.saving'
                    )}
            </p>
            {selectionError && !(confirmedChangesEnabled && unverifiedOperation) && (
                <p role="alert">
                    {t(
                        confirmationRequired
                            ? 'routeError:commerceContext.confirmationMessage'
                            : selectionError === 'outcome_unknown'
                              ? 'storeLocator.selection.unknown'
                              : selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED'
                                ? 'storeLocator.selection.paymentBlocked'
                                : selectionError === 'STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS'
                                  ? 'storeLocator.selection.multipleDeliveryGroups'
                                  : selectionError === 'PREFERRED_STORE_PERSISTENCE_FAILED'
                                    ? 'account:storePreferences.preferredStore.accountDefaultError'
                                    : 'storeLocator.selection.error'
                    )}
                </p>
            )}
            {confirmedChangesEnabled && unverifiedOperation && !selectionPending && (
                <p role="alert">
                    {t(
                        selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED'
                            ? 'storeLocator.selection.paymentBlocked'
                            : 'storeLocator.recovery.retryMessage'
                    )}
                </p>
            )}
            {!selectionPending &&
                (selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED' ||
                    selectionError === 'STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS') && (
                    <Link
                        to={routes.checkout}
                        onClick={() => close()}
                        className="text-primary underline underline-offset-4">
                        {t('storeLocator.selection.returnToCheckout')}
                    </Link>
                )}
            {(selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED' || paymentRemovalRetained) && (
                <Suspense fallback={null}>
                    <BasketPaymentRemoval
                        key={`${authVersion}:${generation}:${revision}`}
                        onRemoved={() => {
                            const current = store.getState();
                            if (
                                current.generation === generation &&
                                current.selectionRevision === revision &&
                                current.selectionError === 'STORE_CHANGE_PAYMENT_BLOCKED'
                            )
                                store.setState({ selectionError: null });
                        }}
                    />
                </Suspense>
            )}
            {showRetry && (
                <Button
                    type="button"
                    variant="outline"
                    aria-disabled={selectionPending}
                    onClick={selectionPending ? undefined : retry}>
                    {t('storeLocator.selection.retry')}
                </Button>
            )}
        </div>
    );
}

// oxlint-disable-next-line react-refresh/only-export-components
export function useStoreSelection() {
    const value = useContext(SelectionContext);
    const store = useStoreLocatorApi();
    const generation = useStoreLocator((state) => state.generation);
    const session = useStoreLocator((state) => state.session);
    const select = useCallback(
        (info: SelectedStoreInfo | null) => {
            const live = store.getState();
            if (live.generation === generation && live.session === session) value?.select(info);
        },
        [generation, session, store, value]
    );
    const retry = useCallback(() => {
        const live = store.getState();
        if (live.generation === generation && live.session === session) value?.retry();
    }, [generation, session, store, value]);
    if (!value) throw new Error('useStoreSelection must be used within StoreLocatorProvider');
    return { select, retry, confirmedChangesEnabled: value.confirmedChangesEnabled };
}

/** A completion is announced only from the operation owner's verified publication. */
export function StoreChangeAnnouncement() {
    const completed = useStoreLocator((state) => state.completedChange);
    const revision = useStoreLocator((state) => state.selectionRevision);
    const pending = useStoreLocator((state) => state.selectionPending);
    const selected = useStoreLocator((state) => state.selectedStoreInfo);
    const { t } = useTranslation('extStoreLocator');
    return (
        <div className="sr-only">
            {!pending && completed?.revision === revision && (
                <p role="status">
                    {t('storeLocator.selection.completed', { store: selected?.name ?? selected?.id ?? '' })}
                    {completed.result.cartAssessment && !completed.result.cartAssessment.inventoryReady && (
                        <span>
                            {` ${t(
                                completed.result.cartAssessment.status === 'unverified'
                                    ? 'storeLocator.cartReview.unverified'
                                    : 'storeLocator.cartReview.attention',
                                {
                                    count: completed.result.cartAssessment.lines.filter(
                                        (line) => line.status !== 'available'
                                    ).length,
                                    store: selected?.name ?? selected?.id ?? '',
                                }
                            )}`}
                        </span>
                    )}
                </p>
            )}
        </div>
    );
}
