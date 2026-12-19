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
import type { CartBookedSlot } from '@/components/cart/slot-card';
import {
    type getPreConfirmedCache,
    PRE_SELECTED_SLOT_COOKIE,
    PRE_SELECTED_WINDOW_COOKIE,
    PRE_SELECTED_MODE_COOKIE,
    PRE_SELECTED_EXPIRY_COOKIE,
    PRE_SELECTED_TIMEZONE_COOKIE,
} from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';

export { CART_SLOT_QUERY_PARAM } from './cart-slot-query';

/** Project the owner's display window without treating it as reservation authorization. */
function projectSlotWindow(slot: Record<string, unknown>): CartBookedSlot | null {
    if (typeof slot.window !== 'string') return null;
    const parts = slot.window.split('--');
    if (parts.length !== 2) return null;
    const [startTime, endTime] = parts;
    if (!startTime || !endTime) return null;
    const start = Date.parse(startTime);
    const end = Date.parse(endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return {
        mode: slot.mode === 'collect' ? 'pickup' : 'delivery',
        startTime,
        endTime,
        ...(typeof slot.timezone === 'string' && slot.timezone ? { timeZone: slot.timezone } : {}),
        ...(typeof slot.holdExpiresAt === 'string' && slot.holdExpiresAt ? { holdExpiresAt: slot.holdExpiresAt } : {}),
    };
}

/** Held cookies must include an actual appointment ID before being displayed. */
export function projectCartSlot(value: unknown): CartBookedSlot | null {
    if (!value || typeof value !== 'object') return null;
    const slot = value as Record<string, unknown>;
    if (typeof slot.slotId !== 'string' || !slot.slotId.trim()) return null;
    const display = projectSlotWindow(slot);
    return display ? { id: slot.slotId, ...display } : null;
}

/** Checkout's in-memory confirmed-slot owner retains the window but not an appointment ID. */
export function projectConfirmedCartSlot(value: ReturnType<typeof getPreConfirmedCache>): CartBookedSlot | null {
    return value ? projectSlotWindow(value) : null;
}

/** SSR projection of the owner's plain URI-encoded cookies; never interprets them as authorization. */
export function readCartSlotFromCookieHeader(header: string | null): CartBookedSlot | null {
    if (!header) return null;
    const fields = new Map([
        [PRE_SELECTED_SLOT_COOKIE, 'slotId'],
        [PRE_SELECTED_WINDOW_COOKIE, 'window'],
        [PRE_SELECTED_MODE_COOKIE, 'mode'],
        [PRE_SELECTED_EXPIRY_COOKIE, 'holdExpiresAt'],
        [PRE_SELECTED_TIMEZONE_COOKIE, 'timezone'],
    ]);
    const values: Record<string, string> = {};
    for (const entry of header.split(';')) {
        const separator = entry.indexOf('=');
        if (separator < 0) continue;
        const field = fields.get(entry.slice(0, separator).trim());
        if (!field || Object.hasOwn(values, field)) continue;
        try {
            values[field] = decodeURIComponent(entry.slice(separator + 1).trim());
        } catch {
            return null;
        }
    }
    return projectCartSlot(values);
}
