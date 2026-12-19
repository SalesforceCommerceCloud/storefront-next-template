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
import { describe, expect, it } from 'vitest';
import { createStoreLocatorStore } from './store-locator-store';
import { completedChangeFixture } from '@/extensions/store-locator/tests/fixtures/completed-store-change';
import { createSelectionCoordinator } from './selection-coordinator';

const confirmed = { id: 'old', name: 'old', inventoryId: 'old-inventory' };
const canonical = { id: 'new', name: 'Canonical', inventoryId: 'canonical-inventory' };
const chooser = { owner: 'caller' };

describe('durable store selection', () => {
    it.each([
        undefined,
        { success: false },
        { success: true, selectedStoreInfo: canonical },
    ])('invalidates pending root reads once on matching settlement %j', (result) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        const pendingRevision = store.getState().selectionRevision;
        coordinator.complete(operation.id, result);
        expect(store.getState().selectionRevision).toBe(pendingRevision + 1);
        coordinator.complete(operation.id, result);
        expect(store.getState().selectionRevision).toBe(pendingRevision + 1);
    });
    it.each([
        null,
        confirmed,
    ])('publishes authoritative %j after reopening without authorizing obsolete pickup', (truth) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { outcome: 'unknown' });
        store.getState().close();
        store.getState().openChooser({ owner: 'newer' });
        expect(store.getState().selectionError).toBe('outcome_unknown');
        expect(coordinator.begin('new', 0)).toBeNull();
        const read = coordinator.retry(0);
        if (!read) throw new Error('Expected read');
        expect(read.formData.get('intent')).toBe('reconcile');
        expect(store.getState().selectionIntent).toBe('reconcile');
        expect(coordinator.complete(read.id, { success: true, selectedStoreInfo: truth })).toBeNull();
        expect(store.getState().selectedStoreInfo?.id ?? null).toBe(truth?.id ?? null);
        expect(store.getState().isOpen).toBe(true);
    });
    it('keeps unknown recovery reachable when a held write settles after chooser reopen', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        store.getState().close();
        store.getState().openChooser();
        coordinator.complete(operation.id, { outcome: 'unknown' });
        const read = coordinator.retry(0);
        if (!read) throw new Error('Expected read');
        expect(read.formData.get('intent')).toBe('reconcile');
        expect(coordinator.complete(read.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
        expect(store.getState().selectedStoreInfo).toEqual(canonical);
        expect(store.getState().isOpen).toBe(true);
    });
    it('publishes only preference state during synchronous set and clear', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        for (const storeId of ['new', null]) {
            const operation = coordinator.begin(storeId, 0);
            if (!operation) throw new Error('Expected operation');
            expect(store.getState().selectionPending).toBe(true);
            expect(store.getState().selectionIntent).toBe(storeId === null ? 'clear' : 'set');
            coordinator.complete(operation.id, {
                success: true,
                selectedStoreInfo: storeId === null ? null : canonical,
            });
            expect(store.getState().confirmedSelection).toBeNull();
        }
    });
    it.each([
        undefined,
        { success: false },
        { success: true, selectedStoreInfo: canonical },
    ])('allows a new generation save while old work is held and ignores its late result %j', (result) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const old = coordinator.begin('old', 0);
        if (!old) throw new Error('Expected old operation');
        store.setState({ generation: 1, selectionPending: false, chooserOwner: null });
        const next = coordinator.begin('new', 1);
        expect(next).not.toBeNull();
        if (!next) throw new Error('Expected new operation');
        expect(next?.id).not.toBe(old.id);
        expect(coordinator.complete(old.id, result)).toBeNull();
        expect(store.getState().selectionPending).toBe(true);
        expect(store.getState().selectionError).toBeNull();
        expect(coordinator.complete(next.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
        expect(store.getState().selectedStoreInfo?.id).toBe('new');
    });
    it('does not resume pickup or blindly write after a mismatched authoritative reconciliation', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { outcome: 'unknown' });
        const retry = coordinator.retry(0);
        if (!retry) throw new Error('Expected reconciliation');
        expect(coordinator.complete(retry.id, { success: true, selectedStoreInfo: confirmed })).toBeNull();
        expect(store.getState().selectedStoreInfo?.id).toBe('old');
        expect(coordinator.retry(0)).toBeNull();
    });
    it('reconciles unknown preference outcomes without replaying the write and resumes captured intent explicitly', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        expect(coordinator.complete(operation.id, { success: false, outcome: 'unknown' })).toBeNull();
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        const retry = coordinator.retry(0);
        if (!retry) throw new Error('Expected reconciliation');
        expect(retry.formData.get('intent')).toBe('reconcile');
        coordinator.complete(retry.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().claimConfirmedSelection('caller')).toEqual(canonical);
    });

    it('keeps uncertain reconciliation read failures read-only on another explicit retry', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id);
        const retry = coordinator.retry(0);
        if (!retry) throw new Error('Expected reconciliation');
        coordinator.complete(retry.id, { success: false, error: 'resolution_failed' });
        expect(coordinator.retry(0)?.formData.get('intent')).toBe('reconcile');
    });
    it('discards a failed retry when opening a new chooser without consuming its draft', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const first = coordinator.begin('old', 0);
        if (!first) throw new Error('Expected operation');
        coordinator.complete(first.id, { success: false });
        const nextIntent = { owner: 'another-caller' };
        store.getState().openChooser(nextIntent);
        expect(store.getState().selectionError).toBeNull();
        expect(coordinator.retry(0)).toBeNull();
        expect(store.getState().chooserOwner).toBe('another-caller');
        const next = coordinator.begin('new', 0);
        if (!next) throw new Error('Expected operation');
        coordinator.complete(next.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().claimConfirmedSelection('another-caller')).toEqual(canonical);
    });

    it('retains pickup intent when choosing a different store after a failed save in the same session', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const first = coordinator.begin('old', 0);
        if (!first) throw new Error('Expected operation');
        coordinator.complete(first.id, { success: false });
        const second = coordinator.begin('new', 0);
        if (!second) throw new Error('Expected operation');
        coordinator.complete(second.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().claimConfirmedSelection('caller')).toEqual(canonical);
    });

    it.each(['session', 'generation'])('does not inherit failed intent across a newer %s', (scope) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const first = coordinator.begin('old', 0);
        if (!first) throw new Error('Expected operation');
        coordinator.complete(first.id, { success: false });
        if (scope === 'session') store.getState().open();
        else store.setState({ generation: 1, chooserOwner: null, confirmedSelection: null, isOpen: false });
        const second = coordinator.begin('new', scope === 'generation' ? 1 : 0);
        if (!second) throw new Error('Expected operation');
        expect(coordinator.complete(second.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
        expect(store.getState().claimConfirmedSelection('caller')).toBeNull();
    });
    it('cancels an unsubmitted pickup intent before standalone-page selection', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        store.getState().close();
        expect(store.getState().chooserOwner).toBeNull();
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        expect(coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
    });

    it('publishes preference after close and retry without a canceled caller notification', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        expect(store.getState().confirmedSelection).toBeNull();
        store.getState().close();
        coordinator.complete(operation.id, { success: false });
        const retry = coordinator.retry(0);
        if (!retry) throw new Error('Expected retry');
        coordinator.complete(retry.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().selectedStoreInfo).toEqual(canonical);
        expect(store.getState().claimConfirmedSelection('caller')).toBeNull();
        expect(coordinator.complete(retry.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
    });
    it('retains confirmed selection on failed persistence and retries ID-only intent', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(operation.formData.get('intent')).toBe('set');
        expect(operation.formData.get('storeId')).toBe('new');
        expect(operation.formData.has('storeInfo')).toBe(false);
        coordinator.complete(operation.id, { success: false, error: 'persistence_failed' });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().selectionError).toBe('persistence_failed');
        expect(coordinator.retry(0)?.formData.get('storeId')).toBe('new');
    });

    it('requires explicit success and canonical metadata, not a truthy or missing success', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, {});
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().selectionError).toBeTruthy();
    });

    it('serializes competing lists and cancels captured pickup when a newer chooser opens', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser({ selectedStoreInfo: confirmed, ...chooser });
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        store.getState().close();
        store.getState().open();
        expect(coordinator.begin('other', 0)).toBeNull();
        const next = coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical });
        expect(next).toBeNull();
        expect(store.getState().isOpen).toBe(true);
        expect(store.getState().selectedStoreInfo).toEqual(canonical);
        expect(coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
    });

    it.each(['identity', 'site'])('discards an old %s completion and stale callbacks against live generation', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        store.setState({ generation: 1, selectionPending: false, selectedStoreInfo: { id: 'profile' } });
        expect(coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
        expect(store.getState().selectedStoreInfo?.id).toBe('profile');
        expect(coordinator.begin('new', 0)).toBeNull();
        expect(store.getState().selectionPending).toBe(false);
    });

    it('does not mutate a basket for preference-only sessions or failed saves', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const failed = coordinator.begin('new', 0);
        if (!failed) throw new Error('Expected operation');
        expect(coordinator.complete(failed.id, { success: false })).toBeNull();
        store.getState().open();
        const preference = coordinator.begin('new', 0);
        if (!preference) throw new Error('Expected operation');
        expect(coordinator.complete(preference.id, { success: true, selectedStoreInfo: canonical })).toBeNull();
    });

    it('persists same-store confirmation and supports clearing stale IDs without a store lookup', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('old', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { success: true, selectedStoreInfo: confirmed });
        const clear = coordinator.begin(null, 0);
        if (!clear) throw new Error('Expected operation');
        expect(Array.from(clear.formData.entries())).toEqual([['intent', 'clear']]);
        coordinator.complete(clear.id, { success: true, selectedStoreInfo: null });
        expect(store.getState().selectedStoreInfo).toBeNull();
    });

    it('only closes the initiating chooser and does not let a stale close dismiss a newer session', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().open();
        const session = store.getState().session;
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        store.getState().open();
        store.getState().close(session);
        expect(store.getState().isOpen).toBe(true);
        coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().isOpen).toBe(true);
    });

    it('closes and emits canonical metadata together and claims atomically across callback/remount replay', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical });
        expect(store.getState().isOpen).toBe(false);
        expect(store.getState().claimConfirmedSelection('other')).toBeNull();
        let recursiveClaim: unknown;
        store.subscribe(() => {
            recursiveClaim = store.getState().claimConfirmedSelection('caller');
        });
        expect(store.getState().claimConfirmedSelection('caller')).toEqual(canonical);
        expect(recursiveClaim).toBeNull();
        expect(store.getState().claimConfirmedSelection('caller')).toBeNull();
    });

    it.each(['cancel', 'new chooser', 'scope'])('invalidates an unclaimed notification on %s', (reason) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { success: true, selectedStoreInfo: canonical });
        if (reason === 'cancel') store.getState().close();
        else if (reason === 'new chooser') store.getState().openChooser(chooser);
        else store.setState({ generation: 1 });
        expect(store.getState().claimConfirmedSelection('caller')).toBeNull();
    });
});

describe('fulfillment confirmation', () => {
    it('keeps the requested mode on an explicit retry and rejects a different committed mode', () => {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0, undefined, 'delivery');
        expect(operation?.formData.get('fulfillmentMode')).toBe('delivery');
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { success: false, error: 'temporary_failure' });
        const retry = coordinator.retry(0);
        expect(retry?.formData.get('fulfillmentMode')).toBe('delivery');
        if (!retry) throw new Error('Expected retry');
        coordinator.complete(retry.id, {
            success: true,
            selectedStoreInfo: { ...canonical, fulfillmentMode: 'pickup' },
        });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().confirmedSelection).toBeNull();
        expect(store.getState().isOpen).toBe(true);
    });

    it.each([
        'pickup',
        'delivery',
    ] as const)('reconciles an unknown %s result without repeating the write', (fulfillmentMode) => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store);
        store.getState().openChooser(chooser);
        const operation = coordinator.begin('new', 0, undefined, fulfillmentMode);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, { outcome: 'unknown' });
        expect(coordinator.begin('new', 0, undefined, fulfillmentMode)).toBeNull();
        const recovery = coordinator.retry(0);
        expect(recovery?.formData.get('intent')).toBe('reconcile');
        expect(recovery?.formData.has('storeId')).toBe(false);
        const selection = { ...canonical, fulfillmentMode };
        if (!recovery) throw new Error('Expected recovery');
        coordinator.complete(recovery.id, { success: true, selectedStoreInfo: selection });
        expect(store.getState().claimConfirmedSelection('caller')).toEqual(selection);
        expect(store.getState().claimConfirmedSelection('caller')).toBeNull();
    });
});

describe('selection effects after partial failure', () => {
    it('publishes committed canonical selection while preserving the account-default error and avoiding pickup confirmation', () => {
        const store = createStoreLocatorStore();
        store.getState().setSelectedStoreInfo(confirmed);
        store.getState().openChooser(chooser);
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        const revision = store.getState().selectionRevision;
        coordinator.complete(operation.id, {
            success: false,
            error: 'PREFERRED_STORE_PERSISTENCE_FAILED',
            selectedStoreInfo: canonical,
            effects: { storeSelection: 'committed', nativeContext: 'committed' },
        });
        expect(store.getState()).toMatchObject({
            selectedStoreInfo: canonical,
            selectionError: 'PREFERRED_STORE_PERSISTENCE_FAILED',
            selectionPending: false,
            confirmedSelection: null,
            isOpen: true,
            selectionSettlement: { from: revision, to: revision + 1 },
        });
        const retry = coordinator.retry(0);
        expect(retry?.formData.get('intent')).toBe('set');
    });

    it('uses the existing read-only recovery for an unknown native outcome', () => {
        const store = createStoreLocatorStore();
        store.getState().setSelectedStoreInfo(confirmed);
        const coordinator = createSelectionCoordinator(store);
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('Expected operation');
        coordinator.complete(operation.id, {
            success: false,
            effects: { storeSelection: 'unknown', nativeContext: 'unknown' },
        });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().selectionError).toBe('outcome_unknown');
        expect(coordinator.begin('new', 0)).toBeNull();
        expect(coordinator.retry(0)?.formData.get('intent')).toBe('reconcile');
    });
});

it('keeps a basket-consent refusal specific and does not replay the rejected write', () => {
    const store = createStoreLocatorStore();
    const coordinator = createSelectionCoordinator(store);
    const operation = coordinator.begin('B', store.getState().generation);
    if (!operation) throw new Error('Expected operation');
    coordinator.complete(operation.id, {
        success: false,
        code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
        effects: { storeSelection: 'unchanged', nativeContext: 'unchanged' },
    });
    expect(store.getState().selectionError).toBe('STORE_CHANGE_CONFIRMATION_REQUIRED');
    expect(coordinator.retry(store.getState().generation)).toBeNull();
    expect(store.getState().selectedStoreInfo).toBeNull();
});

it.each([
    'chooser',
    'generation',
])('does not let a late account-default failure confirm or close a newer %s', (scope) => {
    const store = createStoreLocatorStore();
    store.getState().setSelectedStoreInfo(confirmed);
    store.getState().openChooser(chooser);
    const coordinator = createSelectionCoordinator(store);
    const operation = coordinator.begin('new', 0);
    if (!operation) throw new Error('Expected operation');
    if (scope === 'chooser') store.getState().openChooser({ owner: 'new-caller' });
    else store.setState({ generation: 1, selectionPending: false });
    coordinator.complete(operation.id, {
        success: false,
        error: 'PREFERRED_STORE_PERSISTENCE_FAILED',
        selectedStoreInfo: canonical,
        effects: { storeSelection: 'committed', nativeContext: 'committed' },
    });
    expect(store.getState().selectedStoreInfo).toEqual(scope === 'chooser' ? canonical : confirmed);
    expect(store.getState().confirmedSelection).toBeNull();
    expect(store.getState().isOpen).toBe(true);
});

describe('opt-in confirmed operation wiring', () => {
    it('retains the uncertain request ID but requires fresh inspection instead of replay', () => {
        const store = createStoreLocatorStore({ contextRevision: 'original' });
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const operation = coordinator.begin('B', 0, undefined, 'delivery');
        if (!operation) throw new Error('Missing operation');
        expect(operation.formData.get('expectedRevision')).toBe('original');
        expect(operation.operationId).toBeTruthy();
        coordinator.complete(operation.id);
        expect(store.getState().selectedStoreInfo).toBeNull();
        expect(coordinator.retry(0)).toBeNull();
        expect(store.getState().completedChange).toBeNull();
    });
    it('rejects a completion from another operation even for the same candidate and generation', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const operation = coordinator.begin('B', 0, undefined, 'delivery');
        if (!operation) throw new Error('Missing operation');
        coordinator.complete(operation.id, completedChangeFixture());
        expect(store.getState().completedChange).toBeNull();
        expect(store.getState().selectedStoreInfo).toBeNull();
    });
    it('ignores completion from a superseded identity after an uncertain request', () => {
        const store = createStoreLocatorStore();
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const operation = coordinator.begin('B', 0);
        if (!operation) throw new Error('Missing operation');
        coordinator.complete(operation.id);
        store.setState({ generation: 1, identityScope: 'other' });
        coordinator.complete(operation.id, completedChangeFixture());
        expect(store.getState().completedChange).toBeNull();
        expect(store.getState().selectedStoreInfo).toBeNull();
    });
});

describe('native-context pickup choices without whole-basket switching', () => {
    const owner = JSON.stringify(['pickup', 'cart', 'old']);
    function setup() {
        const store = createStoreLocatorStore({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store, { preserveContextForPickupChoices: true });
        store.getState().openChooser({ selectedStoreInfo: confirmed, owner });
        return { store, coordinator };
    }
    it('verifies an owned pickup choice without publishing a new browsing store or context revision', () => {
        const { store, coordinator } = setup();
        store.setState({ contextRevision: 'qualified-old' });
        const revision = store.getState().selectionRevision;
        const operation = coordinator.begin('new', store.getState().generation);
        if (!operation) throw new Error('Expected pickup choice');
        expect(operation.formData.get('intent')).toBe('choose-pickup');
        expect(operation.formData.has('operationId')).toBe(false);
        coordinator.complete(operation.id, { success: true, pickupChoice: canonical });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().contextRevision).toBe('qualified-old');
        expect(store.getState().selectionRevision).toBe(revision);
        expect(store.getState().claimConfirmedSelection(owner)).toEqual(canonical);
        expect(store.getState().claimConfirmedSelection(owner)).toBeNull();
    });
    it('does not let a late read trigger a basket change after cancellation', () => {
        const { store, coordinator } = setup();
        const operation = coordinator.begin('new', store.getState().generation);
        if (!operation) throw new Error('Expected pickup choice');
        store.getState().close();
        coordinator.complete(operation.id, { success: true, pickupChoice: canonical });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().claimConfirmedSelection(owner)).toBeNull();
    });
    it('ignores a late lookup failure after cancellation and reopening for another owner', () => {
        const { store, coordinator } = setup();
        const operation = coordinator.begin('new', store.getState().generation);
        if (!operation) throw new Error('Expected pickup choice');
        store.getState().close();
        store.getState().openChooser({ owner: 'another-owner' });
        coordinator.complete(operation.id, { success: false, code: 'STORE_NOT_ELIGIBLE' });
        expect(store.getState().selectionPending).toBe(false);
        expect(store.getState().selectionError).toBeNull();
        expect(store.getState().chooserOwner).toBe('another-owner');
        expect(coordinator.retry(store.getState().generation)).toBeNull();
    });
    it('lets a read-only lookup retry without declaring an unknown native write', () => {
        const { store, coordinator } = setup();
        const operation = coordinator.begin('new', store.getState().generation);
        if (!operation) throw new Error('Expected pickup choice');
        coordinator.complete(operation.id);
        expect(store.getState().unverifiedStoreChange).toBeNull();
        const retry = coordinator.retry(store.getState().generation);
        expect(retry?.formData.get('intent')).toBe('choose-pickup');
    });
    it('preserves the ordinary preferred-store flow outside an owned pickup chooser', () => {
        const { store } = setup();
        store.getState().close();
        const coordinator = createSelectionCoordinator(store, { preserveContextForPickupChoices: true });
        const operation = coordinator.begin('new', store.getState().generation);
        expect(operation?.formData.get('intent')).toBe('set');
    });
});

it('exposes the pending radio target without changing active or chooser selection', () => {
    const before = { id: 'A', inventoryId: 'inventory-a', fulfillmentMode: 'pickup' as const };
    const store = createStoreLocatorStore({
        selectedStoreInfo: before,
        chooserStoreInfo: before,
        isOpen: true,
        session: 7,
    });
    const coordinator = createSelectionCoordinator(store);
    const operation = coordinator.begin('B', 0, undefined, 'pickup');
    if (!operation) throw new Error('Expected operation');
    expect(store.getState().selectionTarget).toEqual({
        storeId: 'B',
        generation: 0,
        session: 7,
        fulfillmentMode: 'pickup',
    });
    expect(store.getState().selectedStoreInfo).toEqual(before);
    expect(store.getState().chooserStoreInfo).toEqual(before);
    coordinator.complete(operation.id, { success: false, code: 'failed' });
    expect(store.getState().selectionPending).toBe(false);
    expect(store.getState().selectedStoreInfo).toEqual(before);
});

describe('explicit basket payment reset confirmation', () => {
    it('keeps A active and offers a separate confirmed POST without marking the switch uncertain', () => {
        const store = createStoreLocatorStore();
        store.setState({ selectedStoreInfo: confirmed, contextRevision: 'native-A' });
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const operation = coordinator.begin('new', 0, undefined, 'pickup');
        if (!operation) throw new Error('No operation');
        coordinator.complete(operation.id, {
            success: false,
            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
            paymentReset: { version: 'reviewed-native-version', storeName: 'B' },
        });
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().unverifiedStoreChange).toBeNull();
        expect(store.getState().selectionPending).toBe(false);
        const reset = coordinator.confirmPaymentReset('reviewed-native-version', 0, operation.id);
        expect(reset?.formData.get('paymentResetConfirmed')).toBe('true');
        expect(reset?.formData.get('paymentResetVersion')).toBe('reviewed-native-version');
        expect(reset?.formData.get('operationId')).toBe(operation.operationId);
        coordinator.cancelPaymentReset(); // Radix closes after Confirm; it must not cancel the new write.
        expect(store.getState().selectionPending).toBe(true);
    });
    it('cancels without another submission or a store change', () => {
        const store = createStoreLocatorStore();
        store.setState({ selectedStoreInfo: confirmed });
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const operation = coordinator.begin('new', 0);
        if (!operation) throw new Error('No operation');
        coordinator.complete(operation.id, {
            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
            paymentReset: { version: 'reviewed-version', storeName: 'B' },
        });
        coordinator.cancelPaymentReset();
        expect(coordinator.confirmPaymentReset('reviewed-version', 0, operation.id)).toBeNull();
        expect(store.getState().selectedStoreInfo).toEqual(confirmed);
        expect(store.getState().selectionPending).toBe(false);
    });
});

it('allows a fresh explicit choice after a definite confirmed preflight refusal', () => {
    const store = createStoreLocatorStore({ contextRevision: 'original' });
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const operation = coordinator.begin('B', 0, undefined, 'delivery');
    if (!operation) throw new Error('Missing operation');
    coordinator.complete(operation.id, {
        success: false,
        code: 'STORE_CART_STALE',
        effects: { storeSelection: 'unchanged', nativeContext: 'unchanged' },
    });
    expect(store.getState().selectionPending).toBe(false);
    expect(store.getState().unverifiedStoreChange).toBeNull();
    store.setState({ contextRevision: 'fresh-native-revision' });
    const retry = coordinator.begin('B', 0, undefined, 'delivery');
    expect(retry?.formData.get('expectedRevision')).toBe('fresh-native-revision');
    expect(retry?.operationId).not.toBe(operation.operationId);
});

describe('explicit choices after uncertain writes', () => {
    it('uses a new operation and observed basket revision while keeping unresolved state blocked', () => {
        const store = createStoreLocatorStore({ contextRevision: 'old' });
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const original = coordinator.begin('B', 0, undefined, 'pickup');
        if (!original) throw new Error('Missing operation');
        coordinator.complete(original.id);
        const unresolved = store.getState().unverifiedStoreChange;
        expect(coordinator.retry(0)).toBeNull();
        const next = coordinator.recover(
            { storeId: 'B', fulfillmentMode: 'pickup', expectedRevision: 'fresh-basket' },
            0
        );
        expect(next?.operationId).not.toBe(original.operationId);
        expect(next?.formData.get('expectedRevision')).toBe('fresh-basket');
        expect(next?.formData.get('intent')).toBe('set');
        expect(store.getState().unverifiedStoreChange).toBe(unresolved);
        if (!next) throw new Error('Missing recovery');
        coordinator.complete(next.id, { success: false, code: 'STORE_CART_STALE' });
        expect(store.getState().unverifiedStoreChange).toBe(unresolved);
        expect(coordinator.begin('C', 0)).toBeNull();
    });
    it('preserves the observed revision and operation for explicit payment-reset consent', () => {
        const store = createStoreLocatorStore({ contextRevision: 'old' });
        store.setState({ unverifiedStoreChange: { status: 'recovering', operationId: 'old-operation' } });
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        const next = coordinator.recover(
            { storeId: 'B', fulfillmentMode: 'pickup', expectedRevision: 'fresh-basket' },
            0
        );
        if (!next) throw new Error('Missing recovery');
        coordinator.complete(next.id, {
            success: false,
            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
            paymentReset: { version: 'consent', storeName: 'B' },
        });
        const paymentConfirmation = coordinator.confirmPaymentReset('consent', 0, next.id);
        expect(paymentConfirmation?.operationId).toBe(next.operationId);
        expect(paymentConfirmation?.formData.get('expectedRevision')).toBe('fresh-basket');
        expect(paymentConfirmation?.formData.get('paymentResetVersion')).toBe('consent');
        expect(store.getState().unverifiedStoreChange).not.toBeNull();
    });
    it('rejects obsolete generations, missing inspection, and policy-off recovery', () => {
        const store = createStoreLocatorStore();
        const choice = { storeId: 'B', fulfillmentMode: 'pickup' as const, expectedRevision: 'fresh' };
        const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
        expect(coordinator.recover(choice, 0)).toBeNull();
        store.setState({ unverifiedStoreChange: { status: 'recovering', operationId: 'old' }, generation: 1 });
        expect(coordinator.recover(choice, 0)).toBeNull();
        expect(createSelectionCoordinator(store).recover(choice, 1)).toBeNull();
    });
});

it('only verified completion of the new explicit recovery action clears the old block', () => {
    const store = createStoreLocatorStore();
    store.setState({ unverifiedStoreChange: { status: 'recovering', operationId: 'uncertain' } });
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const next = coordinator.recover({ storeId: 'B', fulfillmentMode: 'pickup', expectedRevision: 'fresh' }, 0);
    if (!next?.operationId) throw new Error('Missing recovery operation');
    const result = completedChangeFixture();
    result.storeChange.operationId = next.operationId;
    coordinator.complete(next.id, result);
    expect(store.getState().unverifiedStoreChange).toBeNull();
    expect(store.getState().completedChange?.result).toBe(result.storeChange);
});

it('keeps recovery feedback visible when an explicitly consented recovery is cancelled', () => {
    const store = createStoreLocatorStore();
    store.setState({ unverifiedStoreChange: { status: 'recovering', operationId: 'uncertain' } });
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const next = coordinator.recover({ storeId: 'B', fulfillmentMode: 'pickup', expectedRevision: 'fresh' }, 0);
    if (!next) throw new Error('Missing recovery');
    coordinator.complete(next.id, {
        success: false,
        code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
        paymentReset: { version: 'consent', storeName: 'B' },
    });
    coordinator.cancelPaymentReset();
    expect(store.getState().unverifiedStoreChange).not.toBeNull();
    expect(store.getState().selectionError).toBe('outcome_unknown');
    expect(store.getState().selectionTarget).toMatchObject({ storeId: 'B', fulfillmentMode: 'pickup', generation: 0 });
    const retried = coordinator.recover(
        { storeId: 'B', fulfillmentMode: 'pickup', expectedRevision: 'new-observation' },
        0
    );
    expect(retried?.operationId).not.toBe(next.operationId);
    expect(retried?.formData.get('expectedRevision')).toBe('new-observation');
    expect(retried?.formData.has('paymentResetVersion')).toBe(false);
    expect(retried?.formData.has('paymentResetConfirmed')).toBe(false);
});

it('does not apply a payment confirmation from another store-choice request', () => {
    const store = createStoreLocatorStore();
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const first = coordinator.begin('A', 0, undefined, 'pickup');
    if (!first) throw new Error('Missing first choice');
    coordinator.complete(first.id, {
        code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
        paymentReset: { version: 'same-native-version', storeName: 'A' },
    });
    const second = coordinator.begin('B', 0, undefined, 'delivery');
    if (!second) throw new Error('Missing second choice');
    coordinator.complete(second.id, {
        code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
        paymentReset: { version: 'same-native-version', storeName: 'B' },
    });
    expect(coordinator.confirmPaymentReset('same-native-version', 0, first.id)).toBeNull();
    const confirmedChoice = coordinator.confirmPaymentReset('same-native-version', 0, second.id);
    expect(confirmedChoice?.formData.get('storeId')).toBe('B');
    expect(confirmedChoice?.formData.get('fulfillmentMode')).toBe('delivery');
    expect(confirmedChoice?.formData.get('paymentResetConfirmed')).toBe('true');
});

it('publishes completion and chooser closure in one state transition without flashing a persistence alert', () => {
    const store = createStoreLocatorStore({ selectedStoreInfo: confirmed, contextRevision: 'known' });
    store.getState().openChooser({ owner: 'caller' });
    const coordinator = createSelectionCoordinator(store, { confirmedChangesEnabled: true });
    const next = coordinator.begin('B', 0, undefined, 'pickup');
    if (!next) throw new Error('Missing operation');
    const result = completedChangeFixture();
    result.storeChange.operationId = next.operationId ?? '';
    result.success = false;
    result.code = 'PREFERRED_STORE_PERSISTENCE_FAILED';
    const observations: { open: boolean; completed: boolean }[] = [];
    store.subscribe(() =>
        observations.push({ open: store.getState().isOpen, completed: !!store.getState().completedChange })
    );
    coordinator.complete(next.id, result);
    expect(observations).toEqual([{ open: false, completed: true }]);
    expect(store.getState().selectedStoreInfo?.id).toBe('B');
    expect(store.getState().selectionError).toBe('PREFERRED_STORE_PERSISTENCE_FAILED');
});
