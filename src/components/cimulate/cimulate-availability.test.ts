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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const blockActions = vi.hoisted(() => vi.fn());
const nextGeneration = vi.hoisted(() => vi.fn());
const clearLinkedCombo = vi.hoisted(() => vi.fn());
vi.mock('./cimulate.utils', () => ({ setCimulateActionsBlocked: blockActions }));
vi.mock('./cimulate-conversation', () => ({
    nextCimulateLinkGeneration: nextGeneration,
    clearCimulateLinkedCombo: clearLinkedCombo,
}));

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
});
afterEach(() => {
    document.querySelectorAll('[data-cimulate-restoring], [data-cimulate-quarantine]').forEach((node) => node.remove());
});

describe('cached-page restoration availability', () => {
    it('suspends once per restore, invalidates old link work, and rejects stale completion epochs', async () => {
        const gate = await import('./cimulate-availability');
        const listener = vi.fn();
        gate.subscribeCimulateRestoration(listener);
        const epoch = gate.beginCimulateRestoration();
        expect(gate.beginCimulateRestoration()).toBe(epoch);
        expect(listener).toHaveBeenCalledExactlyOnceWith('suspend');
        expect(blockActions).toHaveBeenCalledExactlyOnceWith(true, true);
        expect(nextGeneration).toHaveBeenCalledOnce();
        expect(clearLinkedCombo).toHaveBeenCalledOnce();
        expect(gate.completeCimulateRestoration(epoch + 1)).toBe(false);
        expect(gate.isCimulateRestoring()).toBe(true);
        expect(gate.isCimulateWidgetQuarantined()).toBe(false);
        expect(document.querySelector('[data-cimulate-restoring]')).not.toBeNull();
    });

    it('requires participant validation and does not unblock host actions without a controller', async () => {
        const gate = await import('./cimulate-availability');
        const phases: string[] = [];
        gate.subscribeCimulateRestoration((phase) => {
            phases.push(phase);
            if (phase === 'resume') expect(gate.isCimulateRestoring()).toBe(false);
        });
        const epoch = gate.beginCimulateRestoration();
        const unrelatedStyle = document.createElement('style');
        unrelatedStyle.setAttribute('data-cimulate-restoring', 'merchant');
        document.head.appendChild(unrelatedStyle);
        expect(gate.completeCimulateRestoration(epoch)).toBe(true);
        expect(phases).toEqual(['suspend', 'validate', 'resume']);
        expect(document.querySelectorAll('[data-cimulate-restoring]')).toHaveLength(1);
        expect(unrelatedStyle.isConnected).toBe(true);
        expect(blockActions).toHaveBeenCalledExactlyOnceWith(true, true);
        expect(gate.completeCimulateRestoration(epoch)).toBe(false);
        expect(gate.beginCimulateRestoration()).toBeGreaterThan(epoch);
    });

    it.each(['suspend', 'validate'] as const)('keeps an unsafe %s participant suspended', async (unsafePhase) => {
        const gate = await import('./cimulate-availability');
        gate.subscribeCimulateRestoration((phase) => phase !== unsafePhase);
        const epoch = gate.beginCimulateRestoration();
        expect(gate.completeCimulateRestoration(epoch)).toBe(false);
        expect(gate.isCimulateRestoring()).toBe(true);
        expect(document.querySelector('[data-cimulate-restoring]')).not.toBeNull();
        expect(gate.isCimulateWidgetQuarantined()).toBe(false);
    });

    it('immediately suspends a participant loaded during validation', async () => {
        const gate = await import('./cimulate-availability');
        const epoch = gate.beginCimulateRestoration();
        const listener = vi.fn(() => false);
        gate.subscribeCimulateRestoration(listener);
        expect(listener).toHaveBeenCalledExactlyOnceWith('suspend');
        expect(gate.completeCimulateRestoration(epoch)).toBe(false);
    });

    it('does not undo permanent quarantine when fresh server state matches', async () => {
        const gate = await import('./cimulate-availability');
        const epoch = gate.beginCimulateRestoration();
        gate.quarantineCimulateWidget();
        expect(gate.completeCimulateRestoration(epoch)).toBe(false);
        expect(document.querySelector('[data-cimulate-quarantine]')).not.toBeNull();
        expect(gate.isCimulateWidgetQuarantined()).toBe(true);
    });

    it('keeps the widget quarantined if resuming a validated participant fails', async () => {
        const gate = await import('./cimulate-availability');
        gate.subscribeCimulateRestoration((phase) => {
            if (phase === 'resume') throw new Error('SDK could not resume');
        });
        const epoch = gate.beginCimulateRestoration();
        expect(gate.completeCimulateRestoration(epoch)).toBe(false);
        expect(gate.isCimulateWidgetQuarantined()).toBe(true);
        expect(document.querySelector('[data-cimulate-quarantine]')).not.toBeNull();
    });
});
