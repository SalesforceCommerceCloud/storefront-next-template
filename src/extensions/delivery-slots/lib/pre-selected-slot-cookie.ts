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

export const PRE_SELECTED_SLOT_COOKIE = 'c_preSelectedDeliverySlotId';
export const PRE_SELECTED_WINDOW_COOKIE = 'c_preSelectedDeliveryWindow';
export const PRE_SELECTED_METHOD_COOKIE = 'c_preSelectedShippingMethodId';
export const PRE_SELECTED_MODE_COOKIE = 'c_preSelectedDeliveryMode';
export const PRE_SELECTED_STORE_ID_COOKIE = 'c_preSelectedStoreId';
export const PRE_SELECTED_STORE_NAME_COOKIE = 'c_preSelectedStoreName';
export const PRE_SELECTED_EXPIRY_COOKIE = 'c_preSelectedSlotExpiry';
export const PRE_SELECTED_TIMEZONE_COOKIE = 'c_preSelectedTimezone';
export const PRE_SELECTED_POSTCODE_COOKIE = 'c_preSelectedDeliveryPostcode';
export const PRE_SELECTED_BASKET_COOKIE = 'c_preSelectedDeliveryBasketId';

/** Persist a pre-checkout slot selection as session cookies (no max-age = tab-scoped). */
export function writePreSelectedSlot(
    slotId: string,
    window: string,
    methodId: string,
    mode?: 'deliver' | 'collect',
    storeId?: string,
    holdExpiresAt?: string,
    storeName?: string,
    timezone?: string,
    postalCode?: string,
    basketId?: string
): void {
    document.cookie = `${PRE_SELECTED_SLOT_COOKIE}=${encodeURIComponent(slotId)}; path=/; SameSite=Strict`;
    document.cookie = `${PRE_SELECTED_WINDOW_COOKIE}=${encodeURIComponent(window)}; path=/; SameSite=Strict`;
    document.cookie = `${PRE_SELECTED_METHOD_COOKIE}=${encodeURIComponent(methodId)}; path=/; SameSite=Strict`;
    const optionalCookies: Array<[string, string | undefined]> = [
        [PRE_SELECTED_MODE_COOKIE, mode],
        [PRE_SELECTED_STORE_ID_COOKIE, storeId],
        [PRE_SELECTED_STORE_NAME_COOKIE, storeName],
        [PRE_SELECTED_EXPIRY_COOKIE, holdExpiresAt],
        [PRE_SELECTED_TIMEZONE_COOKIE, timezone],
        [PRE_SELECTED_POSTCODE_COOKIE, mode === 'deliver' && basketId ? postalCode : undefined],
        [PRE_SELECTED_BASKET_COOKIE, mode === 'deliver' && postalCode ? basketId : undefined],
    ];
    for (const [name, value] of optionalCookies) {
        document.cookie = value
            ? `${name}=${encodeURIComponent(value)}; path=/; SameSite=Strict`
            : `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
}

/** Clear all pre-checkout slot cookies (call after checkout pre-fills from them). */
export function clearPreSelectedSlot(): void {
    const past = 'expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document.cookie = `${PRE_SELECTED_SLOT_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_WINDOW_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_METHOD_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_MODE_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_STORE_ID_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_STORE_NAME_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_EXPIRY_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_TIMEZONE_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_POSTCODE_COOKIE}=; ${past}`;
    document.cookie = `${PRE_SELECTED_BASKET_COOKIE}=; ${past}`;
}

/** Read a cookie value by name from document.cookie. */
export function readCookie(name: string): string | undefined {
    return document.cookie
        .split('; ')
        .find((row) => row.startsWith(`${name}=`))
        ?.split('=')[1]
        .split(';')[0];
}

// ── Module-level confirmed-slot cache ────────────────────────────────────────
// Used to pass the pre-confirmed slot data to checkout components after
// clearPreSelectedSlot() has already been called (address mode display race).
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
let _confirmedCache: {
    window: string;
    storeId?: string;
    storeName?: string;
    mode?: 'deliver' | 'collect';
    timezone?: string;
} | null = null;

export function setPreConfirmedCache(
    data: {
        window: string;
        storeId?: string;
        storeName?: string;
        mode?: 'deliver' | 'collect';
        timezone?: string;
    } | null
): void {
    _confirmedCache = data;
}

export function getPreConfirmedCache(): {
    window: string;
    storeId?: string;
    storeName?: string;
    mode?: 'deliver' | 'collect';
    timezone?: string;
} | null {
    return _confirmedCache;
}

export function clearPreConfirmedCache(): void {
    _confirmedCache = null;
}
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

/** Read the full pre-selected slot state from cookies (all fields). */
export function readPreSelectedSlot(): {
    slotId: string;
    window: string;
    methodId: string;
    mode?: 'deliver' | 'collect';
    storeId?: string;
    storeName?: string;
    holdExpiresAt?: string;
    timezone?: string;
    postalCode?: string;
    basketId?: string;
} | null {
    const slotId = readCookie(PRE_SELECTED_SLOT_COOKIE);
    const window = readCookie(PRE_SELECTED_WINDOW_COOKIE);
    const methodId = readCookie(PRE_SELECTED_METHOD_COOKIE);
    if (!slotId || !window) return null;
    const rawMode = readCookie(PRE_SELECTED_MODE_COOKIE);
    const mode =
        rawMode === 'deliver' || rawMode === 'collect'
            ? (decodeURIComponent(rawMode) as 'deliver' | 'collect')
            : undefined;
    const rawStoreId = readCookie(PRE_SELECTED_STORE_ID_COOKIE);
    const storeId = rawStoreId ? decodeURIComponent(rawStoreId) : undefined;
    const rawStoreName = readCookie(PRE_SELECTED_STORE_NAME_COOKIE);
    const storeName = rawStoreName ? decodeURIComponent(rawStoreName) : undefined;
    const rawExpiry = readCookie(PRE_SELECTED_EXPIRY_COOKIE);
    const holdExpiresAt = rawExpiry ? decodeURIComponent(rawExpiry) : undefined;
    const rawTimezone = readCookie(PRE_SELECTED_TIMEZONE_COOKIE);
    const timezone = rawTimezone ? decodeURIComponent(rawTimezone) : undefined;
    const rawPostalCode = readCookie(PRE_SELECTED_POSTCODE_COOKIE);
    const rawBasketId = readCookie(PRE_SELECTED_BASKET_COOKIE);
    const postalCode = rawPostalCode ? decodeURIComponent(rawPostalCode) : undefined;
    const basketId = rawBasketId ? decodeURIComponent(rawBasketId) : undefined;
    return {
        slotId: decodeURIComponent(slotId),
        window: decodeURIComponent(window),
        methodId: methodId ? decodeURIComponent(methodId) : '',
        ...(mode ? { mode } : {}),
        ...(storeId ? { storeId } : {}),
        ...(storeName ? { storeName } : {}),
        ...(holdExpiresAt ? { holdExpiresAt } : {}),
        ...(timezone ? { timezone } : {}),
        ...(postalCode ? { postalCode } : {}),
        ...(basketId ? { basketId } : {}),
    };
}
