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

import { isShippingMethodForShipment } from '@/lib/shipping/pickup-method';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { getCheckoutDeliveryShipment } from '@/lib/cart/shipments';
import { type FormEvent, useEffect, useMemo, useRef, useCallback, type MutableRefObject } from 'react';
import { useBasket } from '@/providers/basket';
import { isAddressEmpty } from '@/lib/address/address-utils';
import { getDefaultShippingMethod } from '@/lib/customer/profile-utils';
import { useCustomerProfile } from '@/hooks/checkout/use-customer-profile';
import type { ShopperBasketsV2 } from '@/scapi';
import type { CheckoutActionData } from '../types';
function useLatestRef<T>(value: T): MutableRefObject<T> {
    const ref = useRef(value);
    ref.current = value;
    return ref;
}

interface ShippingPromotion {
    calloutMsg?: string;
    promotionId?: string;
    promotionName?: string;
}

export interface ShippingMethod {
    id: string;
    name: string;
    description?: string;
    price: number;
    shippingPromotions?: ShippingPromotion[];
    deliveryWindow?: ShopperBasketsV2.schemas['DeliveryWindow'];
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    c_supportsDeliverySlots?: boolean;
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
}

interface UseShippingOptionsParams {
    onSubmit: (formData: FormData) => void;
    /**
     * Called for auto-submissions that should recalculate prices without advancing the step.
     * When provided and justEnteredAddress is true, the auto-submit uses this instead of onSubmit
     * so the shopper stays on the shipping options step to review and confirm.
     */
    onAutoSubmit?: (formData: FormData) => void;
    isLoading: boolean;
    actionData?: CheckoutActionData;
    shippingMethods?: ShopperBasketsV2.schemas['ShippingMethodResult'];
    isEditing: boolean;
    /**
     * True when the shopper just submitted a new shipping address. In this case the auto-submit
     * uses onAutoSubmit so the step stays open for the shopper to review the options.
     */
    justEnteredAddress?: boolean;
}

type SelectedMethod = NonNullable<
    NonNullable<ShopperBasketsV2.schemas['Basket']['shipments']>[number]
>['shippingMethod'];

export interface UseShippingOptionsReturn {
    availableShippingMethods: ShippingMethod[];
    selectedMethod: SelectedMethod;
    summaryMethod: ShippingMethod | undefined;
    defaultShippingMethodId: string | undefined;
    isGuest: boolean;
    hideChangeForGuest: boolean;
    isUpcomingStep: boolean;
    getDiscountedPrice: (basePrice: number) => number;
    handleSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

export function useShippingOptions({
    onSubmit,
    onAutoSubmit,
    isLoading,
    actionData: _actionData,
    shippingMethods,
    isEditing,
    justEnteredAddress,
}: UseShippingOptionsParams): UseShippingOptionsReturn {
    const cart = useBasket();
    const customerProfile = useCustomerProfile();
    const { site } = useSite();
    const deliveryShipment = getCheckoutDeliveryShipment(cart);

    const availableShippingMethods: ShippingMethod[] = useMemo(
        () =>
            shippingMethods?.applicableShippingMethods?.filter(
                (method): method is NonNullable<typeof method> & { id: string; name: string; price: number } =>
                    Boolean(
                        method.id &&
                            method.name &&
                            typeof method.price === 'number' &&
                            !Number.isNaN(method.price) &&
                            isShippingMethodForShipment(method, deliveryShipment, {
                                pickupCurrencies: site?.supportedCurrencies,
                            })
                    )
            ) || [],
        [shippingMethods?.applicableShippingMethods, deliveryShipment, site?.supportedCurrencies]
    );

    const shippingDiscount = useMemo(() => {
        const shippingItem =
            cart?.shippingItems?.find((item) => item.shipmentId === deliveryShipment?.shipmentId) ??
            (cart?.shippingItems?.length === 1 && !cart.shippingItems[0]?.shipmentId
                ? cart.shippingItems[0]
                : undefined);
        const adjustment = shippingItem?.priceAdjustments?.[0];
        if (!adjustment?.appliedDiscount) return undefined;
        return adjustment.appliedDiscount;
    }, [cart?.shippingItems, deliveryShipment?.shipmentId]);

    const getDiscountedPrice = useCallback(
        (basePrice: number): number => {
            if (!shippingDiscount) return basePrice;
            switch (shippingDiscount.type) {
                case 'free':
                    return 0;
                case 'percentage':
                    return basePrice * (1 - (shippingDiscount.amount ?? 0));
                case 'amount':
                    return Math.max(0, basePrice - (shippingDiscount.amount ?? 0));
                case 'fixed_price':
                    return shippingDiscount.amount ?? basePrice;
                default:
                    return basePrice;
            }
        },
        [shippingDiscount]
    );

    const selectedMethod = deliveryShipment?.shippingMethod;

    // Drives the summary display: resolves only when the applied method is offerable for the address.
    const summaryMethod: ShippingMethod | undefined = useMemo(() => {
        if (!selectedMethod?.id) return undefined;
        return availableShippingMethods.find((m) => m.id === selectedMethod.id);
    }, [selectedMethod, availableShippingMethods]);

    // Require both a method and an address so a pre-applied method can't open the stage early.
    const hasConfirmedMethod = !!selectedMethod && !isAddressEmpty(deliveryShipment?.shippingAddress);

    const isGuest = !customerProfile?.customer?.customerId;
    const hideChangeForGuest = isGuest && !hasConfirmedMethod;
    const isUpcomingStep = !isEditing && !hasConfirmedMethod;

    const defaultShippingMethodId = getDefaultShippingMethod(
        availableShippingMethods,
        summaryMethod,
        shippingMethods?.defaultShippingMethodId
    );

    const hasPromotions = useMemo(
        () => availableShippingMethods.some((m) => m.shippingPromotions?.length),
        [availableShippingMethods]
    );

    const onSubmitRef = useLatestRef(onSubmit);
    const onAutoSubmitRef = useLatestRef(onAutoSubmit);
    const hasAutoSubmitted = useRef(false);

    useEffect(() => {
        // Auto-submit when no offerable method is selected or promotional prices need recalculation.
        // An applied method excluded from the available list must never be resubmitted.
        const needsPriceRecalculation = summaryMethod?.id && hasPromotions && !shippingDiscount;

        // For returning customers who haven't just entered an address: auto-select the default
        // method and advance the step (silent, no UI needed).
        // For shoppers who just entered an address or when promotions need recalculating:
        // use the recalculation path (prices update, step stays open for review).
        const shouldAutoSubmit = customerProfile || needsPriceRecalculation || (!summaryMethod?.id && hasPromotions);

        if (
            isEditing &&
            shouldAutoSubmit &&
            availableShippingMethods.length > 0 &&
            !hasAutoSubmitted.current &&
            !isLoading &&
            (!summaryMethod?.id || needsPriceRecalculation)
        ) {
            hasAutoSubmitted.current = true;

            const isDefaultValid =
                defaultShippingMethodId &&
                availableShippingMethods.some((method) => method.id === defaultShippingMethodId);
            // Re-submit the already-selected method when recalculating; otherwise pick the default.
            const methodIdToSubmit = needsPriceRecalculation
                ? summaryMethod?.id
                : isDefaultValid
                  ? defaultShippingMethodId
                  : availableShippingMethods[0]?.id;

            if (methodIdToSubmit) {
                const formData = new FormData();
                formData.append('shippingMethodId', methodIdToSubmit);
                // Use the recalculation path (no step advance) in two cases:
                // - Shopper just entered a new address: needs to review options with correct prices.
                // - Prices are stale (method selected but priceAdjustments not yet computed): update
                //   prices without closing the form so the shopper can review and confirm.
                // For returning customers with no method selected yet: advance the step silently.
                const autoSubmit = justEnteredAddress || needsPriceRecalculation ? onAutoSubmitRef.current : undefined;
                if (autoSubmit) {
                    autoSubmit(formData);
                } else {
                    onSubmitRef.current(formData);
                }
            }
        }

        if (!isEditing) {
            hasAutoSubmitted.current = false;
        }
    }, [
        isEditing,
        summaryMethod?.id,
        defaultShippingMethodId,
        isLoading,
        customerProfile,
        availableShippingMethods,
        hasPromotions,
        shippingDiscount,
        justEnteredAddress,
        onSubmitRef,
        onAutoSubmitRef,
    ]);

    const handleSubmit = useCallback(
        (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const formData = new FormData(e.currentTarget);
            onSubmitRef.current(formData);
        },
        [onSubmitRef]
    );

    return {
        availableShippingMethods,
        selectedMethod,
        summaryMethod,
        defaultShippingMethodId,
        isGuest,
        hideChangeForGuest,
        isUpcomingStep,
        getDiscountedPrice,
        handleSubmit,
    };
}
