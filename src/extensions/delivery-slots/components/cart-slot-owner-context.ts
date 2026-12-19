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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import type { ComponentProps } from 'react';
import type StoreSlotPanel from './StoreSlotPanel';

type PanelProps = ComponentProps<typeof StoreSlotPanel>;
let panel: PanelProps | null = null;
const listeners = new Set<() => void>();
let owners = 0;

/** Clear abandoned owner state after a real unmount, while tolerating Strict Mode's effect replay. */
export function retainCartSlotOwner() {
    owners += 1;
    return () => {
        owners -= 1;
        queueMicrotask(() => {
            if (owners === 0) setCartSlotPanel(null);
        });
    };
}

export function setCartSlotPanel(next: PanelProps | null | ((current: PanelProps | null) => PanelProps | null)) {
    panel = typeof next === 'function' ? next(panel) : next;
    listeners.forEach((listener) => listener());
}
export function subscribeCartSlotPanel(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
export function getCartSlotPanel() {
    return panel;
}
export function getServerCartSlotPanel() {
    return null;
}
