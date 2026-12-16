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
import { useCallback, useEffect, useId } from 'react';
import { useLocation } from 'react-router';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useOptionalStoreLocatorApi } from '@/extensions/store-locator/providers/store-locator';
import { loadPendingAddActions } from '@/extensions/store-locator/lib/load-pending-add';
import type { PendingAddIntent } from '@/extensions/store-locator/lib/pending-add';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';

/** Snapshot an add at its origin, cancel on navigation/unmount, and resume only its explicit successful selection. */
export function useStoreEntryAdd() {
    const api = useOptionalStoreLocatorApi();
    const enabled = useConfig().features?.storeEntry?.enabled === true;
    const owner = useId();
    const location = useLocation();
    const originSearch = new URLSearchParams(location.search);
    // The native inventory redirect qualifies the same listing after selection; it is not a shopper departure.
    originSearch.delete('inventoryStore');
    const originQuery = originSearch.toString();
    const originKey = `${location.pathname}?${originQuery}`;
    useEffect(
        () => () => {
            const state = api?.getState();
            // Qualification can replace the tile grid before the coordinator delivers its confirmation.
            // The provider cancels a detached intent if the shopper subsequently leaves its origin.
            if (state?.selectionPending && state.pendingAdd?.owner === owner) return;
            state?.cancelAdd(owner);
        },
        [api, owner, originKey]
    );
    const intercept = useCallback(
        (
            intent: PendingAddIntent,
            resume: (intent: PendingAddIntent, selection: SelectedStoreInfo) => void,
            onLoadError?: () => void,
            onCancel?: () => void
        ) => {
            if (!enabled) return false;
            const state = api?.getState();
            if (state?.selectedStoreInfo?.fulfillmentMode && state.selectedStoreInfo.inventoryId) return false;
            if (
                !api ||
                !state ||
                state.pendingAdd ||
                state.pendingAddLoad ||
                state.selectionPending ||
                state.selectionError === 'outcome_unknown'
            ) {
                onCancel?.();
                return true;
            }
            const origin = document.activeElement;
            const load = { owner, cancel: onCancel };
            const generation = state.generation;
            let snapshot: PendingAddIntent;
            try {
                snapshot = structuredClone(intent);
            } catch {
                onLoadError?.();
                return true;
            }
            api.setState({ pendingAddLoad: load });
            void loadPendingAddActions()
                .then(({ requestPendingAdd }) => {
                    if (api.getState().pendingAddLoad !== load) return;
                    api.setState({ pendingAddLoad: null });
                    if (
                        api.getState().generation !== generation ||
                        !requestPendingAdd(api, owner, snapshot, resume, onCancel, originKey)
                    ) {
                        onCancel?.();
                        return;
                    }
                    if (origin instanceof HTMLElement) api.setState({ returnFocusTarget: origin });
                })
                .catch(() => {
                    if (api.getState().pendingAddLoad !== load) return;
                    api.setState({ pendingAddLoad: null });
                    if (api.getState().generation === generation) onLoadError?.();
                    else onCancel?.();
                });
            return true;
        },
        [api, enabled, owner, originKey]
    );
    return { enabled, owner, intercept, getSelection: () => (enabled ? api?.getState().selectedStoreInfo : undefined) };
}
