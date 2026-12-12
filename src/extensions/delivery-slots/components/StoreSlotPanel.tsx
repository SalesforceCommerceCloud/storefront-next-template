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
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
// UITarget may be tree-shaken after build-time transformTarget replacement —
// use a safe wrapper that handles the undefined case at runtime.
// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
import { UITarget as _UITarget } from '@/targets/ui-target';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const UITarget: typeof _UITarget = typeof _UITarget !== 'undefined' ? _UITarget : ((() => null) as any);
import { StoreSlotContext } from '../lib/store-slot-context';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import DeliverySlotSheet from './DeliverySlotSheet';
import type { SelectedStoreInfo, PickupContext } from '@/extensions/store-locator/stores/store-locator-store';

// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const StoreLocatorSheet = lazy(() => import('@/extensions/store-locator/components/header/store-locator-sheet'));

interface StoreSlotPanelProps {
    open: boolean;
    onClose: () => void;
    initialMode?: 'deliver' | 'collect';
    postalCode?: string;
    basketId?: string;
    pickupContext?: PickupContext;
    /** When 'inline', skip the Sheet wrapper and render content directly (e.g. checkout ToggleCardEdit). */
    variant?: 'sheet' | 'inline';
    /** Called when a slot is booked — used in inline variant to advance checkout step. */
    onBooked?: (saId: string) => void;
    /**
     * SFCC shipping method ID passed to coverage fetch so the route can resolve the correct
     * WorkTypeGroup via the gateway anchor (SN_ShippingMethodId__c match) instead of falling
     * back to standardWorkTypeGroupName config. Pass the checkout gateway radio method ID
     * (e.g. 'home-delivery-slots-usd') or the basket's current tier method ID.
     */
    shippingMethodId?: string;
    /** Override the sheet title shown in the slot-picking step. Defaults to the selected store name. */
    slotStepTitle?: string;
    /**
     * Suppress the automatic `openLocator()` call when entering the stores step.
     * Set this when a vertical provides its own UITarget store picker and the BOPIS
     * StoreLocatorSheet should never be shown (e.g. grocery delivery slots).
     */
    suppressAutoOpenLocator?: boolean;
    /**
     * Render a custom store picker in the stores step instead of the UITarget injection.
     * Use this when UITarget build-time injection is not available for the vertical.
     */
    renderStorePicker?: () => ReactElement | null;
    /**
     * Pre-selected slot from a prior booking (e.g. opened from a header pill that already
     * shows a booked slot). Forwarded to DeliverySlotSheet so the calendar opens at the
     * right date and the slot row is pre-highlighted.
     */
    initialSlot?: { startTime: string; endTime: string } | null;
}

/**
 * Two-step drawer: pick a store, then pick a delivery/collect slot.
 *
 * Step 'stores': renders the vertical's store-picker via UITarget. The
 *   store-picker calls `onStoreSelected` from StoreSlotContext to advance.
 * Step 'slots': renders DeliverySlotSheet with the chosen store injected
 *   as storeOverride, bypassing the store-locator global state.
 */
export default function StoreSlotPanel({
    open,
    onClose,
    initialMode,
    postalCode,
    basketId,
    variant = 'sheet',
    onBooked: onBookedProp,
    shippingMethodId,
    slotStepTitle,
    suppressAutoOpenLocator = false,
    renderStorePicker,
    initialSlot,
}: StoreSlotPanelProps): ReactElement {
    const { t } = useTranslation('extDeliverySlots');
    const [step, setStep] = useState<'stores' | 'slots'>('stores');
    const [localStore, setLocalStore] = useState<SelectedStoreInfo | null>(null);

    // Store-locator integration: "Choose boutique" button opens the existing store-locator
    // drawer (BoutiqueDirectory). After selection, useStoreSlotContext fires to advance step.
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const openLocator = useStoreLocator((s) => s.open);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const isLocatorOpen = useStoreLocator((s) => s.isOpen);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const closeLocator = useStoreLocator((s) => s.close);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const locatorSession = useStoreLocator((s) => s.session);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const selectedStoreInfo = useStoreLocator((s) => s.selectedStoreInfo);
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const setSelectedStoreInfo = useStoreLocator((s) => s.setSelectedStoreInfo);

    // Stable close callback — avoids unbound-method lint warning on the prop.
    const handleClose = useCallback(() => {
        onClose();
    }, [onClose]);

    // Reset state when panel closes
    useEffect(() => {
        if (!open) {
            setStep('stores');
            setLocalStore(null);
        }
    }, [open]);

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Auto-open the store locator when the panel opens, but only when no store is already
    // selected in Zustand. If selectedStoreInfo is set (from a prior session or BOPIS),
    // Effect 2 below will advance directly to the calendar — opening the locator here too
    // would cause a double-panel animation race.
    useEffect(() => {
        if (open && step === 'stores' && !localStore && !selectedStoreInfo && !suppressAutoOpenLocator) openLocator();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, step, selectedStoreInfo]);

    // Advance to step 2 when a store is selected via the StoreLocatorSheet, or when the panel
    // reopens with a store already in Zustand (preferred store / prior booking).
    // `open` in deps so the effect re-fires on each open even when selectedStoreInfo is unchanged.
    useEffect(() => {
        if (!open || step !== 'stores' || !selectedStoreInfo || localStore) return;
        setLocalStore(selectedStoreInfo);
        setStep('slots');
        closeLocator(locatorSession);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedStoreInfo, open]);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    const handleBooked = useCallback(
        async (saId: string) => {
            // writePreSelectedSlot is already called inside DeliverySlotSheet.
            // Sync localStore to the global Zustand coordinator so CheckoutStoreSlotCard
            // can read selectedStoreInfo via useStoreLocator even after SPA navigation.
            // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
            if (localStore) setSelectedStoreInfo(localStore);
            // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
            // Await onBookedProp so callers (e.g. CheckoutStoreSlotCard) can run async work
            // (delivery-slot-confirm) before the panel closes. Without this, the Promise is
            // dropped and the panel closes before the SFCC basket attributes are updated,
            // causing the order confirmation to show stale slot data.
            await Promise.resolve(onBookedProp?.(saId));
            handleClose();
        },
        [handleClose, localStore, onBookedProp, setSelectedStoreInfo]
    );

    const titleText =
        step === 'slots' && localStore
            ? (slotStepTitle ?? localStore.name ?? localStore.id)
            : t('deliverySlots.chooseStore', 'Choose a store');

    // Shared two-step content — used by both sheet and inline variants.
    // SheetTitle requires Dialog.Root context — use plain h3 for inline variant.
    const panelContent = (
        <>
            {variant === 'inline' ? (
                <div className="px-4 pt-4 pb-2">
                    <h3 className="text-foreground font-semibold">{titleText}</h3>
                </div>
            ) : (
                <SheetHeader className="px-4 pt-4">
                    <SheetTitle>{titleText}</SheetTitle>
                </SheetHeader>
            )}

            <div className="flex-1 overflow-y-auto px-4 pb-4">
                {step === 'stores' && (
                    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                    <StoreSlotContext.Provider
                        value={{
                            onStoreSelected: (info) => {
                                setLocalStore(info);
                                setStep('slots');
                            },
                        }}>
                        {/* Default: button to open the store-locator (BoutiqueDirectory) */}
                        {/* Hidden when renderStorePicker is provided — custom picker handles store selection */}
                        {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
                        {!renderStorePicker && (
                            <>
                                <button
                                    type="button"
                                    className="w-full rounded-md border border-border p-4 text-sm text-left hover:bg-muted/50"
                                    onClick={() => {
                                        openLocator();
                                    }}>
                                    {t('deliverySlots.chooseStore', 'Choose a store')}
                                </button>
                                {isLocatorOpen && (
                                    <Suspense fallback={null}>
                                        <StoreLocatorSheet
                                            key={locatorSession}
                                            open
                                            onOpenChange={(o: boolean) => {
                                                if (!o) closeLocator(locatorSession);
                                            }}
                                        />
                                    </Suspense>
                                )}
                            </>
                        )}
                        {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
                        {/* Vertical override: register branded store picker (sheet variant only) */}
                        {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
                        {renderStorePicker ? (
                            renderStorePicker()
                        ) : (
                            <UITarget targetId="sfcc.delivery-slots.store-picker" />
                        )}
                        {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
                    </StoreSlotContext.Provider>
                )}

                {step === 'slots' && (
                    // grid override: SchedulerDateSlotPicker uses lg:grid-cols-[...] which overflows a narrow panel.
                    // Force single-column so the calendar fits within the sheet width.
                    // Note: overflow-x removed to allow position:sticky on the slot panel footer.
                    <div className="min-w-0 flex flex-col flex-1 min-h-0 [&_.grid:not(.grid-cols-7)]:!grid-cols-1">
                        {/* Slot calendar — always rendered; DeliverySlotSheet disables the
                            Deliver tab internally when postal code is missing or not in boutique
                            coverage. Collect mode never requires a home shipping address
                            (shopper travels to the boutique — same as BOPIS). */}
                        {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
                        {/* @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS */}
                        <DeliverySlotSheet
                            postalCode={postalCode}
                            basketId={basketId}
                            initialMode={initialMode ?? 'collect'}
                            storeOverride={localStore}
                            onBooked={handleBooked}
                            shippingMethodId={shippingMethodId}
                            initialSlot={initialSlot}
                            onChangeStore={() => {
                                // Clear Zustand so Effect 2 (selectedStoreInfo watcher)
                                // doesn't skip the store picker on the next open.
                                setSelectedStoreInfo(null);
                                setStep('stores');
                                setLocalStore(null);
                                // Always open the locator on explicit user action — suppressAutoOpenLocator only gates the mount effect.
                                openLocator();
                            }}
                        />
                        {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
                    </div>
                )}
            </div>
        </>
    );

    // Inline variant: render content directly without Sheet (e.g. checkout ToggleCardEdit).
    if (variant === 'inline') {
        return <div>{panelContent}</div>;
    }

    return (
        <Sheet
            open={open}
            onOpenChange={(isOpen: boolean) => {
                if (!isOpen) {
                    handleClose();
                }
            }}>
            <SheetContent className="w-full md:w-1/3 md:max-w-1/3 p-0">{panelContent}</SheetContent>
        </Sheet>
    );
}
