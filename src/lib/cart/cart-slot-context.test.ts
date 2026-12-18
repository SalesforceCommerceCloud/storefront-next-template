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
import { describe, expect, it } from 'vitest';
import {
    PRE_SELECTED_SLOT_COOKIE,
    PRE_SELECTED_WINDOW_COOKIE,
    PRE_SELECTED_MODE_COOKIE,
    PRE_SELECTED_EXPIRY_COOKIE,
    PRE_SELECTED_TIMEZONE_COOKIE,
} from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
import { CART_SLOT_QUERY_PARAM, projectCartSlot, readCartSlotFromCookieHeader } from './cart-slot-context';

const ownerSlot = {
    slotId: 'reserved-appointment',
    window: '2030-06-05T10:00:00Z--2030-06-05T12:00:00Z',
    mode: 'collect',
    timezone: 'Europe/London',
    holdExpiresAt: '2030-06-05T09:15:00Z',
};
const header = (entries: [string, string][]) =>
    entries.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');

describe('cart held-slot projection', () => {
    it('maps the actual reserved appointment, mode, window and optional owner fields', () => {
        expect(projectCartSlot(ownerSlot)).toEqual({
            id: 'reserved-appointment',
            mode: 'pickup',
            startTime: '2030-06-05T10:00:00Z',
            endTime: '2030-06-05T12:00:00Z',
            timeZone: 'Europe/London',
            holdExpiresAt: '2030-06-05T09:15:00Z',
        });
        expect(projectCartSlot({ ...ownerSlot, mode: 'deliver' })?.mode).toBe('delivery');
    });

    it('retains missing optional fields and the owner default delivery mode without inventing expiry', () => {
        expect(projectCartSlot({ slotId: ownerSlot.slotId, window: ownerSlot.window })).toEqual({
            id: ownerSlot.slotId,
            mode: 'delivery',
            startTime: '2030-06-05T10:00:00Z',
            endTime: '2030-06-05T12:00:00Z',
        });
    });

    it('keeps an expired timestamp for the expired/rebook presentation', () => {
        expect(projectCartSlot({ ...ownerSlot, holdExpiresAt: '2000-01-01T00:00:00Z' })?.holdExpiresAt).toBe(
            '2000-01-01T00:00:00Z'
        );
    });

    it.each([
        null,
        undefined,
        { window: ownerSlot.window },
        { slotId: '', window: ownerSlot.window },
        { slotId: ownerSlot.slotId, window: 'not-a-window' },
        { slotId: ownerSlot.slotId, window: '2030-06-05T10:00:00Z--2030-06-05T10:00:00Z' },
        { slotId: ownerSlot.slotId, window: `${ownerSlot.window}--unexpected` },
    ])('does not turn an absent reservation or invalid window into a booked card: %j', (value) => {
        expect(projectCartSlot(value)).toBeNull();
    });
});

describe('cart held-slot SSR cookie read', () => {
    it('reads the same plain URI-encoded owner cookies, independent of document.cookie', () => {
        const cookieHeader = header([
            [PRE_SELECTED_SLOT_COOKIE, ownerSlot.slotId],
            [PRE_SELECTED_WINDOW_COOKIE, ownerSlot.window],
            [PRE_SELECTED_MODE_COOKIE, ownerSlot.mode],
            [PRE_SELECTED_TIMEZONE_COOKIE, ownerSlot.timezone],
            [PRE_SELECTED_EXPIRY_COOKIE, ownerSlot.holdExpiresAt],
        ]);
        expect(readCartSlotFromCookieHeader(`unrelated=%broken; ${cookieHeader}`)).toEqual(projectCartSlot(ownerSlot));
        expect(CART_SLOT_QUERY_PARAM).toBe('cartSlot');
    });

    it.each([null, '', 'unrelated=value'])('is absent without the owner booking cookies: %j', (value) => {
        expect(readCartSlotFromCookieHeader(value)).toBeNull();
    });

    it('matches exact cookie names, accepts compact headers and keeps the first owner value', () => {
        const correct = header([
            [PRE_SELECTED_SLOT_COOKIE, ownerSlot.slotId],
            [PRE_SELECTED_WINDOW_COOKIE, ownerSlot.window],
        ]).replaceAll('; ', ';');
        expect(
            readCartSlotFromCookieHeader(
                `prefix${PRE_SELECTED_SLOT_COOKIE}=wrong;${correct};${PRE_SELECTED_SLOT_COOKIE}=later`
            )?.id
        ).toBe(ownerSlot.slotId);
    });

    it('fails closed on malformed owner encoding without throwing', () => {
        expect(
            readCartSlotFromCookieHeader(`${PRE_SELECTED_SLOT_COOKIE}=%broken;${PRE_SELECTED_WINDOW_COOKIE}=invalid`)
        ).toBeNull();
    });
});
