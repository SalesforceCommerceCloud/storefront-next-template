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

import { type ReactElement, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useTranslation } from 'react-i18next';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { formatCurrency } from '@/lib/currency';
import { useRateLimitCountdown } from '@/components/order-lookup/use-rate-limit-countdown';
import SchedulerDateSlotPicker, { type SchedulerSlot } from '@/components/scheduler/SchedulerDateSlotPicker';
import type { DeliverySlot } from '@/lib/delivery-slots/types';
import type { DeliverySlotAvailabilityResult, DeliverySlotReserveResult } from '../routes/resource.delivery-slots';
import type { DeliveryCoverageResult, DeliveryCoverageTerritory } from '../routes/resource.delivery-slots-coverage';
import type { DeliverySlotPricingResult } from '../routes/resource.delivery-slot-pricing';

interface DeliverySlotPickerProps {
    postalCode?: string;
    basketId?: string;
    shipmentId?: string;
    /** SFCC shipping method ID — coverage BFF resolves WorkTypeGroup from Core via SN_ShippingMethodId__c. */
    shippingMethodId?: string;
    preferredStoreId?: string;
    onSlotSelected: (slot: DeliverySlot, serviceAppointmentId: string, shippingMethodId: string) => void;
    onOpenMiniCart?: () => void;
    className?: string;
    /**
     * When true, the cleanup sendBeacon on unmount is suppressed. Set by the checkout
     * when the slot has been captured (heldDeliverySlotSaIdRef) so that advancing from
     * the shipping step to payment does not cancel the reservation.
     */
    checkoutOwnedRef?: React.RefObject<boolean>;
    /**
     * 'collect' bypasses the postal-code filter on the coverage BFF and resolves the
     * collect WorkTypeGroup instead of the delivery one. All territories are returned so
     * the shopper can pick any boutique for collection. Defaults to 'deliver'.
     */
    coverageMode?: 'deliver' | 'collect';
}

/**
 * Delivery slot picker with appointment-style calendar.
 * Uses SchedulerDateSlotPicker (shared with appointment scheduling) for
 * consistent look and feel. Handles coverage, territory selection,
 * pricing, and slot reservation.
 */
export default function DeliverySlotPicker({
    postalCode,
    basketId,
    shipmentId,
    shippingMethodId,
    preferredStoreId,
    onSlotSelected,
    onOpenMiniCart,
    className,
    checkoutOwnedRef,
    coverageMode,
}: DeliverySlotPickerProps): ReactElement | null {
    const { t, i18n } = useTranslation('extDeliverySlots');
    const { currency } = useSite();

    const coverageFetcher = useFetcher<DeliveryCoverageResult>();
    const availabilityFetcher = useFetcher<DeliverySlotAvailabilityResult>();
    const reserveFetcher = useFetcher<DeliverySlotReserveResult>();
    const pricingFetcher = useFetcher<DeliverySlotPricingResult>();
    const cancelFetcher = useFetcher();

    const [selectedTerritory, setSelectedTerritory] = useState<DeliveryCoverageTerritory | null>(null);
    const [selectedSlot, setSelectedSlot] = useState<SchedulerSlot | null>(null);
    const [bookingError, setBookingError] = useState<string | null>(null);
    const [selectedDate, setSelectedDate] = useState('');
    const [heldSaId, setHeldSaId] = useState<string | null>(null);
    const [holdExpiresAt, setHoldExpiresAt] = useState<string | null>(null);

    const coverageLoadedRef = useRef<string | null>(null);
    const heldSaIdRef = useRef<string | null>(null);
    heldSaIdRef.current = heldSaId;
    // Stable ref to onSlotSelected — prevents the reserve-success effect from re-firing
    // when the parent recreates the callback (e.g. basket update changes useCallback deps).
    const onSlotSelectedRef = useRef(onSlotSelected);
    onSlotSelectedRef.current = onSlotSelected;

    // Phase 1: load coverage when postalCode available
    useEffect(() => {
        if (!postalCode || coverageLoadedRef.current === postalCode) return;
        coverageLoadedRef.current = postalCode;
        const params = new URLSearchParams({ postalCode });
        if (basketId) params.set('basketId', basketId);
        if (shippingMethodId) params.set('shippingMethodId', shippingMethodId);
        if (coverageMode === 'collect') params.set('mode', 'collect');
        void coverageFetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [postalCode, basketId, shippingMethodId]);

    // Auto-select territory
    useEffect(() => {
        if (coverageFetcher.state !== 'idle' || !coverageFetcher.data?.success) return;
        const territories = coverageFetcher.data.territories ?? [];
        if (territories.length === 0 || selectedTerritory) return;
        const preferred = territories.find((terr) => terr.storeId === preferredStoreId);
        const autoSelected = preferred ?? (territories.length === 1 ? territories[0] : null);
        if (autoSelected) setSelectedTerritory(autoSelected);
    }, [coverageFetcher.state, coverageFetcher.data, preferredStoreId, selectedTerritory]);

    const resolvedGroupId = coverageFetcher.data?.workTypes?.[0]?.workTypeGroupId;

    // Phase 2: load slots when territory selected
    useEffect(() => {
        if (!selectedTerritory) return;
        if (selectedTerritory.allItemsInStock === false) {
            onOpenMiniCart?.();
            return;
        }
        const params = new URLSearchParams({ territoryId: selectedTerritory.id });
        if (resolvedGroupId) params.set('workTypeGroupId', resolvedGroupId);
        void availabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedTerritory?.id]);

    // Re-fetch availability only when a reservation error occurs (slot taken / capacity changed).
    useEffect(() => {
        if (!bookingError || !selectedTerritory) return;
        const params = new URLSearchParams({ territoryId: selectedTerritory.id });
        if (resolvedGroupId) params.set('workTypeGroupId', resolvedGroupId);
        void availabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bookingError]);

    // Countdown from holdExpiresAt using the existing useRateLimitCountdown hook.
    const holdSecondsRemaining = useMemo(() => {
        if (!holdExpiresAt) return undefined;
        return Math.max(0, Math.floor((new Date(holdExpiresAt).getTime() - Date.now()) / 1000));
    }, [holdExpiresAt]);
    const { remaining: holdSecondsLeft, done: holdExpired } = useRateLimitCountdown(holdSecondsRemaining);

    // Auto-cancel and reset when hold expires.
    useEffect(() => {
        if (!holdExpired || !heldSaId) return;
        void cancelFetcher.submit(
            { serviceAppointmentId: heldSaId },
            { method: 'POST', action: '/resource/delivery-slot-cancel', encType: 'application/json' }
        );
        setHeldSaId(null);
        setHoldExpiresAt(null);
        setSelectedSlot(null);
        setBookingError(t('deliverySlots.holdExpired'));
        // Notify checkout to clear its gate and cached SA ID — the hold is gone.
        window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [holdExpired]);

    // sendBeacon on unmount (SPA navigation away) — best-effort, no credentials needed.
    // Suppressed when checkoutOwnedRef.current is true: checkout has captured this SA ID
    // and the picker unmounting (e.g. shipping step collapsing on Continue) must not cancel it.
    useEffect(() => {
        // Capture ref values inside the effect so cleanup always sees the values
        // from when the effect ran, not the potentially stale values at cleanup time.
        const ownedRef = checkoutOwnedRef;
        return () => {
            const saId = heldSaIdRef.current;
            if (!saId) return;
            if (ownedRef?.current) return;
            navigator.sendBeacon('/resource/delivery-slot-cancel', JSON.stringify({ serviceAppointmentId: saId }));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Load pricing when basketId available
    useEffect(() => {
        if (!basketId || pricingFetcher.state !== 'idle' || pricingFetcher.data) return;
        const params = new URLSearchParams({ basketId });
        if (shipmentId) params.set('shipmentId', shipmentId);
        void pricingFetcher.load(`/resource/delivery-slot-pricing?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [basketId, shipmentId]);

    // Handle reservation response — fires exactly once per successful reservation.
    // onSlotSelected is accessed via ref (not in deps) to prevent re-firing when the
    // parent recreates the callback. heldSaId guard prevents duplicate calls.
    useEffect(() => {
        if (reserveFetcher.state !== 'idle' || !reserveFetcher.data) return;
        const result = reserveFetcher.data;
        if (result.success && selectedSlot && !heldSaIdRef.current) {
            const saId = result.serviceAppointmentId ?? '';
            setHeldSaId(saId);
            setHoldExpiresAt(result.holdExpiresAt ?? null);
            const workTypeId = selectedSlot.id?.split(':').at(-1) ?? '';
            const workType = coverageFetcher.data?.workTypes?.find((wt) => wt.id === workTypeId);
            const slot: DeliverySlot = {
                id: selectedSlot.id ?? `${selectedSlot.startTime}:${selectedSlot.endTime}`,
                startTime: selectedSlot.startTime,
                endTime: selectedSlot.endTime,
                availableCapacity: 1,
                fee: 0,
            };
            onSlotSelectedRef.current(slot, saId, workType?.shippingMethodId ?? '');
        } else if (!result.success) {
            setBookingError(
                result.error === 'SLOT_TAKEN'
                    ? t('deliverySlots.slotTaken')
                    : typeof result.error === 'string' && result.error.toLowerCase().includes('registered')
                      ? t('deliverySlots.signInRequired')
                      : t('deliverySlots.errorMessage')
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reserveFetcher.state, reserveFetcher.data, selectedSlot, coverageFetcher.data]);

    const handleConfirm = useCallback(
        (slot: SchedulerSlot) => {
            setSelectedSlot(slot);
            setBookingError(null);
            if (!selectedTerritory) return;
            const workTypeId = slot.id?.split(':').at(-1) ?? '';
            // Cancel existing hold before reserving a new one — prevents orphaned holds.
            if (heldSaId) {
                void fetch('/resource/delivery-slot-cancel', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ serviceAppointmentId: heldSaId }),
                });
                setHeldSaId(null);
            }
            // Clear the held SA ref before submitting a replacement so the reservation
            // response handler (which guards on !heldSaIdRef.current) can fire for the new hold.
            heldSaIdRef.current = null;
            void reserveFetcher.submit(
                {
                    schedStartTime: slot.startTime,
                    schedEndTime: slot.endTime,
                    territoryId: selectedTerritory.id,
                    workTypeId,
                },
                { method: 'POST', action: '/resource/delivery-slots', encType: 'application/json' }
            );
        },
        [selectedTerritory, reserveFetcher, heldSaId]
    );

    const isCoverageLoading = coverageFetcher.state === 'loading';
    const isSlotsLoading = availabilityFetcher.state === 'loading';
    const isReserving = reserveFetcher.state === 'submitting';
    const coverageData = coverageFetcher.data;
    const territories = coverageData?.territories ?? [];

    // Build price map from pricing fetcher
    const priceMap = pricingFetcher.data?.prices ?? {};

    // Build slots with price suffix from workType mapping
    const rawSlots = availabilityFetcher.data?.slots ?? [];
    const workTypes = coverageFetcher.data?.workTypes ?? [];
    const slots: SchedulerSlot[] = rawSlots.map((s) => {
        const slot = s as { startTime: string; endTime: string; id?: string };
        // Extract workTypeId from slot id format "startTime:endTime:workTypeId"
        const workTypeId = slot.id?.split(':').at(-1) ?? '';
        const wt = workTypes.find((w) => w.id === workTypeId);
        const methodId = wt?.shippingMethodId;
        const price = methodId !== undefined ? priceMap[methodId] : undefined;
        const priceSuffix =
            price === 0
                ? t('deliverySlots.freeDelivery')
                : price !== undefined
                  ? formatCurrency(price, i18n.language, currency)
                  : undefined;
        return { startTime: slot.startTime, endTime: slot.endTime, priceSuffix, id: slot.id };
    });

    if (isCoverageLoading) {
        return (
            <div className={`py-4 text-sm text-muted-foreground ${className ?? ''}`} aria-live="polite">
                {t('deliverySlots.loadingCoverage')}
            </div>
        );
    }

    if (!postalCode) return null;

    if (coverageData?.success === true && territories.length === 0) {
        return <p className="text-sm text-muted-foreground">{t('deliverySlots.notCovered')}</p>;
    }

    if (coverageData?.success === false) {
        return (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p className="font-medium text-destructive">{t('deliverySlots.errorTitle')}</p>
                <p className="text-muted-foreground">{t('deliverySlots.errorMessage')}</p>
            </div>
        );
    }

    return (
        <div className={className}>
            {/* Store selector */}
            {territories.length === 1 && selectedTerritory && (
                <p className="text-sm text-muted-foreground mb-4">
                    {t('deliverySlots.deliveredFrom', { store: selectedTerritory.name })}
                </p>
            )}
            {territories.length > 1 && (
                <div className="mb-4">
                    <label htmlFor="delivery-store-select" className="mb-1 block text-sm font-medium">
                        {t('deliverySlots.selectStore')}
                    </label>
                    <select
                        id="delivery-store-select"
                        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                        value={selectedTerritory?.id ?? ''}
                        onChange={(e) => {
                            const match = territories.find((territory) => territory.id === e.target.value);
                            if (match) {
                                setSelectedTerritory(match);
                                setSelectedSlot(null);
                                setBookingError(null);
                            }
                        }}>
                        <option value="">{t('deliverySlots.chooseStore')}</option>
                        {territories.map((territory) => (
                            <option key={territory.id} value={territory.id}>
                                {territory.name}
                            </option>
                        ))}
                    </select>
                    {selectedTerritory && (
                        <p className="mt-1 text-sm text-muted-foreground">
                            {t('deliverySlots.deliveredFrom', { store: selectedTerritory.name })}
                        </p>
                    )}
                </div>
            )}

            {/* Out-of-stock error */}
            {selectedTerritory?.allItemsInStock === false && (
                <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm mb-4">
                    <p className="text-destructive">
                        {t('deliverySlots.outOfStock', { store: selectedTerritory.name })}
                    </p>
                    {onOpenMiniCart && (
                        <button type="button" onClick={onOpenMiniCart} className="mt-2 underline text-sm">
                            {t('deliverySlots.reviewCart')}
                        </button>
                    )}
                </div>
            )}

            {/* Countdown banner when a slot is held */}
            {heldSaId && holdSecondsLeft > 0 && (
                <p
                    data-testid="delivery-slot-confirmed"
                    className="text-sm text-muted-foreground mb-2"
                    aria-live="polite">
                    {t('deliverySlots.holdCountdown', {
                        minutes: Math.floor(holdSecondsLeft / 60),
                        seconds: String(holdSecondsLeft % 60).padStart(2, '0'),
                    })}
                </p>
            )}

            {/* Calendar + time slots */}
            {selectedTerritory && selectedTerritory.allItemsInStock !== false && (
                <>
                    {isSlotsLoading ? (
                        <p className="text-sm text-muted-foreground" aria-live="polite">
                            {t('deliverySlots.loading')}
                        </p>
                    ) : (
                        <SchedulerDateSlotPicker
                            slots={slots}
                            timezone={availabilityFetcher.data?.timezone}
                            selectedSlot={selectedSlot}
                            onConfirm={handleConfirm}
                            bookingError={bookingError}
                            isConfirming={isReserving}
                            timesLabel={
                                coverageMode === 'collect'
                                    ? t('deliverySlots.collectStepTitle', 'Choose a Collect Window')
                                    : t('deliverySlots.stepTitle')
                            }
                            pickDateLabel={t('deliverySlots.loading')}
                            noSlotsLabel={t('deliverySlots.noSlots')}
                            selectedDate={selectedDate}
                            onDateSelect={setSelectedDate}
                        />
                    )}
                </>
            )}
        </div>
    );
}
