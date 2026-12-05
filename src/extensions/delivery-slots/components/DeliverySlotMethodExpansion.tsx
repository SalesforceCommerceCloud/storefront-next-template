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

import { type ReactElement, lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useBasket } from '@/providers/basket';
import type { AppConfig } from '@/types/config';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import {
    readPreSelectedSlot,
    getPreConfirmedCache,
    clearPreSelectedSlot,
    clearPreConfirmedCache,
} from '../lib/pre-selected-slot-cookie';

// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const StoreSlotPanel = lazy(() => import('./StoreSlotPanel'));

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
    // Radix UI renders a visually-hidden <input type="radio"> (BubbleInput) with the name/value/checked.
    // Falls back to aria-checked button if the hidden input isn't found.
    const radio = document.querySelector<HTMLInputElement>('input[name="shippingMethodId"]:checked');
    if (radio) return radio.value;
    const button = document.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]');
    return button?.value ?? '';
}

interface DeliverySlotMethodExpansionProps {
    methodId: string;
    /** Ref set to true by checkout when the slot SA ID is captured for place-order lock. Prevents the picker's unmount cleanup from cancelling the hold when the shipping step collapses. */
    checkoutOwnedRef?: React.RefObject<boolean>;
}

/**
 * Inline calendar expansion rendered below each home-delivery tier radio.
 * Shows only when this method's radio is checked.
 * Registered via renderMethodExpansion prop on ShippingOptions.
 */
export default function DeliverySlotMethodExpansion({
    methodId,
}: DeliverySlotMethodExpansionProps): ReactElement | null {
    const config = useConfig() as AppConfig;
    const basket = useBasket();
    const { t } = useTranslation('extDeliverySlots');
    const domMethodId = useSyncExternalStore(subscribeToFormChanges, getCheckedShippingMethodId, () => '');
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const [preConfirmedWindow, setPreConfirmedWindow] = useState<string | null>(null);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const [preConfirmedStoreName, setPreConfirmedStoreName] = useState<string | null>(null);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const [preConfirmedMode, setPreConfirmedMode] = useState<'deliver' | 'collect' | null>(null);

    const basketMethodId = basket?.shipments?.[0]?.shippingMethod?.id ?? '';
    const effectiveMethodId = domMethodId || basketMethodId;
    const isThisMethodSelected = effectiveMethodId === methodId;
    // Guard evaluated after all hooks — delivery slots disabled means render nothing.
    const slotsEnabled = config.deliverySlots?.enabled ?? false;

    // Block Continue when this method is selected but no slot confirmed yet.
    // Skip when slotsEnabled=false so a disabled extension never blocks the Continue button.
    useEffect(() => {
        if (isThisMethodSelected && slotsEnabled) {
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
        }
        // Only reset when this method WAS selected — prevents a brief gate-open when
        // switching between Standard and Premium (cleanup fires before the new setup).
        return () => {
            if (isThisMethodSelected) {
                window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: false } }));
            }
        };
    }, [isThisMethodSelected, slotsEnabled]);

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // When this method becomes selected, show the pre-confirmed slot state from the cart.
    // Reads cookies first (child-before-parent effect order means cookies may still be present);
    // falls back to module-level cache for address mode where cookies are cleared before this
    // component renders (page pre-select effect clears cookies → gateway radio checked → expansion renders).
    useEffect(() => {
        if (!isThisMethodSelected) return;
        const pre = readPreSelectedSlot() ?? getPreConfirmedCache();
        if (!pre) return;
        if ('holdExpiresAt' in pre && pre.holdExpiresAt && new Date(pre.holdExpiresAt as string) < new Date()) {
            // Hold expired — clear slot data but keep store (store persists in Zustand + storeChoiceRecord cookie)
            clearPreSelectedSlot();
            clearPreConfirmedCache();
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
            return;
        }
        setPreConfirmedWindow(pre.window);
        setPreConfirmedStoreName(pre.storeName ?? null);
        setPreConfirmedMode(pre.mode ?? null);
    }, [isThisMethodSelected]);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Called when StoreSlotPanel books a slot — cookies already written by DeliverySlotSheet.
    // Uses useFetcher.submit so React Router revalidates the basket loader and the order
    // summary updates to show the tier shipping price (not the gateway $0).
    const handleBooked = useCallback(
        (saId: string) => {
            window.dispatchEvent(
                new CustomEvent('sfcc:delivery-slot-state', { detail: { required: false, serviceAppointmentId: saId } })
            );
            const pre = readPreSelectedSlot();
            if (!basket?.basketId || !basket.shipments?.[0]?.shipmentId || !pre) return;
            void fetch('/action/delivery-slot-confirm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    basketId: basket.basketId,
                    shipmentId: basket.shipments[0].shipmentId,
                    deliverySlotId: saId,
                    deliveryWindow: pre.window,
                    ...(pre.methodId ? { shippingMethodId: pre.methodId } : {}),
                    ...(pre.storeName ? { storeName: pre.storeName } : {}),
                    ...(pre.mode ? { deliveryMode: pre.mode } : {}),
                    ...(pre.timezone ? { deliveryTimezone: pre.timezone } : {}),
                }),
            });
        },
        [basket]
    );
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    if (!slotsEnabled || !isThisMethodSelected || !basket) return null;

    const postalCode = basket.shipments?.[0]?.shippingAddress?.postalCode ?? undefined;
    if (!postalCode) return null;

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Pre-confirmed: slot was booked from cart — show confirmed banner instead of full calendar.
    if (preConfirmedWindow) {
        const [startIso, endIso] = preConfirmedWindow.split('--');
        const formatTime = (iso: string) =>
            new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const formatDate = (iso: string) =>
            new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
        const timeDisplay =
            startIso && endIso
                ? `${formatDate(startIso)} · ${formatTime(startIso)}–${formatTime(endIso)}`
                : preConfirmedWindow;
        const modeLabel =
            preConfirmedMode === 'collect'
                ? t('deliverySlots.modeCollectAt', 'Collect at store')
                : t('deliverySlots.modeDeliverFrom', 'Deliver from store');
        return (
            <div data-testid="delivery-slot-preconfirmed" className="mt-1 rounded-md border border-border p-4 text-sm">
                <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                        {preConfirmedStoreName && <p className="font-medium">{preConfirmedStoreName}</p>}
                        <p className="text-muted-foreground">
                            {modeLabel}
                            {' · '}
                            {timeDisplay}
                        </p>
                    </div>
                    <button
                        type="button"
                        className="text-sm underline hover:no-underline shrink-0 ml-4"
                        onClick={() => {
                            setPreConfirmedWindow(null);
                            setPreConfirmedStoreName(null);
                            setPreConfirmedMode(null);
                            clearPreConfirmedCache();
                        }}>
                        {t('deliverySlots.changeStore', 'Change')}
                    </button>
                </div>
            </div>
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Render StoreSlotPanel inline — full two-step UX (store picker → deliver/collect calendar).
    // variant="inline" skips the Sheet wrapper; "Change" swaps content in-place.
    return (
        <div className="mt-1 rounded-md border border-border p-2">
            <Suspense fallback={null}>
                <StoreSlotPanel
                    open={true}
                    onClose={() => {
                        /* no-op for inline variant */
                    }}
                    variant="inline"
                    initialMode="deliver"
                    postalCode={postalCode}
                    basketId={basket?.basketId ?? undefined}
                    onBooked={handleBooked}
                    shippingMethodId={methodId}
                />
            </Suspense>
        </div>
    );
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
}
