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

import { useEffect, useRef } from 'react';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import {
    readPreSelectedSlot,
    clearPreSelectedSlot,
    getPreConfirmedCache,
    clearPreConfirmedCache,
} from '../lib/pre-selected-slot-cookie';
import type { DeliveryCoverageResult } from '../routes/resource.delivery-slots-coverage';
import type { ShopperBasketsV2 } from '@/scapi';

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
}: CheckoutSlotAutoSyncProps): null {
    const coverageAutoResolveFetcher = useFetcher<DeliveryCoverageResult>();
    const setSelectedStoreInfo = useStoreLocator((s) => s.setSelectedStoreInfo);
    const selectedStoreInfoForGuard = useStoreLocator((s) => s.selectedStoreInfo);
    const coverageAutoResolveTriggeredRef = useRef<unknown>(null);
    const slotCoverageValidationFetcher = useFetcher<DeliveryCoverageResult>();
    const coverageValidatedForPostalRef = useRef<string | null>(null);

    // Auto-resolve boutique from shipping address postal code (address mode only)
    useEffect(() => {
        if (!deliverySlotsEnabled || deliverySlotsMode !== 'address') return;
        if (shippingAddressFetcherState !== 'idle' || !shippingAddressFetcherData?.success) return;
        if (coverageAutoResolveTriggeredRef.current === shippingAddressFetcherData) return;
        coverageAutoResolveTriggeredRef.current = shippingAddressFetcherData;
        if (selectedStoreInfoForGuard) return;
        const postalCode = cart?.shipments?.[0]?.shippingAddress?.postalCode;
        if (!postalCode) return;
        // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
        coverageValidatedForPostalRef.current = null;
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

    // Store mode: validate pre-booked cart slot against checkout shipping address
    useEffect(() => {
        if (!deliverySlotsEnabled || deliverySlotsMode !== 'store') return;
        const postalCode = cart?.shipments?.[0]?.shippingAddress?.postalCode;
        if (!postalCode) return;
        if (coverageValidatedForPostalRef.current === postalCode) return;
        const confirmedData = getPreConfirmedCache() ?? readPreSelectedSlot();
        if (!confirmedData?.storeId) return;
        coverageValidatedForPostalRef.current = postalCode;
        const coverageParams = new URLSearchParams({ postalCode, storeId: confirmedData.storeId });
        if (basketShippingMethodId) coverageParams.set('shippingMethodId', basketShippingMethodId);
        void slotCoverageValidationFetcher.load(`/resource/delivery-slots-coverage?${coverageParams}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cart?.basketId, cart?.shipments?.[0]?.shippingAddress?.postalCode, deliverySlotsEnabled, deliverySlotsMode]);

    useEffect(() => {
        if (!slotCoverageValidationFetcher.data) return;
        // Don't clear a valid slot if the coverage fetch failed — only act on a successful response.
        if (!slotCoverageValidationFetcher.data.success) return;
        const confirmedData = getPreConfirmedCache() ?? readPreSelectedSlot();
        if (!confirmedData?.storeId) return;
        const covered = (slotCoverageValidationFetcher.data.territories ?? []).some(
            (terr) => terr.storeId === confirmedData.storeId
        );
        if (!covered) {
            clearPreSelectedSlot();
            clearPreConfirmedCache();
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
        }
    }, [slotCoverageValidationFetcher.data]);

    return null;
}
