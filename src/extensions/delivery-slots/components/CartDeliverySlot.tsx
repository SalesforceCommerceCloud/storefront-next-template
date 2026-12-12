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

import { type ReactElement, useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { readPreSelectedSlot, clearPreSelectedSlot, getPreConfirmedCache } from '../lib/pre-selected-slot-cookie';
import { useBasket } from '@/providers/basket';
import type { AppConfig } from '@/types/config';

// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const StoreSlotPanel = lazy(() => import('./StoreSlotPanel'));

/**
 * CartDeliverySlot
 *
 * Displays a summary banner for a booked delivery slot on the cart page —
 * mirrors the CartPickup pattern used for BOPIS. Reads pre-selected slot
 * cookies written by StoreSlotPanel and shows boutique + mode + window.
 *
 * "Change" clears the cookies and re-opens StoreSlotPanel for rebooking.
 */
export default function CartDeliverySlot(): ReactElement | null {
    const { t } = useTranslation('extDeliverySlots');
    const config = useConfig() as AppConfig;
    const basket = useBasket();
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const selectedStoreInfo = useStoreLocator((s) => s.selectedStoreInfo);
    const [bookedSlot, setBookedSlot] = useState<{
        window: string;
        storeId?: string;
        storeName?: string;
        mode?: 'deliver' | 'collect';
        timezone?: string;
    } | null>(null);
    const [panelOpen, setPanelOpen] = useState(false);

    // On mount: pick up cookies if a slot was booked before this render (e.g. page refresh).
    // Falls back to module-level cache when checkout has already consumed the cookies
    // (checkout pre-select calls clearPreSelectedSlot() after setPreConfirmedCache()).
    useEffect(() => {
        const pre = readPreSelectedSlot();
        if (!pre) {
            const confirmed = getPreConfirmedCache();
            if (confirmed) {
                setBookedSlot({
                    window: confirmed.window,
                    storeId: confirmed.storeId,
                    storeName: confirmed.storeName,
                    mode: confirmed.mode,
                    timezone: confirmed.timezone,
                });
            }
            return;
        }
        if (pre.holdExpiresAt && new Date(pre.holdExpiresAt) < new Date()) {
            clearPreSelectedSlot();
            return;
        }
        setBookedSlot({
            window: pre.window,
            storeId: pre.storeId,
            storeName: pre.storeName,
            mode: pre.mode,
            timezone: pre.timezone,
        });
    }, []);

    // Listen for sfcc:delivery-slot-booked dispatched by cart-delivery-option when
    // StoreSlotPanel closes after a successful booking (mount-after-booking timing fix).
    useEffect(() => {
        const handler = () => {
            const pre = readPreSelectedSlot();
            if (pre)
                setBookedSlot({ window: pre.window, storeId: pre.storeId, storeName: pre.storeName, mode: pre.mode });
        };
        window.addEventListener('sfcc:delivery-slot-booked', handler);
        return () => window.removeEventListener('sfcc:delivery-slot-booked', handler);
    }, []);

    // Listen for sfcc:delivery-slot-cleared dispatched when the shopper switches to a
    // non-slot fulfillment (e.g. Ship to Address) — clears the banner immediately.
    useEffect(() => {
        const handler = () => {
            setBookedSlot(null);
        };
        window.addEventListener('sfcc:delivery-slot-cleared', handler);
        return () => window.removeEventListener('sfcc:delivery-slot-cleared', handler);
    }, []);

    const handleChange = useCallback(() => {
        // Don't clear cookies — old booking persists while re-booking so closing
        // the panel without confirming restores the previous selection.
        setPanelOpen(true);
    }, []);

    const handlePanelClose = useCallback(() => {
        setPanelOpen(false);
        // Re-read cookies — restored if cancelled, updated if new slot booked.
        const pre = readPreSelectedSlot();
        if (pre) {
            setBookedSlot({
                window: pre.window,
                storeId: pre.storeId,
                storeName: pre.storeName,
                mode: pre.mode,
                timezone: pre.timezone,
            });
        } else {
            setBookedSlot(null);
        }
    }, []);

    if (!config.deliverySlots?.enabled) return null;
    if (!bookedSlot && !panelOpen) return null;

    const storeName = selectedStoreInfo?.name ?? bookedSlot?.storeName ?? bookedSlot?.storeId;
    const postalCode = basket?.shipments?.[0]?.shippingAddress?.postalCode ?? undefined;
    const basketId = basket?.basketId ?? undefined;

    const slotDisplay = bookedSlot?.window
        ? (() => {
              const [start, end] = bookedSlot.window.split('--');
              if (!start || !end) return bookedSlot.window;
              const startDate = new Date(start);
              const tz = bookedSlot.timezone ?? 'UTC';
              const dateStr = startDate.toLocaleDateString('en-GB', {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  timeZone: tz,
              });
              const startTime = startDate.toLocaleTimeString('en-GB', {
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: tz,
              });
              const endTime = new Date(end).toLocaleTimeString('en-GB', {
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: tz,
              });
              return `${dateStr} · ${startTime}–${endTime}`;
          })()
        : null;

    const modeLabel =
        bookedSlot?.mode === 'collect'
            ? t('deliverySlots.modeCollectAt', 'Collect at store')
            : t('deliverySlots.modeDeliverFrom', 'Deliver from store');

    return (
        <>
            {bookedSlot && (
                <div className="mb-3 flex items-start justify-between">
                    <div className="flex items-start gap-2">
                        <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div>
                            <p className="text-sm font-medium">
                                {storeName ? `${modeLabel} ${t('deliverySlots.atBoutique', 'at')} ` : modeLabel}
                                {storeName && <span className="font-semibold">{storeName}</span>}
                            </p>
                            {slotDisplay && <p className="text-sm text-muted-foreground">{slotDisplay}</p>}
                        </div>
                    </div>
                    <Button variant="outline" size="sm" onClick={handleChange}>
                        {t('deliverySlots.changeStore', 'Change')}
                    </Button>
                </div>
            )}
            {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
            {panelOpen && (
                <Suspense fallback={null}>
                    <StoreSlotPanel
                        open={panelOpen}
                        onClose={handlePanelClose}
                        postalCode={postalCode}
                        basketId={basketId}
                    />
                </Suspense>
            )}
        </>
    );
}
