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
import { isStoreCartReviewEnabled } from '@/lib/shopper-context/store-change-policy';
import { getBasketFulfillmentModes, wouldMixFulfillment } from '@/lib/cart/fulfillment-policy';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { type ReactElement, useCallback, useEffect, useRef, useState, Suspense, lazy } from 'react';
import { resourceRoutes } from '@/route-paths';
import { useItemFetcher } from '@/hooks/use-item-fetcher';
import PickupOrDeliveryDropdown from './pickup-or-delivery-dropdown';
import { usePickupAvailability } from '@/extensions/bopis/hooks/use-pickup-availability';
import { DELIVERY_OPTIONS, type DeliveryOption } from '@/extensions/bopis/constants';
import { useStoreLocator } from '@/extensions/store-locator/providers/store-locator';
import { useBasket } from '@/providers/basket';
import { useToast } from '@/components/toast';
import { useTranslation } from 'react-i18next';
import type { EnrichedProductItem } from '@/lib/product/product-utils';
import type { AppConfig } from '@/types/config';

// @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
const StoreSlotPanel = lazy(() => import('@/extensions/delivery-slots/components/StoreSlotPanel'));
// @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
import {
    readPreSelectedSlot,
    clearPreSelectedSlot,
    clearPreConfirmedCache,
} from '@/extensions/delivery-slots/lib/pre-selected-slot-cookie';
// @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

interface CartDeliveryOptionProps {
    product: EnrichedProductItem;
    isDeliveryOutOfStock: boolean;
}

/**
 * Renders the delivery option dropdown for cart items
 *
 * Handles:
 * - Determining current fulfillment based on shipment
 * - Checking Pickup inventory and consuming Delivery availability from the cart adapter
 * - Handling delivery option changes with form submission
 * - Opening store locator when pickup is selected without a store
 * - Showing toast notifications for errors
 *
 * @param props
 * @returns JSX element with PickupOrDeliveryDropdown component
 */
export default function CartDeliveryOption({
    product,
    isDeliveryOutOfStock,
}: CartDeliveryOptionProps): ReactElement | null {
    const selectedStoreInfo = useStoreLocator((s) => s.selectedStoreInfo);
    const openStoreLocator = useStoreLocator((s) => s.openChooser);
    const config = useConfig();
    const confirmedSwitchEnabled = isStoreCartReviewEnabled(config, useSite().currency);
    const basketContext = useBasket();
    const fetcher = useItemFetcher({ itemId: product.itemId, componentName: 'cart-delivery-option' });
    const { addToast } = useToast();
    const { t: tExtBopis } = useTranslation('extBopis');
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    const deliverySlotsEnabled = (config as AppConfig).deliverySlots?.enabled ?? false;
    // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
    const deliverySlotsMode = (config as AppConfig).deliverySlots?.mode ?? 'address';
    const [panelOpen, setPanelOpen] = useState(false);
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    // Always defined: overrides basket-derived value until basket updates (null = use currentFulfillment).
    const [localFulfillment, setLocalFulfillment] = useState<string | null>(null);

    // Calculate current fulfillment based on shipment
    const currentShipment = basketContext?.shipments?.find((s) => s.shipmentId === product?.shipmentId);
    // Base: pickup if shipment has a store, otherwise delivery.
    let currentFulfillment: string = currentShipment?.c_fromStoreId
        ? DELIVERY_OPTIONS.PICKUP
        : DELIVERY_OPTIONS.DELIVERY;
    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Override: in store mode, delivery-slot is the third state.
    currentFulfillment = currentShipment?.c_fromStoreId
        ? DELIVERY_OPTIONS.PICKUP
        : deliverySlotsEnabled && deliverySlotsMode === 'store'
          ? DELIVERY_OPTIONS.DELIVERY_SLOT
          : DELIVERY_OPTIONS.DELIVERY;
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
    const [deliveryTarget, setDeliveryTarget] = useState('');
    const activeIds = new Set(basketContext?.productItems?.map((item) => item.shipmentId));
    const deliveryGroups = (basketContext?.shipments ?? []).filter(
        (s) => !s.c_fromStoreId && activeIds.has(s.shipmentId)
    );
    const currentStoreId =
        typeof currentShipment?.c_fromStoreId === 'string' ? currentShipment.c_fromStoreId : undefined;
    // A basket collects from one store, so a delivery item joins the existing pickup store rather than the
    // preferred store; changing that store stays with the cart pickup group's owned change-store flow.
    const basketPickupShipmentIds = new Set(
        (basketContext?.shipments ?? []).filter((s) => s.c_fromStoreId).map((s) => s.shipmentId)
    );
    const basketPickupItem = basketContext?.productItems?.find(
        (item) => item.shipmentId && basketPickupShipmentIds.has(item.shipmentId) && item.inventoryId
    );
    const basketPickupShipment = basketContext?.shipments?.find((s) => s.shipmentId === basketPickupItem?.shipmentId);
    const basketPickupStore =
        basketPickupItem && typeof basketPickupShipment?.c_fromStoreId === 'string'
            ? { id: basketPickupShipment.c_fromStoreId, inventoryId: basketPickupItem.inventoryId }
            : null;
    // The `selectedStoreInfo` fallback must stay reference-identical: the out-of-stock check in
    // handleSubmitDeliveryOption detects "preferred store" with `pickupStore === selectedStoreInfo`.
    const pickupStore =
        currentStoreId && currentFulfillment === DELIVERY_OPTIONS.PICKUP
            ? { id: currentStoreId, inventoryId: product.inventoryId }
            : (basketPickupStore ?? selectedStoreInfo);
    // ProductItem has productId, and Partial<Product> may have id, so use whichever is available for pickup inventory.
    const productId: string =
        (product as { id?: string; productId?: string }).id || (product as { productId?: string }).productId || '';
    const productWithId = { ...product, id: productId };
    const isPickupOutOfStock = usePickupAvailability({
        product: productWithId,
        quantity: product?.quantity || 1,
        pickupStore,
    });

    /**
     * Opens the store locator when pickup is selected without a store.
     * - When a user switches from delivery to pickup, they must select a pickup store
     */
    const handleOpenStoreLocator = useCallback(() => {
        // Scope the store search to this item so the picker can augment/sort stores by whether they stock it.
        // Choosing a store only updates the shopper's preference; pickup needs a second explicit gesture.
        openStoreLocator({
            selectedStoreInfo: null,
            pickupContext: productId ? { productId, quantity: product.quantity ?? 1 } : undefined,
        });
    }, [product.quantity, productId, openStoreLocator]);

    // Handle show error toast on delivery-option switch (pickup - cart & vice versa) failure
    const lastHandledErrorRef = useRef<unknown>(null);
    useEffect(() => {
        if (fetcher.state !== 'idle' || !fetcher.data) return;
        const result = fetcher.data;
        if (result.success !== false && !result.error) return;
        if (lastHandledErrorRef.current === result) return;
        lastHandledErrorRef.current = result;

        const productName =
            (product as { name?: string }).name || (product as { productName?: string }).productName || '';
        const quantity = product?.quantity ?? 1;
        const errorMessage =
            config.pages.cart.allowMixedFulfillment === false &&
            result.error?.code === 'CONFLICT' &&
            result.error.message
                ? result.error.message
                : productName
                  ? tExtBopis('cart.deliveryOptionProductUnavailable', {
                        productName,
                        quantity,
                        interpolation: { escapeValue: false },
                    })
                  : tExtBopis('cart.deliveryOptionChangeError', {
                        error: result.error?.message || 'Unknown error',
                        interpolation: { escapeValue: false },
                    });
        addToast(errorMessage, 'error');
    }, [fetcher.data, fetcher.state, addToast, tExtBopis, product, config.pages.cart.allowMixedFulfillment]);

    const handleSubmitDeliveryOption = (option: string) => {
        // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
        if (option === DELIVERY_OPTIONS.DELIVERY_SLOT) {
            setLocalFulfillment(option);
            setPanelOpen(true);
            return;
        }
        // Switching away from slot mode — reset the local override and discard any pre-selected slot.
        setLocalFulfillment(null);
        clearPreSelectedSlot();
        clearPreConfirmedCache();
        window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-cleared'));
        // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

        // A preferred store that cannot supply this item is replaced via the chooser; a store already holding
        // the basket's pickup lines is never swapped here, so that case falls through to the out-of-stock toast.
        const preferredStoreUnavailable = isPickupOutOfStock && pickupStore === selectedStoreInfo;
        if (option === DELIVERY_OPTIONS.PICKUP && (!pickupStore?.id || preferredStoreUnavailable)) {
            handleOpenStoreLocator();
            return;
        }

        if (
            (option === DELIVERY_OPTIONS.PICKUP && isPickupOutOfStock) ||
            (option === DELIVERY_OPTIONS.DELIVERY && isDeliveryOutOfStock)
        ) {
            addToast(tExtBopis('deliveryOptions.pickupOrDelivery.outOfStockAtStore'), 'error');
            return;
        }
        const formData = new FormData();
        formData.append('itemId', product.itemId || '');
        formData.append('quantity', String(product.quantity ?? 1));
        formData.append('deliveryOption', option);
        if (option === DELIVERY_OPTIONS.DELIVERY && deliveryGroups.length > 1) {
            if (!deliveryTarget) return;
            if (deliveryTarget === '__new__') formData.append('deliveryDestination', 'new');
            else formData.append('targetShipmentId', deliveryTarget);
        }
        if (option === DELIVERY_OPTIONS.PICKUP) {
            const storeId = pickupStore?.id || '';
            const inventoryId = pickupStore?.inventoryId || '';
            if (!storeId || !inventoryId) {
                addToast(tExtBopis('cart.pickupStoreInfo.missingStoreIdOrInventoryIdError'), 'error');
                return;
            }
            formData.append('storeId', storeId);
            formData.append('inventoryId', inventoryId);
        }
        void fetcher.submit(formData, {
            method: 'PATCH',
            action: resourceRoutes.cartItemUpdate,
        });
    };

    // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
    // Address mode: slot selection happens at checkout, not the cart.
    // Hide the per-item dropdown entirely — items show standard delivery.
    if (deliverySlotsEnabled && deliverySlotsMode === 'address') return null;

    // Store mode: Radix DropdownMenuRadioGroup.onValueChange only fires on CHANGE, so
    // clicking the already-selected "Store Delivery or Collection" does nothing. Use a
    // plain button that directly calls setPanelOpen(true) — no dropdown re-click issue.
    if (deliverySlotsEnabled && deliverySlotsMode === 'store') {
        return (
            <>
                <button
                    type="button"
                    className="mb-1 flex w-fit items-center gap-1 bg-muted px-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                    onClick={() => setPanelOpen(true)}>
                    <span>🕐</span>
                    {tExtBopis('deliveryOptions.pickupOrDelivery.deliverySlot', 'Pick a Time Slot')}
                </button>
                {panelOpen && (
                    <Suspense
                        fallback={
                            // Visible panel skeleton so the shopper sees immediate feedback
                            // while the StoreSlotPanel chunk loads (~500ms first visit).
                            <div className="fixed inset-y-0 right-0 z-50 w-full border-l bg-background shadow-xl md:w-1/3 md:max-w-1/3" />
                        }>
                        <StoreSlotPanel
                            open={panelOpen}
                            onClose={() => {
                                setPanelOpen(false);
                                if (readPreSelectedSlot()) {
                                    window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-booked'));
                                } else {
                                    setLocalFulfillment(null);
                                }
                            }}
                            postalCode={basketContext?.shipments?.[0]?.shippingAddress?.postalCode ?? undefined}
                            basketId={basketContext?.basketId ?? undefined}
                            shippingMethodId={basketContext?.shipments?.[0]?.shippingMethod?.id ?? undefined}
                            pickupContext={productId ? { productId, quantity: product.quantity ?? 1 } : undefined}
                        />
                    </Suspense>
                )}
            </>
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS

    if (confirmedSwitchEnabled) {
        return (
            <span className="text-xs font-medium">
                {tExtBopis(
                    currentFulfillment === DELIVERY_OPTIONS.PICKUP
                        ? 'deliveryOptions.pickupOrDelivery.storePickupLabel'
                        : 'deliveryOptions.pickupOrDelivery.delivery'
                )}
            </span>
        );
    }

    const restrictOptions =
        config.pages.cart.allowMixedFulfillment === false && getBasketFulfillmentModes(basketContext).size < 2;
    return (
        <div className="space-y-2">
            {currentFulfillment === DELIVERY_OPTIONS.PICKUP && deliveryGroups.length > 1 && (
                <label className="block text-sm">
                    {tExtBopis('cart.deliveryDestination')}
                    <select
                        className="block w-full rounded border p-2"
                        value={deliveryTarget}
                        onChange={(event) => setDeliveryTarget(event.target.value)}>
                        <option value="">{tExtBopis('cart.chooseDeliveryDestination')}</option>
                        {deliveryGroups.map((group) => (
                            <option key={group.shipmentId} value={group.shipmentId}>
                                {[
                                    group.shippingAddress?.firstName,
                                    group.shippingAddress?.lastName,
                                    group.shippingAddress?.address1,
                                    group.shippingAddress?.postalCode,
                                ]
                                    .filter(Boolean)
                                    .join(', ') || group.shipmentId}
                            </option>
                        ))}
                        <option value="__new__">{tExtBopis('cart.newDeliveryDestination')}</option>
                    </select>
                </label>
            )}
            <PickupOrDeliveryDropdown
                value={(localFulfillment ?? currentFulfillment) as DeliveryOption}
                onChange={handleSubmitDeliveryOption}
                isPickupDisabled={
                    isPickupOutOfStock ||
                    (restrictOptions && wouldMixFulfillment(basketContext, 'pickup', product.itemId))
                }
                isDeliveryDisabled={
                    isDeliveryOutOfStock ||
                    (deliveryGroups.length > 1 && currentFulfillment === DELIVERY_OPTIONS.PICKUP && !deliveryTarget) ||
                    (restrictOptions && wouldMixFulfillment(basketContext, 'delivery', product.itemId))
                }
                // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                showDeliverySlot={deliverySlotsEnabled}
                // @sfdc-extension-line SFDC_EXT_DELIVERY_SLOTS
                isDeliverySlotDisabled={false}
                // @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS
                // Slots supersede BOPIS — hide pickup in both modes.
                // In store mode, hide standard delivery too (slot is the only path).
                showPickup={!deliverySlotsEnabled}
                showDelivery={!deliverySlotsEnabled || deliverySlotsMode !== 'store'}
                // @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS
            />
            {/* @sfdc-extension-block-start SFDC_EXT_DELIVERY_SLOTS */}
            {panelOpen && (
                <Suspense fallback={null}>
                    <StoreSlotPanel
                        open={panelOpen}
                        onClose={() => {
                            setPanelOpen(false);
                            // If no slot was booked, reset dropdown to basket-derived value.
                            if (readPreSelectedSlot()) {
                                window.dispatchEvent(new CustomEvent('sfcc:delivery-slot-booked'));
                            } else {
                                setLocalFulfillment(null);
                            }
                        }}
                        basketId={basketContext?.basketId ?? undefined}
                        shippingMethodId={basketContext?.shipments?.[0]?.shippingMethod?.id ?? undefined}
                        pickupContext={productId ? { productId, quantity: product.quantity ?? 1 } : undefined}
                    />
                </Suspense>
            )}
            {/* @sfdc-extension-block-end SFDC_EXT_DELIVERY_SLOTS */}
        </div>
    );
}
