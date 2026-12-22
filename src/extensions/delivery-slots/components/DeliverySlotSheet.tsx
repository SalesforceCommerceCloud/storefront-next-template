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
import { useHref } from 'react-router';
import { createPortal } from 'react-dom';
import { Store } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useAuth } from '@/providers/auth';
import { bindAuthContext } from '@/lib/auth/context-binding';
import type { AppConfig } from '@/types/config';
import { formatCurrency } from '@/lib/currency';
import { UITarget as _UITarget } from '@/targets/ui-target';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const UITarget: typeof _UITarget = typeof _UITarget !== 'undefined' ? _UITarget : ((() => null) as any);
import SchedulerDateSlotPicker, { type SchedulerSlot } from '@/components/scheduler/SchedulerDateSlotPicker';
import { getPreConfirmedCache, readPreSelectedSlot, writePreSelectedSlot } from '../lib/pre-selected-slot-cookie';
import type { DeliveryCoverageResult } from '../routes/resource.delivery-slots-coverage';
import type { DeliverySlotAvailabilityResult, DeliverySlotReserveResult } from '../routes/resource.delivery-slots';
import type { DeliverySlotPricingResult } from '../routes/resource.delivery-slot-pricing';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';

type DeliveryMode = 'deliver' | 'collect';
const UNCONFIRMED_HOLDS_KEY = 'sfcc:delivery-slot-unconfirmed-holds';
type UnconfirmedHold = { serviceAppointmentId: string; authVersion?: string; holdExpiresAt?: string };
let memoryUnconfirmedHolds: UnconfirmedHold[] = [];
const resolvedUnconfirmedHoldIds = new Set<string>();

interface DeliverySlotSheetProps {
    portalTarget?: HTMLElement | null;
    editorOpen?: boolean;
    reservationEpoch?: number;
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
    /**
     * Pre-selected slot from a prior booking. When provided, the calendar opens at the
     * slot's date and the matching slot row is pre-highlighted.
     */
    initialSlot?: { startTime: string; endTime: string } | null;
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
    initialSlot,
    portalTarget,
    reservationEpoch,
    editorOpen = true,
}: DeliverySlotSheetProps): ReactElement | null {
    const { t, i18n } = useTranslation('extDeliverySlots');
    const cancelHref = useHref('/resource/delivery-slot-cancel');
    const { currency } = useSite();
    const appConfig = useConfig() as AppConfig;
    const authVersion = useAuth()?.authContextVersion;
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const storeLocatorInfo = useStoreLocator((s) => s.selectedStoreInfo);
    const selectedStoreInfo = storeOverride !== undefined ? storeOverride : storeLocatorInfo;

    const [mode, setMode] = useState<DeliveryMode>(initialMode ?? 'deliver');
    const [enteredPostalCode, setEnteredPostalCode] = useState('');
    const [submittedPostalCode, setSubmittedPostalCode] = useState('');
    const [deliveryRetry, setDeliveryRetry] = useState(0);
    const deliveryInputDirty = !postalCode && enteredPostalCode.trim() !== submittedPostalCode;
    const deliveryPostalCode = (postalCode || submittedPostalCode).trim();
    const deliveryKey = JSON.stringify([
        selectedStoreInfo?.id,
        deliveryPostalCode,
        shippingMethodId,
        basketId,
        deliveryRetry,
    ]);
    const [resolvedDelivery, setResolvedDelivery] = useState<{ key: string; supported: boolean; failed: boolean }>();
    const deliveryRequest = useRef<{ key: string; previousData: DeliveryCoverageResult | undefined } | undefined>(
        undefined
    );
    const deliverySupported =
        !deliveryInputDirty && resolvedDelivery?.key === deliveryKey && resolvedDelivery.supported;
    const coverageChecked = !deliveryInputDirty && resolvedDelivery?.key === deliveryKey;
    const [selectedSlot, setSelectedSlot] = useState<SchedulerSlot | null>(null);
    // Seed the date from initialSlot (prior booking) so the picker opens at the right day.
    const [selectedDate, setSelectedDate] = useState(() => initialSlot?.startTime?.slice(0, 10) ?? '');
    const [bookingError, setBookingError] = useState<string | null>(null);
    const [booked, setBooked] = useState(false);
    const postcodeEdited = useRef(false);
    const previousPostcodeScope = useRef({ basketId, storeId: selectedStoreInfo?.id });

    useEffect(() => {
        const previous = previousPostcodeScope.current;
        const storeId = selectedStoreInfo?.id;
        const changedScope = Boolean(
            (previous.basketId && previous.basketId !== basketId) || (previous.storeId && previous.storeId !== storeId)
        );
        previousPostcodeScope.current = { basketId, storeId };
        if (changedScope) postcodeEdited.current = false;
        else if (postcodeEdited.current) return;

        const saved = basketId && storeId ? readPreSelectedSlot() : null;
        const savedPostalCode =
            saved?.mode === 'deliver' && saved.basketId === basketId && saved.storeId === storeId
                ? (saved.postalCode ?? '')
                : '';
        setEnteredPostalCode(savedPostalCode);
        setSubmittedPostalCode(savedPostalCode);
    }, [basketId, selectedStoreInfo?.id]);

    const coverageFetcher = useFetcher<DeliveryCoverageResult>();
    const collectCoverageFetcher = useFetcher<DeliveryCoverageResult>();
    const availabilityFetcher = useFetcher<DeliverySlotAvailabilityResult>();
    const collectAvailabilityFetcher = useFetcher<DeliverySlotAvailabilityResult>();
    const reserveFetcher = useFetcher<DeliverySlotReserveResult>();
    const pricingFetcher = useFetcher<DeliverySlotPricingResult>();
    const pricingRequest = useRef<{ scope: string; previousData?: DeliverySlotPricingResult } | null>(null);
    const [resolvedPricingScope, setResolvedPricingScope] = useState<string>();
    // Each opening owns its pricing and any reservation it submits, including history-driven openings.
    const editorSession = useRef({ open: false, sequence: 0 });
    if (editorOpen && !editorSession.current.open) editorSession.current.sequence += 1;
    editorSession.current.open = editorOpen;
    const pricingScope = JSON.stringify([basketId, editorOpen, editorSession.current.sequence]);
    const [reconcilingReservation, setReconcilingReservation] = useState(false);
    const [recoveryBlocked, setRecoveryBlocked] = useState(false);
    const [recoveryRetry, setRecoveryRetry] = useState(0);
    const reconcilingRef = useRef(false);
    const currentAuthVersion = useRef(authVersion);
    currentAuthVersion.current = authVersion;
    const activeTimezone =
        mode === 'deliver' ? availabilityFetcher.data?.timezone : collectAvailabilityFetcher.data?.timezone;
    const reservationContext = JSON.stringify([
        editorOpen,
        editorSession.current.sequence,
        reservationEpoch,
        mode,
        selectedStoreInfo?.id,
        postalCode,
        enteredPostalCode,
        basketId,
        shippingMethodId,
        authVersion,
    ]);
    const reservation = useRef<{
        context: string;
        slot: SchedulerSlot;
        mode: DeliveryMode;
        storeId?: string;
        storeName?: string;
        shippingMethodId: string;
        timezone?: string;
        postalCode?: string;
        basketId?: string;
        previousData: DeliverySlotReserveResult | undefined;
        previousBooking: string;
        authVersion?: string;
    } | null>(null);

    useEffect(() => {
        let active = true;
        let holds: UnconfirmedHold[];
        try {
            const value = JSON.parse(sessionStorage.getItem(UNCONFIRMED_HOLDS_KEY) ?? '[]') as unknown;
            holds = Array.isArray(value) ? value : [];
            const remaining = holds.filter((hold) => !resolvedUnconfirmedHoldIds.has(hold.serviceAppointmentId));
            if (remaining.length !== holds.length) {
                if (remaining.length) sessionStorage.setItem(UNCONFIRMED_HOLDS_KEY, JSON.stringify(remaining));
                else sessionStorage.removeItem(UNCONFIRMED_HOLDS_KEY);
                holds = remaining;
            }
        } catch {
            holds = [];
        }
        const pending = Array.from(
            new Map(
                [...holds, ...memoryUnconfirmedHolds]
                    .filter((hold) => hold.authVersion === authVersion && hold.serviceAppointmentId)
                    .map((hold) => [hold.serviceAppointmentId, hold])
            ).values()
        );
        if (!pending.length) {
            setRecoveryBlocked(false);
            return;
        }
        setRecoveryBlocked(true);
        reconcilingRef.current = true;
        void Promise.all(
            pending.map(async (hold) => {
                if (hold.holdExpiresAt && Date.parse(hold.holdExpiresAt) <= Date.now())
                    return hold.serviceAppointmentId;
                try {
                    const response = await fetch(bindAuthContext(cancelHref, hold.authVersion), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ serviceAppointmentId: hold.serviceAppointmentId }),
                    });
                    const result = response.ok ? ((await response.json()) as { success?: boolean }) : null;
                    return result?.success ? hold.serviceAppointmentId : null;
                } catch {
                    return null;
                }
            })
        ).then((resolved) => {
            if (!active || currentAuthVersion.current !== authVersion) return;
            const completed = new Set(resolved.filter((id): id is string => Boolean(id)));
            completed.forEach((id) => resolvedUnconfirmedHoldIds.add(id));
            memoryUnconfirmedHolds = memoryUnconfirmedHolds.filter((hold) => !completed.has(hold.serviceAppointmentId));
            try {
                const latest = JSON.parse(sessionStorage.getItem(UNCONFIRMED_HOLDS_KEY) ?? '[]') as UnconfirmedHold[];
                const remaining = latest.filter((hold) => !completed.has(hold.serviceAppointmentId));
                if (remaining.length) sessionStorage.setItem(UNCONFIRMED_HOLDS_KEY, JSON.stringify(remaining));
                else sessionStorage.removeItem(UNCONFIRMED_HOLDS_KEY);
                const blocked = [...remaining, ...memoryUnconfirmedHolds].some(
                    (hold) => hold.authVersion === authVersion
                );
                setRecoveryBlocked(blocked);
                setBookingError(blocked ? t('deliverySlots.errorMessage') : null);
            } catch {
                const blocked = memoryUnconfirmedHolds.some((hold) => hold.authVersion === authVersion);
                setRecoveryBlocked(blocked);
                setBookingError(blocked ? t('deliverySlots.errorMessage') : null);
            }
            reconcilingRef.current = false;
        });
        return () => {
            active = false;
            reconcilingRef.current = false;
        };
    }, [authVersion, recoveryRetry, t, cancelHref]);

    // Track whether collect availability has been fetched for the current territory + group.
    const collectAvailabilityLoadedRef = useRef<string | null>(null);

    // A fresh opening and basket each require their own quote. Never render a prior quote while loading.
    useEffect(() => {
        if (!editorOpen) return;
        pricingRequest.current = { scope: pricingScope, previousData: pricingFetcher.data };
        const params = new URLSearchParams();
        if (basketId) params.set('basketId', basketId);
        void pricingFetcher.load(`/resource/delivery-slot-pricing${params.size ? `?${params}` : ''}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [basketId, editorOpen]);
    useEffect(() => {
        const request = pricingRequest.current;
        if (
            editorOpen &&
            request &&
            request.scope === pricingScope &&
            pricingFetcher.state === 'idle' &&
            pricingFetcher.data &&
            pricingFetcher.data !== request.previousData
        )
            setResolvedPricingScope(request.scope);
    }, [editorOpen, pricingScope, pricingFetcher.state, pricingFetcher.data]);

    // Reset only editor state on each open; the reservation owner must remain mounted.
    const wasEditorOpen = useRef(false);
    useEffect(() => {
        if (editorOpen && !wasEditorOpen.current) {
            setMode(initialMode ?? 'deliver');
            setSelectedDate(initialSlot?.startTime?.slice(0, 10) ?? '');
            setSelectedSlot(null);
            setBooked(false);
            setBookingError(null);
        }
        wasEditorOpen.current = editorOpen;
        // Initial props are sampled only at the start of an editor session.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editorOpen]);

    // ── Coverage check ────────────────────────────────────────────────────────
    useEffect(() => {
        if (!deliveryPostalCode || !selectedStoreInfo) return;
        const params = new URLSearchParams({ postalCode: deliveryPostalCode, mode: 'deliver' });
        if (basketId) params.set('basketId', basketId);
        if (shippingMethodId) params.set('shippingMethodId', shippingMethodId);
        params.set('storeId', selectedStoreInfo.id);
        deliveryRequest.current = { key: deliveryKey, previousData: coverageFetcher.data };
        void coverageFetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deliveryKey, shippingMethodId, basketId]);

    // Track which store the collect coverage was last fetched for — the state !== idle / .data guard
    // alone would skip re-fetches when the store changes (cached .data from previous store).
    const collectCoverageFetchedForRef = useRef<string | null>(null);

    // ── Collect coverage — always fetch to get collect WorkTypeGroup even when initialMode='deliver'
    useEffect(() => {
        if (!selectedStoreInfo) return;
        // Re-fetch when the store changes even if .data is already populated (old store's data).
        const collectRequestKey = JSON.stringify([selectedStoreInfo.id, deliveryRetry]);
        if (collectCoverageFetchedForRef.current === collectRequestKey && collectCoverageFetcher.data) return;
        collectCoverageFetchedForRef.current = collectRequestKey;
        const params = new URLSearchParams(postalCode ? { postalCode } : {});
        if (basketId) params.set('basketId', basketId);
        params.set('mode', 'collect');
        params.set('storeId', selectedStoreInfo.id);
        // Pass collectShippingMethodId so the coverage BFF resolves the correct collect WorkTypeGroup.
        const collectMethodId = appConfig.deliverySlots?.collectShippingMethodId;
        if (collectMethodId) params.set('shippingMethodId', collectMethodId);
        void collectCoverageFetcher.load(`/resource/delivery-slots-coverage?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [postalCode, selectedStoreInfo?.id, deliveryRetry]);

    useEffect(() => {
        const request = deliveryRequest.current;
        if (coverageFetcher.state !== 'idle' || !coverageFetcher.data || !request) return;
        if (request.key !== deliveryKey || coverageFetcher.data === request.previousData) return;
        const result = coverageFetcher.data;
        setResolvedDelivery({
            key: request.key,
            supported: Boolean(
                result.success && result.territories?.some((terr) => terr.storeId === selectedStoreInfo?.id)
            ),
            failed: !result.success,
        });
    }, [coverageFetcher.state, coverageFetcher.data, selectedStoreInfo?.id, deliveryKey]);

    // ── Slot availability for deliver mode ────────────────────────────────────
    const allTerritories = coverageChecked && deliverySupported ? (coverageFetcher.data?.territories ?? []) : [];
    const territory = selectedStoreInfo?.id
        ? allTerritories.find((terr) => terr.storeId === selectedStoreInfo.id)
        : allTerritories[0];
    // Find the deliver WorkType group — exclude ALL collect WorkTypes across currencies,
    // then prefer the WorkType whose shippingMethodId ends with the basket currency suffix
    // so that when a territory has both USD and GBP delivery WorkTypes the correct group
    // is used for slot availability and pricing. Falls back to any non-collect WorkType.
    const collectMethodId = appConfig.deliverySlots?.collectShippingMethodId ?? '';
    const currencySuffix = currency.toLowerCase(); // 'usd' or 'gbp'
    const deliverWorkTypes = (coverageFetcher.data?.workTypes ?? []).filter(
        (wt) =>
            (!collectMethodId || wt.shippingMethodId !== collectMethodId) &&
            !wt.shippingMethodId.toLowerCase().includes('collect')
    );
    const deliverWorkType =
        deliverWorkTypes.find((wt) => wt.shippingMethodId.toLowerCase().endsWith(currencySuffix)) ??
        deliverWorkTypes[0];
    const workTypeGroupId = deliverWorkType?.workTypeGroupId;

    const availabilityKey = JSON.stringify([deliveryKey, territory?.id, workTypeGroupId]);
    const [resolvedAvailabilityKey, setResolvedAvailabilityKey] = useState<string>();
    const availabilityRequest = useRef<
        { key: string; previousData: DeliverySlotAvailabilityResult | undefined } | undefined
    >(undefined);
    useEffect(() => {
        if (mode !== 'deliver' || !territory || !deliverySupported) return;
        const params = new URLSearchParams({ territoryId: territory.id });
        if (workTypeGroupId) params.set('workTypeGroupId', workTypeGroupId);
        availabilityRequest.current = { key: availabilityKey, previousData: availabilityFetcher.data };
        void availabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, availabilityKey, deliverySupported]);
    useEffect(() => {
        const request = availabilityRequest.current;
        if (availabilityFetcher.state !== 'idle' || !availabilityFetcher.data || !request) return;
        if (request.key !== availabilityKey || availabilityFetcher.data === request.previousData) return;
        setResolvedAvailabilityKey(request.key);
    }, [availabilityFetcher.state, availabilityFetcher.data, availabilityKey]);
    useEffect(() => {
        setSelectedSlot(null);
        setBookingError(null);
    }, [deliveryKey, deliveryInputDirty, selectedStoreInfo?.id]);

    // ── Collect WorkTypeGroup — derived from dedicated collect coverage fetcher ─
    // Using a separate fetcher ensures collect WorkTypes are found even when initialMode='deliver'.
    // Use collect coverage territory directly — mode=collect skips postal code filtering so
    // it always returns territories. No fallback to deliver territory (different WorkTypeGroup).
    const collectTerritory = collectCoverageFetcher.data?.territories?.find(
        (terr) => terr.storeId === selectedStoreInfo?.id
    );
    const collectWorkType = collectTerritory
        ? collectCoverageFetcher.data?.workTypes?.find((wt) => wt.shippingMethodId.toLowerCase().includes('collect'))
        : undefined;
    const collectWorkTypeGroupId = collectWorkType?.workTypeGroupId;
    const collectAvailabilityKey = JSON.stringify([
        selectedStoreInfo?.id,
        collectTerritory?.id,
        collectWorkTypeGroupId,
    ]);
    const [resolvedCollectAvailabilityKey, setResolvedCollectAvailabilityKey] = useState<string>();
    const collectAvailabilityRequest = useRef<
        { key: string; previousData: DeliverySlotAvailabilityResult | undefined } | undefined
    >(undefined);

    // ── Slot availability for collect mode ────────────────────────────────────
    useEffect(() => {
        if (mode !== 'collect' || !collectTerritory || !collectWorkTypeGroupId) return;
        const cacheKey = collectAvailabilityKey;
        if (collectAvailabilityLoadedRef.current === cacheKey) return;
        collectAvailabilityLoadedRef.current = cacheKey;
        const params = new URLSearchParams({
            territoryId: collectTerritory.id,
            workTypeGroupId: collectWorkTypeGroupId,
        });
        collectAvailabilityRequest.current = { key: cacheKey, previousData: collectAvailabilityFetcher.data };
        void collectAvailabilityFetcher.load(`/resource/delivery-slots?${params}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, collectAvailabilityKey]);
    useEffect(() => {
        const request = collectAvailabilityRequest.current;
        if (collectAvailabilityFetcher.state !== 'idle' || !collectAvailabilityFetcher.data || !request) return;
        if (request.key !== collectAvailabilityKey || collectAvailabilityFetcher.data === request.previousData) return;
        setResolvedCollectAvailabilityKey(request.key);
    }, [collectAvailabilityFetcher.state, collectAvailabilityFetcher.data, collectAvailabilityKey]);

    // ── Reservation response ──────────────────────────────────────────────────
    useEffect(() => {
        const submitted = reservation.current;
        if (
            reserveFetcher.state !== 'idle' ||
            !reserveFetcher.data ||
            !submitted ||
            reserveFetcher.data === submitted.previousData
        )
            return;
        reservation.current = null;
        const result = reserveFetcher.data;
        if (result.success) {
            const saId = result.serviceAppointmentId ?? '';
            if (submitted.context !== reservationContext) {
                // The hold exists even though the shopper changed context. Cancel it; if
                // cancellation cannot be confirmed, retain its original identity for recovery.
                reconcilingRef.current = true;
                setReconcilingReservation(true);
                void fetch(bindAuthContext(cancelHref, submitted.authVersion), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ serviceAppointmentId: saId }),
                })
                    .then(async (response) => {
                        const cancellation = response.ok ? ((await response.json()) as { success?: boolean }) : null;
                        if (!cancellation?.success) throw new Error('Cancellation not confirmed');
                    })
                    .catch(() => {
                        if (currentAuthVersion.current !== submitted.authVersion) return;
                        // Keep an unconfirmed hold separate from the booking cookie. The cart
                        // and checkout must never interpret stale context as a valid reservation.
                        const unresolved = {
                            serviceAppointmentId: saId,
                            authVersion: submitted.authVersion,
                            holdExpiresAt: result.holdExpiresAt,
                        };
                        memoryUnconfirmedHolds.push(unresolved);
                        try {
                            const pending = JSON.parse(
                                sessionStorage.getItem(UNCONFIRMED_HOLDS_KEY) ?? '[]'
                            ) as unknown;
                            const holds = Array.isArray(pending) ? pending : [];
                            sessionStorage.setItem(UNCONFIRMED_HOLDS_KEY, JSON.stringify([...holds, unresolved]));
                        } catch {
                            // The in-memory copy keeps recovery available across panel remounts.
                        }
                        setRecoveryBlocked(true);
                        if (
                            JSON.stringify([readPreSelectedSlot(), getPreConfirmedCache()]) ===
                            submitted.previousBooking
                        )
                            window.dispatchEvent(
                                new CustomEvent('sfcc:delivery-slot-state', { detail: { required: true } })
                            );
                    })
                    .finally(() => {
                        reconcilingRef.current = false;
                        setReconcilingReservation(false);
                    });
                return;
            }
            writePreSelectedSlot(
                saId,
                `${submitted.slot.startTime}--${submitted.slot.endTime}`,
                submitted.shippingMethodId,
                submitted.mode,
                submitted.storeId,
                reserveFetcher.data?.holdExpiresAt ?? undefined,
                submitted.storeName,
                submitted.timezone,
                submitted.postalCode,
                submitted.basketId
            );
            window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-booked'));
            setBooked(true);
            onBooked?.(saId);
        } else if (!result.success && submitted.context === reservationContext) {
            setBookingError(
                result.error === 'SLOT_TAKEN'
                    ? t('deliverySlots.slotTaken')
                    : result.error === 'CUSTOMER_BOOKING_LIMIT_REACHED'
                      ? t('deliverySlots.bookingLimitReached')
                      : t('deliverySlots.errorMessage')
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reserveFetcher.state, reserveFetcher.data, reservationContext, cancelHref]);

    const handleConfirm = useCallback(
        (slot: SchedulerSlot) => {
            if (reservation.current || reconcilingRef.current || recoveryBlocked) return;
            setSelectedSlot(slot);
            setBookingError(null);
            if (mode === 'deliver' && (!deliverySupported || resolvedAvailabilityKey !== availabilityKey)) return;
            if (mode === 'collect' && resolvedCollectAvailabilityKey !== collectAvailabilityKey) return;
            // Collect mode uses collectTerritory — deliver territory may be undefined when no postal
            // code has been entered (collect skips postal-code gating).
            const activeTerritory = mode === 'collect' ? collectTerritory : territory;
            if (!activeTerritory) return;
            const workTypeId = slot.id?.split(':').at(-1) ?? '';
            const workType = (mode === 'collect' ? collectCoverageFetcher.data : coverageFetcher.data)?.workTypes?.find(
                (wt) => wt.id === workTypeId
            );
            const attempt = {
                context: reservationContext,
                slot,
                mode,
                storeId: selectedStoreInfo?.id,
                storeName: selectedStoreInfo?.name,
                shippingMethodId: workType?.shippingMethodId ?? '',
                timezone: activeTimezone ?? undefined,
                postalCode: mode === 'deliver' ? deliveryPostalCode : undefined,
                basketId,
                previousData: reserveFetcher.data,
                previousBooking: JSON.stringify([readPreSelectedSlot(), getPreConfirmedCache()]),
                authVersion,
            };
            reservation.current = attempt;
            const failSubmission = () => {
                if (reservation.current !== attempt) return;
                reservation.current = null;
                setBookingError(t('deliverySlots.errorMessage'));
            };
            try {
                void Promise.resolve(
                    reserveFetcher.submit(
                        {
                            schedStartTime: slot.startTime,
                            schedEndTime: slot.endTime,
                            territoryId: activeTerritory.id,
                            workTypeId,
                        },
                        { method: 'POST', action: '/resource/delivery-slots', encType: 'application/json' }
                    )
                ).catch(failSubmission);
            } catch {
                failSubmission();
            }
        },
        [
            territory,
            collectTerritory,
            mode,
            reserveFetcher,
            deliverySupported,
            resolvedAvailabilityKey,
            availabilityKey,
            resolvedCollectAvailabilityKey,
            collectAvailabilityKey,
            reservationContext,
            selectedStoreInfo,
            coverageFetcher.data,
            collectCoverageFetcher.data,
            activeTimezone,
            deliveryPostalCode,
            basketId,
            authVersion,
            t,
            recoveryBlocked,
        ]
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

    useEffect(() => {
        setBooked(false);
        setSelectedSlot(null);
        setBookingError(null);
    }, [reservationEpoch]);

    const renderContent = (content: ReactElement) =>
        portalTarget === undefined ? content : portalTarget ? createPortal(content, portalTarget) : null;

    const recoveryNotice = recoveryBlocked && (
        <div role="alert" className="mb-3 text-sm text-destructive">
            <p>{t('deliverySlots.errorMessage')}</p>
            <button type="button" onClick={() => setRecoveryRetry((value) => value + 1)}>
                {t('deliverySlots.retryCoverage', 'Try again')}
            </button>
        </div>
    );
    if (!selectedStoreInfo) {
        return renderContent(
            <div className={className}>
                {recoveryNotice}
                {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
                <UITarget targetId="sfcc.delivery-slots.store-picker" />
            </div>
        );
    }

    if (booked) {
        return renderContent(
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

    const deliveryAvailabilityCurrent = deliverySupported && resolvedAvailabilityKey === availabilityKey;
    const rawDeliverySlots = deliveryAvailabilityCurrent ? (availabilityFetcher.data?.slots ?? []) : [];
    const collectAvailabilityCurrent = resolvedCollectAvailabilityKey === collectAvailabilityKey;
    const rawCollectSlots = collectAvailabilityCurrent ? (collectAvailabilityFetcher.data?.slots ?? []) : [];
    const isLoadingDeliverySlots =
        !coverageChecked ||
        (deliverySupported && (!deliveryAvailabilityCurrent || availabilityFetcher.state === 'loading'));
    const isLoadingCollectSlots =
        Boolean(collectWorkTypeGroupId) &&
        (!collectAvailabilityCurrent || collectAvailabilityFetcher.state === 'loading');
    const isReserving = reserveFetcher.state === 'submitting' || reconcilingReservation || recoveryBlocked;

    // Map SFCC basket shipping price → priceSuffix per slot window.
    // Uses shippingMethodId passed through from Core WorkType.SN_ShippingMethodId__c via the BFF.
    const priceMap = resolvedPricingScope === pricingScope ? (pricingFetcher.data?.prices ?? {}) : {};

    const toSchedulerSlots = (raw: typeof rawDeliverySlots): SchedulerSlot[] =>
        raw.map((s) => {
            const methodId = s.shippingMethodId;
            const price = methodId ? priceMap[methodId] : undefined;
            return {
                startTime: s.startTime,
                endTime: s.endTime,
                id: s.id,
                availableCapacity: s.availableCapacity,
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
    return renderContent(
        <div className={cn('flex flex-col flex-1 min-h-0', className)}>
            {recoveryNotice}
            {/* Delivery / Collect mode tabs — always rendered to avoid layout shift.
                Deliver tab is disabled while coverage is pending (deliverySupported is falsy). */}
            <div className="mb-4 flex flex-col gap-1.5">
                {!postalCode && (
                    <label className="flex flex-col gap-1 text-sm">
                        {t(
                            'deliverySlots.deliveryPostalCode',
                            i18n.language === 'en-US' ? 'Delivery ZIP code' : 'Delivery postcode'
                        )}
                        <span className="flex gap-2">
                            <input
                                className="min-w-0 flex-1 rounded-ui border border-border px-3 py-2"
                                value={enteredPostalCode}
                                onChange={(event) => {
                                    postcodeEdited.current = true;
                                    setEnteredPostalCode(event.target.value);
                                }}
                                autoComplete="postal-code"
                            />
                            <button
                                type="button"
                                disabled={!enteredPostalCode.trim()}
                                onClick={() => {
                                    const nextPostalCode = enteredPostalCode.trim();
                                    if (nextPostalCode === submittedPostalCode)
                                        setDeliveryRetry((current) => current + 1);
                                    else setSubmittedPostalCode(nextPostalCode);
                                }}>
                                {t('deliverySlots.checkDelivery', 'Check delivery')}
                            </button>
                        </span>
                    </label>
                )}
                <div
                    role="tablist"
                    aria-label={t('deliverySlots.checkoutSectionTitle', 'Delivery mode')}
                    className="flex gap-1 w-full">
                    {/* Deliver tab — always shown; disabled when postal code not covered */}
                    <button
                        role="tab"
                        type="button"
                        aria-selected={mode === 'deliver'}
                        disabled={!deliverySupported}
                        onClick={() => {
                            if (deliverySupported) handleModeSwitch('deliver');
                        }}
                        className={cn(
                            'flex-1 text-center rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                            mode === 'deliver' && deliverySupported
                                ? 'bg-foreground text-background'
                                : 'border border-border text-muted-foreground hover:border-foreground',
                            !deliverySupported && 'opacity-40 cursor-not-allowed hover:border-border'
                        )}>
                        {t('deliverySlots.modeDeliver', 'Deliver')}
                    </button>
                    <button
                        role="tab"
                        type="button"
                        aria-selected={mode === 'collect'}
                        onClick={() => {
                            handleModeSwitch('collect');
                        }}
                        className={cn(
                            'flex-1 text-center rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                            mode === 'collect'
                                ? 'bg-foreground text-background'
                                : 'border border-border text-muted-foreground hover:border-foreground'
                        )}>
                        {t('deliverySlots.modeCollect', 'Collect')}
                    </button>
                </div>
                {/* Not-covered message — only after coverage check AND fetcher is idle to avoid premature flash */}
                {!deliverySupported &&
                    coverageChecked &&
                    coverageFetcher.state === 'idle' &&
                    (resolvedDelivery?.failed ||
                        (collectCoverageFetcher.state === 'idle' && collectCoverageFetcher.data)) && (
                        <div className="text-xs text-muted-foreground">
                            {resolvedDelivery?.failed || !collectCoverageFetcher.data?.success
                                ? t('deliverySlots.errorMessage')
                                : !collectTerritory
                                  ? t(
                                        'deliverySlots.deliveryStoreUnavailable',
                                        'Delivery slot booking is not available from this store.'
                                    )
                                  : t('deliverySlots.deliveryNotAvailable', 'Delivery not available for your address')}
                            {(resolvedDelivery?.failed || !collectCoverageFetcher.data?.success) && (
                                <button
                                    type="button"
                                    className="ml-2 underline"
                                    onClick={() => setDeliveryRetry((current) => current + 1)}>
                                    {t('deliverySlots.retryCoverage', 'Try again')}
                                </button>
                            )}
                        </div>
                    )}
            </div>

            {/* Store card — below mode tabs */}
            <div className="mb-4 flex items-center justify-between gap-3 rounded-ui border border-border bg-muted/20 px-3 py-3">
                <div className="flex min-w-0 items-center gap-2">
                    {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
                    <Store className="size-4 shrink-0 text-tertiary" aria-hidden />
                    <div className="min-w-0">
                        <p className="mb-0.5 text-xs leading-none text-muted-foreground">
                            {t('deliverySlots.storeLabel', 'Store')}
                        </p>
                        <p className="truncate text-sm font-semibold">
                            {selectedStoreInfo.name ?? selectedStoreInfo.id}
                        </p>
                    </div>
                </div>
                {onChangeStore ? (
                    <button
                        type="button"
                        onClick={onChangeStore}
                        className="shrink-0 rounded-full border border-border px-3 py-1.5 text-sm transition-colors hover:bg-muted">
                        {t('deliverySlots.changeStore', 'Change')}
                    </button>
                ) : (
                    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                    <UITarget targetId="sfcc.delivery-slots.store-picker" />
                )}
            </div>
            {/* Optional store-change notice — empty by default, overridden per vertical */}
            {t('deliverySlots.changeStoreNotice', '') && (
                <p className="mb-3 text-xs text-muted-foreground">{t('deliverySlots.changeStoreNotice', '')}</p>
            )}

            {/* Collect: no collect WorkTypeGroup found in coverage response */}
            {mode === 'collect' &&
                !collectWorkTypeGroupId &&
                !isLoadingCollectSlots &&
                Boolean(collectCoverageFetcher.data) &&
                collectCoverageFetcher.state === 'idle' && (
                    <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">
                        {collectCoverageFetcher.data?.success
                            ? t(
                                  'deliverySlots.collectNotAvailable',
                                  'Collect slot booking is not available from this store.'
                              )
                            : t('deliverySlots.errorMessage')}
                    </p>
                )}

            {/* Slot calendar — shared for deliver and collect */}
            {((mode === 'deliver' && deliverySupported) || (mode === 'collect' && collectWorkTypeGroupId)) && (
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
                            mode={mode}
                            initialSlot={initialSlot}
                        />
                    )}
                </>
            )}
        </div>
    );
}
