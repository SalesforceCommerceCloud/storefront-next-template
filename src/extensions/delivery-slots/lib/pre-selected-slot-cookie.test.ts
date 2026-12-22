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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    writePreSelectedSlot,
    clearPreSelectedSlot,
    readPreSelectedSlot,
    PRE_SELECTED_SLOT_COOKIE,
    PRE_SELECTED_WINDOW_COOKIE,
    PRE_SELECTED_METHOD_COOKIE,
} from './pre-selected-slot-cookie';

describe('pre-selected-slot-cookie', () => {
    // jsdom provides document.cookie
    beforeEach(() => {
        // Clear cookies before each test
        document.cookie.split(';').forEach((c) => {
            document.cookie = c.replace(/^ +/, '').replace(/=.*/, `=; expires=${new Date(0).toUTCString()}; path=/`);
        });
    });

    afterEach(() => {
        clearPreSelectedSlot();
    });

    it('writePreSelectedSlot sets all three cookies', () => {
        writePreSelectedSlot('SA-123', '2026-12-01T10:00:00Z--2026-12-01T13:00:00Z', 'home-delivery-standard-gbp');
        expect(document.cookie).toContain(PRE_SELECTED_SLOT_COOKIE);
        expect(document.cookie).toContain(PRE_SELECTED_WINDOW_COOKIE);
        expect(document.cookie).toContain(PRE_SELECTED_METHOD_COOKIE);
    });

    it('readPreSelectedSlot returns all three values after writePreSelectedSlot', () => {
        writePreSelectedSlot('SA-456', '2026-12-02T14:00:00Z--2026-12-02T17:00:00Z', 'collect-in-store');
        const result = readPreSelectedSlot();
        expect(result).toEqual({
            slotId: 'SA-456',
            window: '2026-12-02T14:00:00Z--2026-12-02T17:00:00Z',
            methodId: 'collect-in-store',
        });
    });

    it('readPreSelectedSlot returns null when no cookies set', () => {
        clearPreSelectedSlot();
        expect(readPreSelectedSlot()).toBeNull();
    });

    it('clearPreSelectedSlot removes all three cookies', () => {
        writePreSelectedSlot('SA-789', 'window', 'method');
        clearPreSelectedSlot();
        expect(readPreSelectedSlot()).toBeNull();
    });

    it('keeps a delivery postcode with its basket and clears it for collection or a cleared booking', () => {
        writePreSelectedSlot(
            'sa',
            'window',
            'method',
            'deliver',
            'store',
            undefined,
            undefined,
            undefined,
            '02116',
            'basket'
        );
        expect(readPreSelectedSlot()).toMatchObject({ postalCode: '02116', basketId: 'basket' });
        writePreSelectedSlot('sa2', 'window', 'method', 'collect', 'store');
        expect(readPreSelectedSlot()).not.toHaveProperty('postalCode');
        expect(readPreSelectedSlot()).not.toHaveProperty('basketId');
        writePreSelectedSlot(
            'sa3',
            'window',
            'method',
            'deliver',
            'store',
            undefined,
            undefined,
            undefined,
            '02116',
            'basket'
        );
        clearPreSelectedSlot();
        expect(document.cookie).not.toContain('c_preSelectedDeliveryPostcode');
        expect(document.cookie).not.toContain('c_preSelectedDeliveryBasketId');
    });
});
