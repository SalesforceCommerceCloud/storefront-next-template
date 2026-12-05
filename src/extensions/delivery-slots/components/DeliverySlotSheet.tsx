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

import { type ReactElement, useState, useEffect, useCallback, useRef } from 'react';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useTranslation } from 'react-i18next';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { formatCurrency } from '@/lib/currency';
import { UITarget } from '@/targets/ui-target';
import SchedulerDateSlotPicker, { type SchedulerSlot } from '@/components/scheduler/SchedulerDateSlotPicker';
import { writePreSelectedSlot } from '../lib/pre-selected-slot-cookie';
import type { DeliveryCoverageResult } from '../routes/resource.delivery-slots-coverage';
import type { DeliverySlotAvailabilityResult, DeliverySlotReserveResult } from '../routes/resource.delivery-slots';
import type { DeliverySlotPricingResult } from '../routes/resource.delivery-slot-pricing';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';

type DeliveryMode = 'deliver' | 'collect';

interface DeliverySlotSheetProps {
    postalCode?: string;
    basketId?: string;
    className?: string;
    onBooked?: (slotId: string) => void;
    /** Initial mode tab — defaults to 'deliver'. */
    initialMode?: DeliveryMode;
    /**
     * Called when the shopper taps "Change" in the store header.
     * The parent (StoreSlotPanel) is responsible for clearing selectedStoreInfo.
     */
    onChangeStore?: () => void;
    /** Override selectedStoreInfo from store-locator state (used by StoreSlotPanel). */
    storeOverride?: SelectedStoreInfo | null;
    /**
     * SFCC shipping method ID forwarded to the coverage fetch so the route resolves the
     * WorkTypeGroup via the gateway anchor (SN_ShippingMethodId__c) rather than the
     * standardWorkTypeGroupName config fallback. Pass the checkout gateway radio method ID.
     */
    shippingMethodId?: string;
}

/**
 * Pre-checkout delivery slot sheet.
 * Shown before the shopper enters checkout — lets them choose a delivery
 * or collect window early so checkout can pre-fill the selection.
 *
 * Mode tab visibility:
 *   - "Deliver" only shown when the store covers the shopper's postal code.
 *   - "Collect" always shown.
 */
export default function DeliverySlotSheet({
    postalCode,
    basketId,
    className,
    onBooked,
    initialMode,
    onChangeStore,
    storeOverride,
    shippingMethodId,
}: DeliverySlotSheetProps): ReactElement | null {
    const { t, i18n } = useTranslation('extDeliverySlots');
    const { currency } = useSite();
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const storeLocatorInfo = useStoreLocator((s) => s.selectedStoreInfo);
    const selectedStoreInfo = storeOverride !== undefined ? storeOverride : storeLocatorInfo;

    const [mode, setMode] = useState<DeliveryMode>(initialMode ?? 'deliver');
    const [coverageChecked, setCoverageChecked] = useState(false);
    const [deliverySupported, setDeliverySupported] = useState(false);
    const [selectedSlot, setSelectedSlot] = useState<SchedulerSlot | null>(null);
    const [selectedDate, setSelectedDate] = useState('');
    const [bookingError, setBookingError] = useState<string | null>(null);
    const [booked, setBooked] = useState(false);

    const coverageFetcher = useFetcher<DeliveryCoverageResult>();
    const collectCoverageFetcher = useFetcher<DeliveryCoverageResult>();
    const availabilityFetcher = useFetcher<DeliverySlotAvailabilityResult>();
    const collectAvailabilityFetcher = useFetcher<DeliverySlotAvailabilityResult>();
    const reserveFetcher = useFetcher<DeliverySlotReserveResult>();
    const pricingFetcher = useFetcher<DeliverySlotPricingResult>();

    // Track whether collect availability has been fetched for the current territory + group.
    const collectAvailabilityLoadedRef = useRef<string | null>(null);

    // ── SFCC pricing (shipping method prices from basket) ─────────────────────
    useEffect(() => {
        if (!basketId || pricingFetcher.state !== 'idle' || pricingFetcher.data) return;
        void pricingFetcher.load(`/resource/delivery-slot-pricing?basketId=${basketId}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [basketId]);

    // ── Coverage check ────────────────────────────────────────────────────────
    useEffect(() => {
        // Collect mode skips postal-code gating — no shipping address required for in-store pickup.
        if ((!postalCode && initialMode !== 'collect') || !selectedStoreInfo) return;
        const params = new URLSearchParams(postalCode ? { postalCode } : {});
        if (basketId) params.set('basketId', basketId);
        // shippingMethodId enables the coverage route to resolve the correct WorkTypeGroup
        // via the gateway anchor (SN_ShippingMethodId__c match) instead of the name fallback.
        if (shippingMethodId) params.set('shippingMethodId', shippingMethodId);
        // Collect mode skips postal-code gating on the server — shopper picks up at any boutique.
        if (initialMode === 'collect') params.set('mode', 'collect');
        // Include storeId to bust the fetcher GET cache when the store changes — without it,
        // switching boutiques with the same postalCode returns a stale cached response.
        params.set('storeId', selectedStoreInfo.id);
        void coverageFetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [postalCode, selectedStoreInfo?.id, shippingMethodId]);

    // Track which store the collect coverage was last fetched for — the state !== idle / .data guard
    // alone would skip re-fetches when the store changes (cached .data from previous store).
    const collectCoverageFetchedForRef = useRef<string | null>(null);

    // ── Collect coverage — always fetch to get collect WorkTypeGroup even when initialMode='deliver'
    useEffect(() => {
        if (!selectedStoreInfo) return;
        // Re-fetch when the store changes even if .data is already populated (old store's data).
        if (collectCoverageFetchedForRef.current === selectedStoreInfo.id && collectCoverageFetcher.data) return;
        collectCoverageFetchedForRef.current = selectedStoreInfo.id;
        const params = new URLSearchParams(postalCode ? { postalCode } : {});
        if (basketId) params.set('basketId', basketId);
        params.set('mode', 'collect');
        params.set('storeId', selectedStoreInfo.id);
        void collectCoverageFetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [postalCode, selectedStoreInfo?.id]);

    useEffect(() => {
        if (coverageFetcher.state !== 'idle' || !coverageFetcher.data) return;
        const territories = coverageFetcher.data.territories ?? [];
        // Narrow to the selected store's territory — another boutique may cover the postal
        // code but the user has chosen a specific store; only that store's territory counts.
        const relevantTerritories = selectedStoreInfo?.id
            ? territories.filter((terr) => terr.storeId === selectedStoreInfo.id)
            : territories;
        setDeliverySupported(relevantTerritories.length > 0);
        setCoverageChecked(true);
        // Don't auto-switch — let the UI show disabled Deliver tab with explanation instead.
    }, [coverageFetcher.state, coverageFetcher.data, selectedStoreInfo?.id]);

    // ── Slot availability for deliver mode ────────────────────────────────────
    const allTerritories = coverageFetcher.data?.territories ?? [];
    const territory = selectedStoreInfo?.id
        ? allTerritories.find((terr) => terr.storeId === selectedStoreInfo.id)
        : allTerritories[0];
    const workTypeGroupId = coverageFetcher.data?.workTypes?.[0]?.workTypeGroupId;

    useEffect(() => {
        if (mode !== 'deliver' || !territory) return;
        const params = new URLSearchParams({ territoryId: territory.id });
        if (workTypeGroupId) params.set('workTypeGroupId', workTypeGroupId);
        void availabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, territory?.id]);

    // ── Collect WorkTypeGroup — derived from dedicated collect coverage fetcher ─
    // Using a separate fetcher ensures collect WorkTypes are found even when initialMode='deliver'.
    // Use collect coverage territory directly — mode=collect skips postal code filtering so
    // it always returns territories. No fallback to deliver territory (different WorkTypeGroup).
    const collectTerritory = collectCoverageFetcher.data?.territories?.[0];
    const collectWorkType = collectCoverageFetcher.data?.workTypes?.find((wt) =>
        wt.shippingMethodId.toLowerCase().includes('collect')
    );
    const collectWorkTypeGroupId = collectWorkType?.workTypeGroupId;

    // ── Slot availability for collect mode ────────────────────────────────────
    useEffect(() => {
        if (mode !== 'collect' || !collectTerritory || !collectWorkTypeGroupId) return;
        const cacheKey = `${collectTerritory.id}:${collectWorkTypeGroupId}`;
        if (collectAvailabilityLoadedRef.current === cacheKey) return;
        collectAvailabilityLoadedRef.current = cacheKey;
        const params = new URLSearchParams({
            territoryId: collectTerritory.id,
            workTypeGroupId: collectWorkTypeGroupId,
        });
        void collectAvailabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, collectTerritory?.id, collectWorkTypeGroupId]);

    // ── Reservation response ──────────────────────────────────────────────────
    useEffect(() => {
        if (reserveFetcher.state !== 'idle' || !reserveFetcher.data) return;
        const result = reserveFetcher.data;
        if (result.success && selectedSlot) {
            const saId = result.serviceAppointmentId ?? '';
            const workTypeId = selectedSlot.id?.split(':').at(-1) ?? '';
            const workType = coverageFetcher.data?.workTypes?.find((wt) => wt.id === workTypeId);
            writePreSelectedSlot(
                saId,
                `${selectedSlot.startTime}--${selectedSlot.endTime}`,
                workType?.shippingMethodId ?? '',
                mode,
                selectedStoreInfo?.id ?? undefined,
                reserveFetcher.data?.holdExpiresAt ?? undefined,
                selectedStoreInfo?.name ?? undefined,
                activeTimezone ?? undefined
            );
            setBooked(true);
            onBooked?.(saId);
        } else if (!result.success) {
            setBookingError(
                result.error === 'SLOT_TAKEN'
                    ? t('deliverySlots.slotTaken')
                    : result.error === 'CUSTOMER_BOOKING_LIMIT_REACHED'
                      ? t('deliverySlots.bookingLimitReached')
                      : t('deliverySlots.errorMessage')
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reserveFetcher.state, reserveFetcher.data]);

    const handleConfirm = useCallback(
        (slot: SchedulerSlot) => {
            setSelectedSlot(slot);
            setBookingError(null);
            if (!territory) return;
            const workTypeId = slot.id?.split(':').at(-1) ?? '';
            void reserveFetcher.submit(
                { schedStartTime: slot.startTime, schedEndTime: slot.endTime, territoryId: territory.id, workTypeId },
                { method: 'POST', action: '/resource/delivery-slots', encType: 'application/json' }
            );
        },
        [territory, reserveFetcher]
    );

    // ── Mode tab switch ───────────────────────────────────────────────────────
    const handleModeSwitch = useCallback(
        (nextMode: DeliveryMode) => {
            if (nextMode === mode) return;
            setMode(nextMode);
            setSelectedSlot(null);
            setSelectedDate('');
            setBookingError(null);
        },
        [mode]
    );

    if (!selectedStoreInfo) {
        return (
            <div className={className}>
                {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
                <UITarget targetId="sfcc.delivery-slots.store-picker" />
            </div>
        );
    }

    if (booked) {
        return (
            <div
                data-testid="delivery-slot-confirmed"
                className={`rounded-md border border-border p-4 text-sm ${className ?? ''}`}>
                <p className="font-medium">{t('deliverySlots.slotBooked', 'Slot booked')}</p>
                {selectedSlot && (
                    <p className="text-muted-foreground">
                        {new Date(selectedSlot.startTime).toLocaleString(i18n.language)}
                    </p>
                )}
            </div>
        );
    }

    const rawDeliverySlots = availabilityFetcher.data?.slots ?? [];
    const rawCollectSlots = collectAvailabilityFetcher.data?.slots ?? [];
    const isLoadingDeliverySlots = availabilityFetcher.state === 'loading';
    const isLoadingCollectSlots = collectAvailabilityFetcher.state === 'loading';
    const isReserving = reserveFetcher.state === 'submitting';

    // Map SFCC basket shipping price → priceSuffix per slot window.
    // Uses shippingMethodId passed through from Core WorkType.SN_ShippingMethodId__c via the BFF.
    const priceMap = pricingFetcher.data?.prices ?? {};

    const toSchedulerSlots = (raw: typeof rawDeliverySlots): SchedulerSlot[] =>
        raw.map((s) => {
            const methodId = s.shippingMethodId;
            const price = methodId ? priceMap[methodId] : undefined;
            return {
                startTime: s.startTime,
                endTime: s.endTime,
                id: s.id,
                priceSuffix:
                    price === 0
                        ? t('deliverySlots.freeDelivery', 'Free')
                        : price !== undefined
                          ? formatCurrency(price, i18n.language, currency)
                          : undefined,
            };
        });

    const deliverySlots = toSchedulerSlots(rawDeliverySlots);
    const collectSlots = toSchedulerSlots(rawCollectSlots);

    const activeSlots = mode === 'deliver' ? deliverySlots : collectSlots;
    const isLoadingActiveSlots = mode === 'deliver' ? isLoadingDeliverySlots : isLoadingCollectSlots;
    const activeTimezone =
        mode === 'deliver' ? availabilityFetcher.data?.timezone : collectAvailabilityFetcher.data?.timezone;

    return (
        <div className={className}>
            {/* Store header */}
            <div className="mb-3 flex items-center justify-between">
                <span className="text-sm font-medium">{selectedStoreInfo.name ?? selectedStoreInfo.id}</span>
                {onChangeStore ? (
                    <button
                        type="button"
                        onClick={onChangeStore}
                        className="text-sm underline text-muted-foreground hover:text-foreground">
                        {t('deliverySlots.changeStore', 'Change')}
                    </button>
                ) : (
                    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                    <UITarget targetId="sfcc.delivery-slots.store-picker" />
                )}
            </div>

            {/* Delivery / Collect mode tabs */}
            {coverageChecked && (
                <div className="mb-4 flex flex-col gap-1.5">
                    <div
                        role="tablist"
                        aria-label={t('deliverySlots.checkoutSectionTitle', 'Delivery mode')}
                        className="flex gap-2">
                        {/* Deliver tab — always shown; disabled when postal code not covered */}
                        <button
                            role="tab"
                            type="button"
                            aria-selected={mode === 'deliver'}
                            disabled={!deliverySupported}
                            onClick={() => {
                                if (deliverySupported) handleModeSwitch('deliver');
                            }}
                            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                                mode === 'deliver' && deliverySupported
                                    ? 'bg-foreground text-background'
                                    : 'border border-border text-muted-foreground hover:border-foreground'
                            } disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-border`}>
                            {t('deliverySlots.modeDeliver', 'Deliver')}
                        </button>
                        <button
                            role="tab"
                            type="button"
                            aria-selected={mode === 'collect'}
                            onClick={() => {
                                handleModeSwitch('collect');
                            }}
                            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                                mode === 'collect'
                                    ? 'bg-foreground text-background'
                                    : 'border border-border text-muted-foreground hover:border-foreground'
                            }`}>
                            {t('deliverySlots.modeCollect', 'Collect')}
                        </button>
                    </div>
                    {/* Not-covered message below tabs when delivery unavailable */}
                    {!deliverySupported && (
                        <p className="text-xs text-muted-foreground">
                            {t('deliverySlots.deliveryNotAvailable', 'Delivery not available for your address')}
                        </p>
                    )}
                </div>
            )}

            {/* Collect: no collect WorkTypeGroup found in coverage response */}
            {mode === 'collect' && !collectWorkTypeGroupId && !isLoadingCollectSlots && coverageChecked && (
                <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">
                    {t('deliverySlots.collectNotAvailable', 'Collect slot booking is not available from this store.')}
                </p>
            )}

            {/* Slot calendar — shared for deliver and collect */}
            {(mode === 'deliver' || (mode === 'collect' && collectWorkTypeGroupId)) && (
                <>
                    {isLoadingActiveSlots ? (
                        <p className="text-sm text-muted-foreground" aria-live="polite">
                            {t('deliverySlots.loading')}
                        </p>
                    ) : (
                        <SchedulerDateSlotPicker
                            slots={activeSlots}
                            timezone={activeTimezone}
                            selectedSlot={selectedSlot}
                            onConfirm={handleConfirm}
                            bookingError={bookingError}
                            isConfirming={isReserving}
                            timesLabel={t('deliverySlots.stepTitle')}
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
