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

import { clearCimulateLinkedCombo, nextCimulateLinkGeneration } from './cimulate-conversation';
import { setCimulateActionsBlocked } from './cimulate.utils';

let widgetQuarantined = false;
const quarantineListeners = new Set<() => void>();

type RestorationPhase = 'suspend' | 'validate' | 'resume';
type RestorationListener = (phase: RestorationPhase) => boolean | void;
const restorationListeners = new Set<RestorationListener>();
let restoration: { epoch: number; resumable: boolean } | undefined;
let restorationEpoch = 0;
let restorationStyle: HTMLStyleElement | undefined;

function notifyRestoration(phase: RestorationPhase): void {
    for (const notify of restorationListeners) {
        try {
            if (notify(phase) === false) {
                if (phase === 'resume') quarantineCimulateWidget();
                else invalidateCimulateRestoration();
            }
        } catch {
            if (phase === 'resume') quarantineCimulateWidget();
            else invalidateCimulateRestoration();
        }
    }
}

/** Hides frozen SDK portals while the host verifies a cached page against fresh server state. */
export function beginCimulateRestoration(): number {
    if (restoration) return restoration.epoch;
    restoration = { epoch: ++restorationEpoch, resumable: true };
    setCimulateActionsBlocked(true, true);
    nextCimulateLinkGeneration();
    clearCimulateLinkedCombo();
    if (typeof document !== 'undefined') {
        restorationStyle = document.createElement('style');
        restorationStyle.setAttribute('data-cimulate-restoring', '');
        restorationStyle.textContent = '.commerce-client-shopper-agent { display: none !important; }';
        document.head.appendChild(restorationStyle);
    }
    notifyRestoration('suspend');
    return restoration.epoch;
}

export function isCimulateRestoring(): boolean {
    return restoration !== undefined;
}

/** Any unverified SDK transition keeps this restore hidden until the host reloads the page. */
export function invalidateCimulateRestoration(): void {
    if (restoration) restoration.resumable = false;
}

export function canResumeCimulateRestoration(epoch: number): boolean {
    if (!restoration || restoration.epoch !== epoch || !restoration.resumable || widgetQuarantined) return false;
    notifyRestoration('validate');
    return restoration.resumable && !widgetQuarantined;
}

/** Releases only this restore's visibility gate after every SDK participant confirms ownership. */
export function completeCimulateRestoration(epoch: number): boolean {
    if (!canResumeCimulateRestoration(epoch)) return false;
    restoration = undefined;
    notifyRestoration('resume');
    restorationStyle?.remove();
    restorationStyle = undefined;
    // The controller, when present, decides when actions and its own portal gate can reopen.
    return !widgetQuarantined;
}

export function subscribeCimulateRestoration(listener: RestorationListener): () => void {
    restorationListeners.add(listener);
    if (restoration) {
        try {
            if (listener('suspend') === false) invalidateCimulateRestoration();
        } catch {
            invalidateCimulateRestoration();
        }
    }
    return () => {
        restorationListeners.delete(listener);
    };
}

/** Keeps this page unavailable after the SDK can no longer enforce a safe conversation boundary. */
export function quarantineCimulateWidget(): void {
    widgetQuarantined = true;
    setCimulateActionsBlocked(true, true);
    nextCimulateLinkGeneration();
    clearCimulateLinkedCombo();
    if (typeof document !== 'undefined' && !document.querySelector('[data-cimulate-quarantine]')) {
        const style = document.createElement('style');
        style.setAttribute('data-cimulate-quarantine', '');
        style.textContent = '.commerce-client-shopper-agent { display: none !important; }';
        document.head.appendChild(style);
    }
    for (const notify of quarantineListeners) notify();
}

/** Whether the widget is unavailable for the remainder of this page load. */
export function isCimulateWidgetQuarantined(): boolean {
    return widgetQuarantined;
}

/** Observes quarantine from either the eager host or the lazy widget, including earlier failures. */
export function subscribeCimulateQuarantine(listener: () => void): () => void {
    quarantineListeners.add(listener);
    if (widgetQuarantined) listener();
    return () => {
        quarantineListeners.delete(listener);
    };
}
