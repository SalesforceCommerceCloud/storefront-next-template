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
import { useBasket } from '@/providers/basket';
import { Button } from '@/components/ui/button';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { useAuthoritativeSlotStore } from '../lib/use-authoritative-slot-store';
import {
    readPreSelectedSlot,
    getPreConfirmedCache,
    clearPreSelectedSlot,
    clearPreConfirmedCache,
} from '../lib/pre-selected-slot-cookie';
import { ToggleCard, ToggleCardEdit, ToggleCardSummary } from '@/components/toggle-card';
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const StoreSlotPanel = lazy(() => import('./StoreSlotPanel'));

/**
 * Store mode checkout slot card — shown in the shipping step when
 * deliverySlots.mode === 'store'. Displays three coordinates:
 *   1. Store — selected boutique
 *   2. Mode — collect or deliver
 *   3. Slot — time window
 *
 * "Change" opens StoreSlotPanel as a two-step drawer (store picker → slot calendar).
 * On mount, pre-fills from c_preSelected* cookies set during pre-checkout slot selection.
 */
interface CheckoutStoreSlotCardProps {
    /** Called when the shopper clicks "Continue to Payment". */
    onContinue?: () => void;
    /** Step state from checkout — drives ToggleCard editing/summary/edit-button visibility. */
    isEditing?: boolean;
    isCompleted?: boolean;
    onEdit?: () => void;
    /**
     * Delivery gateway shipping method ID for coverage resolution.
     * When provided, overrides the basket's current shipping method ID for the delivery
     * coverage check. Pass this when the basket method is a collect tier method (not the
     * delivery gateway) so the deliver tab is correctly enabled at checkout.
     * Example: 'home-delivery-slots-gbp' or 'home-delivery-slots-usd'.
     */
    deliveryGatewayMethodId?: string;
}

export default function CheckoutStoreSlotCard({
    onContinue,
    isEditing = true,
    isCompleted = false,
    onEdit,
    deliveryGatewayMethodId,
}: CheckoutStoreSlotCardProps = {}): ReactElement | null {
    const { t } = useTranslation('extDeliverySlots');
    const basket = useBasket();
    const selectedStoreInfo = useStoreLocator((s) => s.selectedStoreInfo);
    const authoritativeStoreId = useAuthoritativeSlotStore();
    const [confirmedSlot, setConfirmedSlot] = useState<{
        window: string;
        mode?: 'deliver' | 'collect';
        timezone?: string;
    } | null>(null);
    // Cookie-based store fallback — used when Zustand hasn't hydrated yet.
    const [cookieStoreId, setCookieStoreId] = useState<string | undefined>(undefined);
    const [cookieStoreName, setCookieStoreName] = useState<string | undefined>(undefined);

    // On mount: read pre-selected slot cookies to populate display state.
    // Falls back to module-level cache (set in checkout-form-page pre-select effect before
    // cookies are cleared) so the card always shows the slot even if cookies were already cleared.
    // Basket wiring (action/delivery-slot-confirm + sfcc:delivery-slot-state) is handled
    // by checkout-form-page.tsx — no duplication here.
    useEffect(() => {
        const pre = readPreSelectedSlot();
        if (pre) {
            if (!authoritativeStoreId || !pre.storeId || pre.storeId !== authoritativeStoreId) {
                setConfirmedSlot(null);
                return;
            }
            // Cookie still present (child effect runs before parent — normal path).
            if (pre.holdExpiresAt && new Date(pre.holdExpiresAt) < new Date()) {
                // Hold expired — clear slot data but keep store (store persists in Zustand + storeChoiceRecord cookie)
                clearPreSelectedSlot();
                clearPreConfirmedCache();
                window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
                return;
            }
            setConfirmedSlot({ window: pre.window, mode: pre.mode, timezone: pre.timezone });
            if (pre.storeId) setCookieStoreId(pre.storeId);
            if (pre.storeName) setCookieStoreName(pre.storeName);
        } else {
            // Cookies already cleared — fall back to module-level cache.
            const cached = getPreConfirmedCache();
            if (cached && authoritativeStoreId && cached.storeId === authoritativeStoreId) {
                setConfirmedSlot({ window: cached.window, mode: cached.mode, timezone: cached.timezone });
                if (cached.storeId) setCookieStoreId(cached.storeId);
                if (cached.storeName) setCookieStoreName(cached.storeName);
            } else {
                setConfirmedSlot(null);
            }
        }
    }, [authoritativeStoreId]);

    const handleBooked = useCallback(
        async (saId: string) => {
            // DeliverySlotSheet already wrote the cookies — re-read to refresh display state.
            const pre = readPreSelectedSlot();
            if (pre && authoritativeStoreId && pre.storeId === authoritativeStoreId) {
                setConfirmedSlot({ window: pre.window, mode: pre.mode, timezone: pre.timezone });
                if (pre.storeId) setCookieStoreId(pre.storeId);
                if (pre.storeName) setCookieStoreName(pre.storeName);
                // Dispatch first so the UI shows the confirmed state while the confirm settles.
                window.dispatchEvent(
                    new CustomEvent('sfcc:delivery-slot-state', {
                        detail: { required: false, serviceAppointmentId: saId },
                    })
                );
                if (basket?.basketId && basket.shipments?.[0]?.shipmentId) {
                    // Await so SFCC shipment attributes are written before the order is placed.
                    // Without this, the order confirmation may show stale slot data from a
                    // previous cart-side booking if the user changed boutique/time at checkout.
                    await fetch('/action/delivery-slot-confirm', {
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
                    }).catch(() => {
                        /* non-fatal — shopper can retry */
                    });
                }
            }
            if (pre && authoritativeStoreId && pre.storeId === authoritativeStoreId) onContinue?.();
        },
        [onContinue, basket, authoritativeStoreId]
    );

    const postalCode = basket?.shipments?.[0]?.shippingAddress?.postalCode;
    const basketId = basket?.basketId ?? undefined;
    const basketShippingMethodId = basket?.shipments?.[0]?.shippingMethod?.id ?? undefined;
    // For coverage: prefer deliveryGatewayMethodId when provided (avoids collect tier method
    // resolving the wrong WorkTypeGroup and disabling the deliver tab).
    const coverageMethodId = deliveryGatewayMethodId ?? basketShippingMethodId;
    // Pre-highlight the already-booked slot in the calendar so the shopper sees their
    // current selection immediately without having to scroll to find it.
    const initialSlot = confirmedSlot?.window
        ? { startTime: confirmedSlot.window.split('--')[0] ?? '', endTime: confirmedSlot.window.split('--')[1] ?? '' }
        : undefined;

    // Format "2026-12-01T10:00:00Z--2026-12-01T13:00:00Z" → "Mon 1 Dec · 10:00–13:00"
    const slotDisplay = confirmedSlot?.window
        ? (() => {
              const [start, end] = confirmedSlot.window.split('--');
              if (!start || !end) return confirmedSlot.window;
              const startDate = new Date(start);
              const endDate = new Date(end);
              const tz = confirmedSlot.timezone ?? 'UTC';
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
              const endTime = endDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
              return `${dateStr} · ${startTime}–${endTime}`;
          })()
        : null;

    const storeName = selectedStoreInfo?.name ?? cookieStoreName ?? cookieStoreId;

    // In address mode (no onContinue prop), only show when there's actual slot data to display.
    // In store mode (onContinue provided), always show so the shopper can pick a slot at checkout.
    if (!onContinue && !confirmedSlot && !isEditing) return null;

    return (
        <ToggleCard
            data-testid="checkout-store-slot-card"
            id="sf-toggle-card-delivery-slot"
            title={t('deliverySlots.checkoutSectionTitle', 'Store Delivery or Collection')}
            titleAs="h2"
            titleClassName="text-2xl font-bold tracking-tight text-card-foreground"
            editing={isEditing}
            onEdit={onEdit}
            editLabel={t('common.edit', 'Edit')}
            disableEdit={!isCompleted}>
            <ToggleCardEdit>
                <div className="flex flex-col gap-4 pt-2 pb-2">
                    {/* Inline StoreSlotPanel — full two-step flow (store picker → deliver/collect calendar). */}
                    {/* variant="inline" skips the Sheet wrapper; "Change" swaps content in-place. */}
                    {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
                    <Suspense fallback={null}>
                        <StoreSlotPanel
                            open={true}
                            onClose={() => {
                                /* no-op for inline variant */
                            }}
                            variant="inline"
                            initialMode={confirmedSlot?.mode ?? 'deliver'}
                            postalCode={postalCode}
                            basketId={basketId}
                            onBooked={handleBooked}
                            shippingMethodId={coverageMethodId}
                            initialSlot={initialSlot}
                            suppressAutoOpenLocator
                        />
                    </Suspense>

                    {/* Continue to Payment — enabled once slot confirmed */}
                    {onContinue && (
                        <div
                            data-checkout-mobile-bar
                            className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background px-6 py-4 lg:static lg:inset-auto lg:z-auto lg:w-full lg:border-0 lg:bg-transparent lg:p-0 lg:pt-2">
                            <Button type="button" disabled={!confirmedSlot} className="w-full" onClick={onContinue}>
                                {t('deliverySlots.continueToPayment', 'Continue to Payment')}
                            </Button>
                        </div>
                    )}
                </div>
            </ToggleCardEdit>

            <ToggleCardSummary>
                {confirmedSlot && storeName && (
                    <div className="space-y-1">
                        <p className="text-sm font-medium" data-testid="checkout-store-slot-name">
                            {storeName}
                        </p>
                        <p className="text-sm text-muted-foreground" data-testid="checkout-store-slot-window">
                            {`${confirmedSlot.mode === 'collect' ? t('deliverySlots.modeCollectAt', 'Collect at store') : t('deliverySlots.modeDeliverFrom', 'Deliver from store')} · `}
                            {slotDisplay}
                        </p>
                    </div>
                )}
            </ToggleCardSummary>
        </ToggleCard>
    );
}
