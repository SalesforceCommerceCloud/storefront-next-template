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

import { type ReactElement, useCallback, useEffect, useSyncExternalStore } from 'react';
import { useBasket } from '@/providers/basket';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import DeliverySlotPicker from './DeliverySlotPicker';
import type { DeliverySlot } from '@/lib/delivery-slots/types';

function subscribeToFormChanges(cb: () => void): () => void {
    // Radix UI RadioBubbleInput dispatches 'click', not 'change'
    document.addEventListener('click', cb);
    document.addEventListener('change', cb);
    return () => {
        document.removeEventListener('click', cb);
        document.removeEventListener('change', cb);
    };
}

function getCheckedShippingMethodId(): string {
    const el = document.querySelector<HTMLInputElement>('input[name="shippingMethodId"]:checked');
    return el?.value ?? '';
}

function dispatchSlotState(required: boolean): void {
    window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required } }));
}

/**
 * Checkout wiring for DeliverySlotPicker.
 *
 * Uses useSyncExternalStore on DOM change events to read the currently
 * checked shipping method radio in real time — no dependency on custom
 * events from the canonical checkout form, no React state batching issues.
 *
 * Dispatches `sfcc:delivery-slot-state` to gate the Continue to Payment
 * button (via checkout-form-page.tsx listener → ShippingOptions.additionalDisabled).
 *
 * Registered at sfcc.checkout.shippingOptions.selected.after (renders inline
 * between the radio group and Continue button).
 */
export default function DeliverySlotPickerCheckout(): ReactElement | null {
    const basket = useBasket();
    const shippingMethodFetcher = useFetcher();

    // DOM state is authoritative — reflects the checked radio immediately on click.
    // Basket method is the SSR / page-load fallback when no DOM yet.
    const domMethodId = useSyncExternalStore(subscribeToFormChanges, getCheckedShippingMethodId, () => '');

    const basketMethodId = basket?.shipments?.[0]?.shippingMethod?.id ?? '';
    const effectiveMethodId = domMethodId || basketMethodId;
    const isHomeDelivery = effectiveMethodId.startsWith('home-delivery');

    // Dispatch slot-state when home delivery visibility changes.
    // Required=true: home delivery selected, no slot confirmed yet.
    // Required=false: other method selected or slot already confirmed.
    useEffect(() => {
        if (isHomeDelivery) {
            dispatchSlotState(true);
        } else {
            dispatchSlotState(false);
        }
        return () => {
            // On unmount ensure gate is cleared.
            dispatchSlotState(false);
        };
    }, [isHomeDelivery]);

    const handleSlotSelected = useCallback(
        (slot: DeliverySlot, serviceAppointmentId: string, shippingMethodId: string) => {
            // Slot confirmed — release the Continue button gate.
            dispatchSlotState(false);
            if (!basket?.basketId || !basket.shipments?.[0]?.shipmentId) return;
            if (shippingMethodId) {
                void shippingMethodFetcher.submit(
                    {
                        basketId: basket.basketId,
                        shipmentId: basket.shipments[0].shipmentId,
                        shippingMethodId,
                        deliverySlotId: serviceAppointmentId,
                        deliveryWindow: `${slot.startTime}--${slot.endTime}`,
                    },
                    { method: 'POST', action: '/action/delivery-slot-confirm', encType: 'application/json' }
                );
            }
        },
        [basket, shippingMethodFetcher]
    );

    const handleOpenMiniCart = useCallback(() => {
        window.dispatchEvent(new CustomEvent('sfcc:open-mini-cart'));
    }, []);

    if (!basket || !isHomeDelivery) return null;

    const postalCode = basket.shipments?.[0]?.shippingAddress?.postalCode ?? undefined;
    if (!postalCode) return null;

    return (
        <>
            {/* Suppress FREE label on home-delivery shipping method row while slot is not yet confirmed */}
            <style>{`input[value^="home-delivery"]:checked ~ * [class*="price"] { visibility: hidden; }`}</style>
            <div className="rounded-md border border-border p-6 mt-2">
                <DeliverySlotPicker
                    postalCode={postalCode}
                    basketId={basket.basketId ?? undefined}
                    shippingMethodId={effectiveMethodId}
                    onSlotSelected={handleSlotSelected}
                    onOpenMiniCart={handleOpenMiniCart}
                />
            </div>
        </>
    );
}
