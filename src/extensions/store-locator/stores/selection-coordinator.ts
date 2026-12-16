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
    isMatchingCompletedChange,
    type StoreChangePublication,
} from '@/extensions/store-locator/lib/completed-change';
import type { StoreChangeChoice } from '@/extensions/store-locator/lib/store-change';
import type { FulfillmentMode } from '@/extensions/store-locator/lib/store-entry';
import { hasSettledStoreSelection, type StoreSelectionEffects } from '@/extensions/store-locator/lib/selection-effects';
import type { PublicShoppingContext } from '@/extensions/store-locator/lib/public-selection';
import type { StoreApi, StoreLocatorStore, SelectedStoreInfo } from './store-locator-store';

export type SelectionResult = {
    success?: boolean;
    pickupChoice?: SelectedStoreInfo;
    selectedStoreInfo?: SelectedStoreInfo | null;
    error?: string;
    code?: string;
    paymentReset?: { version: string; storeName: string };
    outcome?: 'unknown';
    effects?: StoreSelectionEffects;
    storeChange?: StoreChangePublication;
    shoppingContext?: PublicShoppingContext | null;
    revalidateTags?: string[];
};
type Operation = {
    id: number;
    generation: number;
    session: number;
    storeId: string | null;
    fulfillmentMode?: FulfillmentMode;
    owner: string | null;
    formData: FormData;
    unknown: boolean;
    operationId?: string;
    recoveryRevision?: string;
};

/** One serialized operation per provider; modal and initiating subtree lifetimes are irrelevant. */
export function createSelectionCoordinator(
    store: StoreApi<StoreLocatorStore>,
    options: { confirmedChangesEnabled?: boolean; preserveContextForPickupChoices?: boolean } = {}
) {
    let sequence = 0;
    let pending: Operation | null = null;
    let failed: Operation | null = null;
    const invalidate = () => {
        const generation = store.getState().generation;
        if (pending?.generation !== generation) pending = null;
        if (failed?.generation !== generation) failed = null;
    };
    const clearStaleFailure = () => {
        if (failed && failed.session !== store.getState().session) {
            if (failed.unknown) failed.owner = null;
            else failed = null;
        }
    };
    const begin = (
        storeId: string | null,
        generation: number,
        retry?: Operation,
        fulfillmentMode?: FulfillmentMode,
        observedRevision?: string
    ): Operation | null => {
        invalidate();
        const state = store.getState();
        clearStaleFailure();
        if (retry && retry.generation !== state.generation) return null;
        const recoveryRevision = observedRevision ?? retry?.recoveryRevision;
        if (pending || (state.unverifiedStoreChange && !recoveryRevision) || state.generation !== generation)
            return null;
        if (failed?.unknown && !retry && !recoveryRevision) return null;
        // A new recovery choice never resumes the caller/add intent from the uncertain operation.
        const owner = state.unverifiedStoreChange
            ? null
            : retry
              ? retry.owner
              : state.isOpen
                ? state.chooserOwner
                : null;
        const formData = new FormData();
        const pickupChoice =
            options.preserveContextForPickupChoices &&
            !options.confirmedChangesEnabled &&
            storeId !== null &&
            owner?.startsWith('["pickup",');
        formData.set(
            'intent',
            pickupChoice ? 'choose-pickup' : retry?.unknown ? 'reconcile' : storeId === null ? 'clear' : 'set'
        );
        if (storeId !== null && !retry?.unknown) formData.set('storeId', storeId);
        const mode = retry?.fulfillmentMode ?? fulfillmentMode;
        if (mode && !retry?.unknown && !pickupChoice) formData.set('fulfillmentMode', mode);
        const operationId =
            options.confirmedChangesEnabled && storeId !== null
                ? (retry?.operationId ?? crypto.randomUUID())
                : undefined;
        if (operationId) formData.set('operationId', operationId);
        const expectedRevision = recoveryRevision ?? state.contextRevision;
        if (operationId && expectedRevision) formData.set('expectedRevision', expectedRevision);
        pending = {
            id: ++sequence,
            generation,
            session: retry?.session ?? state.session,
            storeId,
            fulfillmentMode: mode,
            owner,
            formData,
            unknown: retry?.unknown ?? false,
            operationId,
            recoveryRevision,
        };
        failed = null;
        store.setState({
            selectionPending: true,
            selectionTarget: { storeId, fulfillmentMode: mode, generation, session: pending.session },
            selectionIntent: retry?.unknown ? 'reconcile' : storeId === null ? 'clear' : 'set',
            selectionError: null,
            confirmedSelection: null,
            selectionRevision: state.selectionRevision + (pickupChoice ? 0 : 1),
        });
        return pending;
    };
    const coordinator = {
        begin,
        recover: (choice: StoreChangeChoice, generation: number) => {
            if (
                !options.confirmedChangesEnabled ||
                !store.getState().unverifiedStoreChange ||
                !choice.storeId ||
                !choice.expectedRevision ||
                choice.expectedRevision.length > 256 ||
                !['pickup', 'delivery'].includes(choice.fulfillmentMode)
            )
                return null;
            return begin(choice.storeId, generation, undefined, choice.fulfillmentMode, choice.expectedRevision);
        },
        invalidate,
        cancelPaymentReset: () => {
            if (pending) return;
            failed = null;
            store.setState({
                selectionPending: false,
                selectionError: store.getState().unverifiedStoreChange ? 'outcome_unknown' : null,
                selectionTarget: store.getState().unverifiedStoreChange ? store.getState().selectionTarget : undefined,
            });
        },
        confirmPaymentReset: (version: string, generation: number, requestId: number) => {
            if (!failed || failed.id !== requestId || failed.unknown || failed.session !== store.getState().session)
                return null;
            const next = begin(failed.storeId, generation, failed);
            next?.formData.set('paymentResetConfirmed', 'true');
            next?.formData.set('paymentResetVersion', version);
            return next;
        },
        retry: (generation: number) => {
            // Preference reconciliation cannot resolve an applying/unknown confirmed operation.
            if (store.getState().unverifiedStoreChange) return null;
            if (store.getState().selectionError === 'STORE_CHANGE_CONFIRMATION_REQUIRED') return null;
            invalidate();
            clearStaleFailure();
            if (failed && failed.generation !== generation) return null;
            return failed ? begin(failed.storeId, generation, failed) : null;
        },
        complete: (id: number, result?: SelectionResult) => {
            invalidate();
            if (!pending || pending.id !== id) return null;
            const operation = pending;
            pending = null;
            const state = store.getState();
            if (operation.generation !== state.generation) return null;
            if (operation.formData.get('intent') === 'choose-pickup') {
                store.setState({ selectionPending: false });
                if (
                    !operation.owner ||
                    operation.session !== state.session ||
                    !state.isOpen ||
                    state.chooserOwner !== operation.owner
                )
                    return null;
                const choice = result?.pickupChoice;
                const valid = result?.success === true && choice?.id === operation.storeId && !!choice.inventoryId;
                if (!valid) failed = { ...operation, unknown: false };
                store.setState({
                    selectionPending: false,
                    selectionError: valid ? null : (result?.code ?? 'store_lookup_failed'),
                });
                if (valid && choice) {
                    // The pickup caller owns the basket mutation; browsing qualification stays unchanged.
                    store.setState({
                        isOpen: false,
                        chooserOwner: null,
                        chooserStoreInfo: choice,
                        confirmedSelection: {
                            owner: operation.owner,
                            session: operation.session,
                            generation: operation.generation,
                            store: choice,
                        },
                    });
                }
                return null;
            }
            if (
                result?.code === 'STORE_CHANGE_PAYMENT_RESET_REQUIRED' &&
                result.paymentReset &&
                typeof result.paymentReset.version === 'string' &&
                result.paymentReset.version.length <= 256
            ) {
                failed = { ...operation, unknown: false };
                store.setState({
                    selectionPending: false,
                    selectionError: null,
                    selectionTarget: state.unverifiedStoreChange ? state.selectionTarget : undefined,
                });
                return null;
            }
            // Partial operations and malformed associations stay unverified. The operation owner
            // must resolve them; publishing a cookie or issuing getBasket is insufficient.
            if (
                options.confirmedChangesEnabled &&
                operation.operationId &&
                (!result || result.outcome === 'unknown') &&
                !result?.storeChange
            ) {
                failed = { ...operation, unknown: true };
                store.setState({
                    selectionPending: false,
                    selectionError: 'outcome_unknown',
                    unverifiedStoreChange: { status: 'recovering', operationId: operation.operationId },
                    selectionRevision: state.selectionRevision + 1,
                });
                return null;
            }
            if (
                result?.storeChange &&
                ((operation.operationId &&
                    'operationId' in result.storeChange &&
                    result.storeChange.operationId !== operation.operationId) ||
                    result.outcome === 'unknown' ||
                    result.effects?.nativeContext === 'unknown' ||
                    result.effects?.storeSelection === 'unknown' ||
                    !isMatchingCompletedChange(result.storeChange, result.selectedStoreInfo))
            ) {
                failed = {
                    ...operation,
                    unknown: true,
                    operationId:
                        operation.operationId ??
                        ('operationId' in result.storeChange ? result.storeChange.operationId : undefined),
                };

                store.setState({
                    selectionPending: false,
                    selectionError: 'outcome_unknown',
                    unverifiedStoreChange: result.storeChange,
                    selectionRevision: state.selectionRevision + 1,
                });
                return null;
            }
            const completed = result?.storeChange?.status === 'completed' ? result.storeChange : undefined;
            // Legacy preference-only changes retain their existing settlement behavior.
            if (!completed) store.setState({ selectionPending: false, selectionRevision: state.selectionRevision + 1 });
            const canonical = result?.selectedStoreInfo;
            let published = false;
            // A profile-default failure must not leave the displayed selection behind the native
            // context whose prices have revalidated. Keep the persistence error and retry semantics.
            if (
                !completed &&
                result?.success !== true &&
                result?.outcome !== 'unknown' &&
                hasSettledStoreSelection(result?.effects) &&
                canonical !== undefined
            ) {
                state.setSelectedStoreInfo(canonical);
                published = true;
                store.setState({
                    selectionSettlement: { from: state.selectionRevision, to: state.selectionRevision + 1 },
                });
            }
            if (!completed && operation.unknown && result?.success === true && canonical !== undefined) {
                state.setSelectedStoreInfo(canonical);
                published = true;
                const matches =
                    operation.storeId === null
                        ? canonical === null
                        : canonical?.id === operation.storeId &&
                          !!canonical.inventoryId &&
                          (!operation.fulfillmentMode || canonical.fulfillmentMode === operation.fulfillmentMode);
                if (!matches || operation.session !== state.session) {
                    store.setState({ selectionError: null });
                    return null;
                }
            }
            if (
                (result?.success !== true && !completed) ||
                (operation.storeId === null
                    ? canonical !== null
                    : canonical?.id !== operation.storeId ||
                      !canonical?.inventoryId ||
                      (operation.fulfillmentMode !== undefined &&
                          canonical.fulfillmentMode !== operation.fulfillmentMode))
            ) {
                if (operation.session !== state.session && result && result.outcome !== 'unknown' && !operation.unknown)
                    return null;
                failed = operation;
                failed.unknown =
                    operation.unknown ||
                    !result ||
                    result.outcome === 'unknown' ||
                    result.effects?.storeSelection === 'unknown' ||
                    result.effects?.nativeContext === 'unknown';
                if (operation.session !== state.session) failed.owner = null;
                store.setState({
                    selectionError: failed.unknown
                        ? 'outcome_unknown'
                        : (result?.code ?? result?.error ?? 'persistence_failed'),
                });
                return null;
            }
            if (!published && !completed) state.setSelectedStoreInfo(canonical ?? null);
            // Revalidated sources commit before settlement while the write is still pending; record the
            // window so store-matched reads from it stay usable. Earlier or later revisions stay stale.
            const settledState: Partial<StoreLocatorStore> = {
                selectionSettlement: { from: state.selectionRevision, to: state.selectionRevision + 1 },
                ...(result && 'shoppingContext' in result
                    ? { contextRevision: result.shoppingContext?.contextRevision }
                    : {}),
                ...(completed
                    ? {
                          selectedStoreInfo: canonical ?? null,
                          contextRevision: completed.shoppingContext.contextRevision,
                          completedChange: { revision: state.selectionRevision + 1, result: completed },
                          unverifiedStoreChange: null,
                          selectionPending: false,
                          selectionError:
                              result?.success === false ? (result.code ?? result.error ?? 'persistence_failed') : null,
                          selectionRevision: state.selectionRevision + 1,
                      }
                    : {}),
            };
            if (operation.session === state.session) {
                // Publish selection, feedback and chooser closure atomically. Subscribers must not
                // observe a completed change with a stale alert while the sheet is still open.
                Object.assign(settledState, {
                    chooserStoreInfo: canonical ?? null,
                    ...(canonical
                        ? {
                              isOpen: false,
                              chooserOwner: null,
                              confirmedSelection:
                                  state.isOpen && operation.owner && state.chooserOwner === operation.owner
                                      ? {
                                            owner: operation.owner,
                                            session: operation.session,
                                            generation: operation.generation,
                                            store: canonical,
                                        }
                                      : null,
                          }
                        : {}),
                });
            }
            store.setState(settledState);
            return null;
        },
    };
    return coordinator;
}
