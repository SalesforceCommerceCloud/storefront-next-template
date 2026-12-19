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
'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { useAuthoritativeSlotStore } from '../lib/use-authoritative-slot-store';
import {
    readPreSelectedSlot,
    clearPreSelectedSlot,
    getPreConfirmedCache,
    clearPreConfirmedCache,
} from '../lib/pre-selected-slot-cookie';
import type { DeliveryCoverageResult } from '../routes/resource.delivery-slots-coverage';
import type { ShopperBasketsV2 } from '@/scapi';

function subscribeBooking(notify: () => void) {
    window.addEventListener('sfcc:delivery-slot-booked', notify);
    window.addEventListener('sfcc:delivery-slot-cleared', notify);
    window.addEventListener('sfcc:delivery-slot-state', notify);
    return () => {
        window.removeEventListener('sfcc:delivery-slot-booked', notify);
        window.removeEventListener('sfcc:delivery-slot-cleared', notify);
        window.removeEventListener('sfcc:delivery-slot-state', notify);
    };
}
function readBookingStore() {
    try {
        const booking = readPreSelectedSlot() ?? getPreConfirmedCache();
        return booking?.storeId
            ? JSON.stringify([
                  booking.storeId,
                  booking.mode ?? 'deliver',
                  booking.window,
                  'slotId' in booking ? booking.slotId : null,
              ])
            : null;
    } catch {
        return null;
    }
}
const serverBookingStore = () => null;

interface CheckoutSlotAutoSyncProps {
    deliverySlotsEnabled: boolean;
    deliverySlotsMode: string;
    shippingAddressFetcherState: string;
    shippingAddressFetcherData: { success?: boolean } | undefined;
    cart: { basketId?: string; shipments?: ShopperBasketsV2.schemas['Shipment'][] } | null | undefined;
    /** Basket's current shipping method id — used as the slot gateway anchor for coverage lookup. */
    basketShippingMethodId?: string;
}

export default function CheckoutSlotAutoSync({
    deliverySlotsEnabled,
    deliverySlotsMode,
    shippingAddressFetcherState,
    shippingAddressFetcherData,
    cart,
    basketShippingMethodId,
}: CheckoutSlotAutoSyncProps) {
    const coverageAutoResolveFetcher = useFetcher<DeliveryCoverageResult>();
    const authoritativeStoreId = useAuthoritativeSlotStore();
    const setSelectedStoreInfo = useStoreLocator((s) => s.setSelectedStoreInfo);
    const selectedStoreInfoForGuard = useStoreLocator((s) => s.selectedStoreInfo);
    const coverageAutoResolveTriggeredRef = useRef<unknown>(null);
    const checkoutPostalCode = cart?.shipments?.[0]?.shippingAddress?.postalCode;

    // Auto-resolve boutique from shipping address postal code (address mode only)
    useEffect(() => {
        if (!deliverySlotsEnabled || deliverySlotsMode !== 'address') return;
        if (shippingAddressFetcherState !== 'idle' || !shippingAddressFetcherData?.success) return;
        if (coverageAutoResolveTriggeredRef.current === shippingAddressFetcherData) return;
        coverageAutoResolveTriggeredRef.current = shippingAddressFetcherData;
        if (selectedStoreInfoForGuard) return;
        const postalCode = cart?.shipments?.[0]?.shippingAddress?.postalCode;
        if (!postalCode) return;
        void coverageAutoResolveFetcher.load(
            `/resource/delivery-slots-coverage?postalCode=${encodeURIComponent(postalCode)}`
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shippingAddressFetcherState, shippingAddressFetcherData, cart, selectedStoreInfoForGuard]);

    useEffect(() => {
        if (!coverageAutoResolveFetcher.data?.territories?.length) return;
        const territory0 = coverageAutoResolveFetcher.data.territories[0];
        setSelectedStoreInfo({
            id: territory0.storeId,
            name: territory0.name,
            inventoryId: territory0.inventoryId ?? undefined,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [coverageAutoResolveFetcher.data]);

    const bookingScope = useSyncExternalStore(subscribeBooking, readBookingStore, serverBookingStore);
    const [bookingStoreId, bookingMode] = bookingScope
        ? (JSON.parse(bookingScope) as [string, 'deliver' | 'collect', string, string | null])
        : [null, null];
    const canValidate =
        deliverySlotsEnabled &&
        deliverySlotsMode === 'store' &&
        Boolean(
            cart?.basketId && checkoutPostalCode && authoritativeStoreId && bookingStoreId === authoritativeStoreId
        );
    if (!canValidate || !checkoutPostalCode || !bookingStoreId || !bookingScope) return null;
    const scope = JSON.stringify([
        cart?.basketId,
        checkoutPostalCode,
        bookingStoreId,
        bookingScope,
        basketShippingMethodId,
    ]);
    return (
        <SlotCoverageValidation
            key={scope}
            postalCode={checkoutPostalCode}
            storeId={bookingStoreId}
            mode={bookingMode ?? 'deliver'}
            bookingScope={bookingScope}
            shippingMethodId={basketShippingMethodId}
        />
    );
}

/** Each address/store/method context gets its own fetcher and cannot consume another context's response. */
function SlotCoverageValidation({
    postalCode,
    storeId,
    mode,
    bookingScope,
    shippingMethodId,
}: {
    postalCode: string;
    storeId: string;
    mode: 'deliver' | 'collect';
    bookingScope: string;
    shippingMethodId?: string;
}) {
    const fetcher = useFetcher<DeliveryCoverageResult>();
    useEffect(() => {
        const params = new URLSearchParams({ postalCode, storeId });
        if (mode === 'collect') params.set('mode', mode);
        if (shippingMethodId) params.set('shippingMethodId', shippingMethodId);
        void fetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [postalCode, storeId, mode, shippingMethodId]);
    useEffect(() => {
        if (!fetcher.data?.success) return;
        try {
            if (readBookingStore() !== bookingScope) return;
        } catch {
            return;
        }
        if (!(fetcher.data.territories ?? []).some((territory) => territory.storeId === storeId)) {
            clearPreSelectedSlot();
            clearPreConfirmedCache();
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
        }
    }, [fetcher.data, storeId, mode, bookingScope]);
    return null;
}
