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
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router';
import { useAuthFetcher as useFetcher } from '@/hooks/use-auth-fetcher';
import { useNavigate } from '@/hooks/use-navigate';
import { useTranslation } from 'react-i18next';
import { notifyProductAdded } from '@/hooks/added-to-cart-store';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import type { ShopperProducts, ShopperBasketsV2 } from '@/scapi';
import { useToast } from '@/components/toast';
import { resourceRoutes } from '@/route-paths';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import { usePickup } from '@/extensions/bopis/context/pickup-context';
import { usePickupInventory } from '@/extensions/bopis/context/pickup-inventory';
import { getStoreIdForBasketItem } from '@/extensions/bopis/lib/basket-utils';
import { isSelectedDeliveryOptionValid } from '@/extensions/bopis/lib/product-actions';
import { getPickupStoreFromMap } from '@/extensions/bopis/lib/store-utils';
// @sfdc-extension-block-end SFDC_EXT_BOPIS
import { useBasket, useBasketUpdater } from '@/providers/basket';
import { setMiniCartOpen } from '@/hooks/mini-cart-store';
import { registerPendingCartMutation, unregisterPendingCartMutation } from '@/hooks/cart-mutation-toast-store';
import { useAuth } from '@/providers/auth';
import { getItemFetcherKey, useItemFetcher } from '@/hooks/use-item-fetcher';
import { isProductSet, isProductBundle } from '@/lib/product/product-utils';
import { hasPurchasablePrice } from '@/lib/product/price-utils';
import { getQuantityRules, isValidQuantity } from '@/lib/product/quantity';
// @sfdc-extension-line SFDC_EXT_BOPIS
import { FULFILLMENT_OPTION_IDS } from '@/types/fulfillment';
import { type SelectedFulfillmentOption } from '@/components/fulfillment/types';
import { useAnalytics } from '../use-analytics';
import {
    getEffectiveStockLevel,
    getEffectiveInventory,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    getInventoryForResolvedSelection,
    // @sfdc-extension-line SFDC_EXT_BOPIS
    hasDeferredAvailability,
    isInStock as isProductInStock,
} from '@/lib/product/inventory-utils';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { useStoreEntryAdd } from '@/extensions/store-locator/hooks/use-store-entry-add';
import { useScapiFetcher } from '@/hooks/use-scapi-fetcher';
import { useContextDegraded } from '@/hooks/use-context-degraded';
interface ProductSelectionValues {
    product: ShopperProducts.schemas['Product'];
    variant?: ShopperProducts.schemas['Variant'];
    quantity: number;
}

interface UseProductActionsProps {
    product: ShopperProducts.schemas['Product'];
    isChildProduct?: boolean;
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    mode?: 'add' | 'edit';
    /** Clears transient BOPIS state when deferred availability hides PDP fulfillment choices. */
    clearDeferredPickupSelection?: boolean;
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    /** Current variant (null/undefined if no variant selected) - optional, defaults to undefined */
    currentVariant?: ShopperProducts.schemas['Variant'] | null | undefined;
    /** Open the mini-cart after a single-item add. Set false for inline controls that show a toast. */
    openMiniCartOnAdd?: boolean;
    /**
     * With `openMiniCartOnAdd`, open the mini-cart even when the added-to-cart toast is enabled
     * (the toast otherwise takes precedence). Default `false`.
     */
    preferMiniCartOverToast?: boolean;
    initialQuantity?: number;
    maxQuantity?: number; // Max quantity allowed (for bonus products, etc.)
    itemId?: string; // Cart item ID for update operations
    skipInventoryValidation?: boolean; // Skip inventory/orderable validation in canAddToCart (for wishlist)
    /**
     * Skip the price-availability check in `canAddToCart`. By default a product with no price for
     * the active currency cannot be added to cart (an explicit price of 0 is still allowed). Set
     * this to `true` for items that are intentionally free and priced elsewhere — e.g. promotional
     * bonus products, or bundle children that are charged at the parent bundle price.
     */
    allowMissingPrice?: boolean;
    /**
     * Fetch the selected SKU's authoritative inventory (site + per-store) when the current variant
     * was resolved client-side from `product.variants[]` and carries no own `inventory` object.
     *
     * Only the footwear PDP sets this (via `ProductViewProvider`), where size/width resolve without
     * a navigation, so the loader never re-fetches the selected SKU and `product` stays the master.
     * Every other surface either navigates (loader re-fetches the exact SKU) or hydrates the variant
     * itself (Quick Add), so this defaults to `false` and adds no extra request there.
     */
    hydrateVariantInventory?: boolean;
    initialFulfillmentSelection?: SelectedFulfillmentOption;
    /** Selected product options, retained with the resolved SKU through store selection. */
    optionItems?: Array<{ optionId: string; optionValueId: string }>;
}

/**
 * Manages cart operations, inventory validation, and loading states for products.
 * Internally determines the current variant based on URL parameters and manages quantity state.
 *
 * @example Basic usage in ProductInfo
 * ```tsx
 * const {
 *   isAddingToOrUpdatingCart,
 *   canAddToCart,
 *   handleAddToCart,
 *   quantity,
 *   setQuantity,
 * } = useProductActions({
 *   product,
 * });
 *
 * // Simple call - no parameters needed!
 * await handleAddToCart();
 * ```
 *
 * @example Product sets and bundles
 * ```tsx
 * const { handleProductSetAddToCart, handleProductBundleAddToCart } =
 *   useProductActions({ product: parentProduct });
 *
 * await handleProductSetAddToCart(selectedProducts);
 * await handleProductBundleAddToCart(quantity, childSelections);
 * ```
 *
 * @param props - Configuration object
 * @param props.product - Product data from Commerce Cloud
 * @param props.isChildProduct - Whether this is a child product (for sets/bundles). Defaults to false.
 * @param props.currentVariant - Current variant (null/undefined if no variant selected) - optional, defaults to undefined
 * @returns State, validation flags, and action handlers
 */
export function useProductActions({
    product,
    isChildProduct: _isChildProduct = false,
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    mode = 'add',
    clearDeferredPickupSelection = false,
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    currentVariant,
    initialQuantity,
    openMiniCartOnAdd = true,
    preferMiniCartOverToast = false,
    maxQuantity,
    itemId,
    skipInventoryValidation = false,
    allowMissingPrice = false,
    hydrateVariantInventory = false,
    initialFulfillmentSelection,
    optionItems,
}: UseProductActionsProps) {
    const { t } = useTranslation();
    const location = useLocation();
    const navigate = useNavigate();
    const isProductASet = isProductSet(product);
    const isProductABundle = isProductBundle(product);

    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    const storeEntry = useStoreEntryAdd();
    const [isAddingToOrUpdatingCart, setIsAddingToOrUpdatingCart] = useState(false);
    const hasHandledWishlistResponseRef = useRef(false);
    const [quantity, setQuantity] = useState(initialQuantity ?? getQuantityRules(product).min);
    const [fulfillmentSelection, setFulfillmentSelection] = useState<SelectedFulfillmentOption | undefined>(
        initialFulfillmentSelection
    );
    // @sfdc-extension-line SFDC_EXT_BOPIS
    const pickupContext = usePickup();

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const inventoryForResolvedSelection = getInventoryForResolvedSelection(product, currentVariant);
    const hasDeferredAvailabilityForSelection = hasDeferredAvailability(inventoryForResolvedSelection);
    const removePickupItem = pickupContext?.removeItem;

    useEffect(() => {
        // The picker is hidden for deferred availability, so its usual delivery-selection
        // synchronization cannot clear stale pickup metadata.
        if (clearDeferredPickupSelection && mode === 'add' && hasDeferredAvailabilityForSelection) {
            setFulfillmentSelection((selection) =>
                selection?.optionId === FULFILLMENT_OPTION_IDS.PICKUP
                    ? { optionId: FULFILLMENT_OPTION_IDS.DELIVERY }
                    : selection
            );
            removePickupItem?.(product.id);
            if (currentVariant?.productId && currentVariant.productId !== product.id) {
                removePickupItem?.(currentVariant.productId);
            }
        }
    }, [
        clearDeferredPickupSelection,
        hasDeferredAvailabilityForSelection,
        mode,
        removePickupItem,
        product.id,
        currentVariant?.productId,
    ]);
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    // Get basket data for update operations.
    // Auto-load is only required in edit mode (itemId present): we need the full basket to look up the existing item,
    // its pickup store, and the current bundle child items. In add mode, the server action is the authoritative source
    // for delivery-option/BOPIS validation, so we don't need to trigger a basket fetch on PDP mount.
    const basket = useBasket({ autoLoad: itemId !== undefined });
    const basketProductItems = basket?.productItems || [];

    // Toast notifications
    const { addToast } = useToast();
    const appConfig = useConfig();
    const addedToCartToastEnabled = appConfig.features?.addedToCartToast?.enabled ?? false;
    const getProductImageUrl = () =>
        product.imageGroups?.find((g) => g.viewType === 'small')?.images?.[0]?.link ??
        product.imageGroups?.[0]?.images?.[0]?.link ??
        null;
    // @sfdc-extension-line SFDC_EXT_BOPIS
    const { t: tBopis } = useTranslation('extBopis');
    const cartAction = { itemId };
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    cartAction.itemId ??= storeEntry.owner;
    const cartFetcherKey = getItemFetcherKey(cartAction.itemId, 'product-cart-actions');
    const cartFetcher = useItemFetcher({ itemId: cartAction.itemId, componentName: 'product-cart-actions' });
    const resumedAddRef = useRef(false);
    const authContextVersion = useAuth()?.authContextVersion;
    const multipleItemsFetcher = useFetcher();
    const bundleFetcher = useItemFetcher({ itemId, componentName: 'product-bundle-actions' });
    const wishlistFetcher = useFetcher();
    const analytics = useAnalytics();

    // @sfdc-extension-line SFDC_EXT_BOPIS
    const productId = currentVariant?.productId || product.id;
    // @sfdc-extension-line SFDC_EXT_BOPIS
    const streamedInventory = usePickupInventory(currentVariant?.productId ?? product.id);

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    // Get pickup store for this basket item (if in edit mode with itemId)
    const basketPickupStore = useMemo(() => {
        const pickupStoreId = getStoreIdForBasketItem(basket, itemId);
        return getPickupStoreFromMap(pickupStoreId, pickupContext?.pickupStores);
    }, [basket, itemId, pickupContext?.pickupStores]);

    // Check if pickup is selected for this product
    // Priority: existing basket item pickup store (basketPickupStore) OR pending pickup selection in context
    // Pickup is stored by product.id (master) in DeliveryOptions; for variants, also check product.id
    const isPickupSelected = useMemo(() => {
        if (basketPickupStore) return true;
        const items = pickupContext?.pickupBasketItems;
        if (!items) return false;
        return items.has(productId) || items.has(product.id);
    }, [basketPickupStore, pickupContext?.pickupBasketItems, productId, product.id]);

    // Calculate store inventory ID based on delivery option
    // Priority: existing basket item pickup store (basketPickupStore) OR pending pickup selection in context
    const storeInventoryId = useMemo(() => {
        if (!isPickupSelected) return undefined;
        if (basketPickupStore?.inventoryId) return basketPickupStore.inventoryId;
        const pickupInfo =
            pickupContext?.pickupBasketItems?.get(productId) ?? pickupContext?.pickupBasketItems?.get(product.id);
        return pickupInfo?.inventoryId;
    }, [isPickupSelected, basketPickupStore, pickupContext?.pickupBasketItems, productId, product.id]);
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    // Selected-SKU inventory hydration.
    //
    // Footwear resolves size/width entirely client-side from `product.variants[]` (no navigation,
    // so the loader never re-fetches the selected SKU). Those variant summaries carry a per-SKU
    // `orderable` flag but no own `inventory` object, and `product` stays the master -- whose
    // site/store inventory is a different SKU's signal. To validate the *selected* SKU for both
    // delivery quantity and per-store pickup, fetch its authoritative availability on demand. This
    // only runs when `hydrateVariantInventory` is set (footwear PDP); every other surface either
    // navigates or hydrates the variant itself, so it stays inert (no extra request) there.
    const contextDegraded = useContextDegraded(product);
    const needsVariantHydration =
        !contextDegraded &&
        hydrateVariantInventory &&
        currentVariant != null &&
        currentVariant.productId !== product.id &&
        (currentVariant as { inventory?: ShopperProducts.schemas['Inventory'] }).inventory == null;

    const variantInventoryFetcher = useScapiFetcher('shopperProducts', 'getProduct', {
        params: {
            path: { id: currentVariant?.productId ?? product.id },
            query: {
                expand: ['availability'],
                // @sfdc-extension-line SFDC_EXT_BOPIS
                ...(storeInventoryId ? { inventoryIds: [storeInventoryId] } : {}),
            },
        },
    });

    // Load, and reload whenever the selected SKU or the pickup store changes (each combination is a
    // distinct fetcher resource key). Gated on `!errors` so a sticky failure doesn't loop SCAPI.
    useEffect(() => {
        if (
            needsVariantHydration &&
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            !(
                streamedInventory.active &&
                streamedInventory.isInitialSelection &&
                (streamedInventory.status === 'pending' || streamedInventory.product)
            ) &&
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
            variantInventoryFetcher.state === 'idle' &&
            !variantInventoryFetcher.errors &&
            variantInventoryFetcher.data?.id !== currentVariant?.productId
        ) {
            void variantInventoryFetcher.load();
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [
        needsVariantHydration,
        currentVariant?.productId,
        variantInventoryFetcher.state,
        variantInventoryFetcher.errors,
        variantInventoryFetcher.data?.id,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        storeInventoryId,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        streamedInventory.status,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        streamedInventory.product,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        streamedInventory.active,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        streamedInventory.isInitialSelection,
    ]);

    // The fetched product IS the selected SKU, so its `inventory` (site) and `inventories`
    // (per-store) are authoritative for the current selection. Use it in place of the master
    // `product` for all availability math below. Until it resolves, availability is pending.
    const hydratedSkuProduct =
        needsVariantHydration &&
        variantInventoryFetcher.success &&
        variantInventoryFetcher.data?.id === currentVariant?.productId
            ? variantInventoryFetcher.data
            : undefined;
    // A failed fetch is terminal, not pending: clear the loading gate so a transient SCAPI error
    // can't leave the button permanently disabled (which would reintroduce the very "permanently
    // unavailable" state this hydration removes). On failure the master/variant branch below falls
    // back to the variant summary's own `orderable` flag for delivery and blocks pickup, since store
    // inventory couldn't be confirmed. The cart-item-add server action stays the authoritative check.
    const variantHydrationFailed = needsVariantHydration && variantInventoryFetcher.errors != null;
    const hydratedProduct = { value: hydratedSkuProduct };
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    if (!hydratedProduct.value && streamedInventory.product)
        hydratedProduct.value = { ...product, ...streamedInventory.product };
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const isVariantInventoryLoading = needsVariantHydration && hydratedProduct.value == null && !variantHydrationFailed;
    const inventoryProduct = hydratedProduct.value ?? product;

    // Inventory and stock calculations - considers delivery option, store/site inventory, and variant
    const actualStockLevel = useMemo(() => {
        return getEffectiveStockLevel({
            product: inventoryProduct,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            isPickup: isPickupSelected,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            storeInventoryId,
            variant: currentVariant,
        });
    }, [
        inventoryProduct,
        currentVariant,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        isPickupSelected,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        storeInventoryId,
    ]);

    // Imperative setter to write a mutation's returned basket into BasketProvider; the cart-mutation
    // effects below call it with each action response's `basket` so useBasket() consumers stay in sync.
    const updateBasket = useBasketUpdater();

    const isInStock = useMemo(() => {
        return isProductInStock({
            product: inventoryProduct,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            isPickup: isPickupSelected,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            storeInventoryId,
            quantity,
            variant: currentVariant,
        });
    }, [
        inventoryProduct,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        isPickupSelected,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        storeInventoryId,
        quantity,
        currentVariant,
    ]);

    /** Master inventory is not a reliable OOS signal until a variant is resolved (also avoids flash during URL/swatches updates). */
    const isAwaitingVariantSelection = useMemo(
        () => (product.variants?.length ?? 0) > 0 && currentVariant == null,
        [product.variants?.length, currentVariant]
    );

    // Degraded context means inventory is unknown, which is not the same as out of stock.
    const isOutOfStock = !contextDegraded && !isInStock && !isAwaitingVariantSelection;

    // Check if product is a master or variant product (has variation attributes like size, color)
    const isMasterOrVariantProduct = product?.type?.master === true || product?.type?.variant === true;

    // Helper to get product ID from either Variant (has productId) or Product (has id)
    const getProductId = (
        item: ShopperProducts.schemas['Variant'] | ShopperProducts.schemas['Product'] | null | undefined
    ): string | undefined => {
        if (!item) return undefined;
        if ('productId' in item && typeof item.productId === 'string') return item.productId;
        if ('id' in item && typeof item.id === 'string') return item.id;
        return undefined;
    };

    const unfulfillable = isProductASet
        ? // There is no quantity for product set. Shoppers choose the quantity for each _child_ products instead
          !isInStock
        : actualStockLevel > 0 && actualStockLevel < quantity;

    // Get effective inventory (store or site) for orderable/backorderable checks
    // This considers the selected delivery option (pickup vs delivery)
    const effectiveInventory = useMemo(() => {
        return getEffectiveInventory({
            product: inventoryProduct,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            isPickup: isPickupSelected,
            // @sfdc-extension-line SFDC_EXT_BOPIS
            storeInventoryId,
            variant: currentVariant,
        });
    }, [
        inventoryProduct,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        isPickupSelected,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        storeInventoryId,
        currentVariant,
    ]);

    /**
     * Is the current selection orderable right now based purely on inventory/stock?
     *
     * Unlike `canAddToCart`, this signal is independent of variant selection, quantity
     * validity, or other full-validation concerns — it only reflects whether the effective
     * inventory (store or site, depending on delivery option) says the item can be ordered
     * (either in stock and orderable, or backorderable).
     *
     * Intended for callers that want to render a dedicated "Out of stock" state
     * (e.g., a disabled button on a wishlist row) separately from the full add-to-cart flow.
     */
    const isOrderable = useMemo(() => {
        return Boolean(effectiveInventory?.orderable || effectiveInventory?.backorderable);
    }, [effectiveInventory]);

    /**
     * Whether the selected product/variant has a usable price for the active currency.
     * A product with no price-book entry for the currency has no price (SCAPI omits the field),
     * which is distinct from a deliberate price of 0 — the former is not purchasable, the latter is.
     *
     * Bypassed when:
     * - `allowMissingPrice` is set (e.g. promotional bonus products), or
     * - `itemId` is set (edit mode for an item already in the basket): the line was already
     *   purchased and editing quantity / variant must not depend on a current catalog price,
     *   which can disappear if the shopper switches to a currency with no price book for it.
     */
    const hasPrice = useMemo(
        // `Boolean(itemId)` (not `itemId != null`): the upstream guards in cart-item-modal use
        // truthy checks, and other callers in the repo defensively pass `itemId || ''`. Without
        // this, an empty string would silently bypass the gate.
        () => allowMissingPrice || Boolean(itemId) || hasPurchasablePrice(product, currentVariant),
        [allowMissingPrice, itemId, product, currentVariant]
    );

    // Can add to cart validation - defaults to false, only true when explicitly allowed
    const canAddToCart = useMemo(() => {
        // Purchase stays unavailable until store context is verified; the server enforces this independently.
        if (contextDegraded) return false;
        // A product with no price for the active currency cannot be purchased (an explicit 0 can).
        if (!hasPrice) return false;

        // Skip inventory/orderable validation if requested (for wishlist use case)
        // For wishlist, check quantity > 0 and variant selection (if needed), but ignore stock levels
        if (skipInventoryValidation) {
            if (!isValidQuantity(quantity, getQuantityRules(product, maxQuantity))) return false;

            // Master/variant products still need a variant selected
            if (isMasterOrVariantProduct && !currentVariant) return false;

            return true;
        }

        // Block while the selected SKU's authoritative inventory is still being fetched (footwear
        // client-side selection). Prevents validating quantity/orderability against the master's
        // inventory in the gap between selecting a SKU and its inventory arriving.
        if (isVariantInventoryLoading) return false;
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        if (
            isPickupSelected &&
            streamedInventory.active &&
            !(
                currentVariant && currentVariant.productId !== inventoryProduct.id
                    ? (currentVariant as unknown as { inventories?: ShopperProducts.schemas['Inventory'][] })
                          .inventories
                    : inventoryProduct.inventories
            )?.some((record) => record.id === storeInventoryId)
        )
            return false;
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // Quantity must be valid
        // For bonus products with maxQuantity, use that instead of actualStockLevel
        const maxAllowed = maxQuantity !== undefined ? maxQuantity : actualStockLevel;
        // actualStockLevel is always a number (defaults to 0 if no inventory)
        const hasValidQuantity = isValidQuantity(quantity, getQuantityRules(product, maxAllowed));

        if (!hasValidQuantity) return false;

        // item must be in stock for order
        // remove if your merchandise does not have inventory
        if (!isInStock) return false;

        // For master/variant products (e.g., t-shirt with color/size)
        // Must have a variant selected and it must be orderable from effective inventory (store or site)
        // effectiveInventory considers the selected delivery option (pickup vs delivery)
        if (isMasterOrVariantProduct) {
            // Master products cannot be added to cart without a variant selection
            if (!currentVariant) return false;

            // A variant resolved client-side from `product.variants[]` carries a per-SKU `orderable`
            // flag but no own `inventory` object. Without authoritative SKU inventory, blindly using
            // getEffectiveInventory would fall back to the MASTER's inventory -- a different SKU's
            // signal that could validate an unavailable size/width (or a pickup store where the SKU
            // isn't stocked) against parent stock.
            const variantHasOwnInventory =
                (currentVariant as { inventory?: ShopperProducts.schemas['Inventory'] }).inventory != null;

            if (!variantHasOwnInventory) {
                // `effectiveInventory` is authoritative for the selected SKU in two cases:
                //  1. `product` already IS this SKU -- other verticals navigate on selection, so the
                //     loader re-fetched the exact SKU (with per-store inventory for pickup).
                //  2. Footwear resolved the SKU client-side and `inventoryProduct` is the hydrated
                //     selected-SKU product (see above), so `effectiveInventory` reflects the SKU's
                //     site/store inventory. (The pending window is already handled by the
                //     `isVariantInventoryLoading` guard above.)
                const productIsResolvedSku = product.id === currentVariant.productId;
                if (productIsResolvedSku || hydratedProduct.value != null) {
                    return effectiveInventory?.orderable === true;
                }

                // No authoritative SKU inventory available (hydration disabled, or a delivery-only
                // selection whose fetch hasn't populated yet):
                // @sfdc-extension-block-start SFDC_EXT_BOPIS
                // Pickup availability is per-store and per-SKU; the master's store inventory is the
                // wrong SKU, so block rather than confirm against it.
                if (isPickupSelected) return false;
                // @sfdc-extension-block-end SFDC_EXT_BOPIS

                // Delivery: the variant summary's own `orderable` flag is SCAPI's authoritative
                // per-SKU signal. The quantity gate above uses the hydrated stock level.
                return currentVariant.orderable === true;
            }

            // Variant carries its own inventory: validate against effective inventory (store or site).
            return effectiveInventory?.orderable === true;
        }

        // For standard products (non-variant, non-set, non-bundle)
        // Must be orderable/back-order from effective inventory (store or site) and in stock
        if (
            !isProductASet &&
            !isProductABundle &&
            (effectiveInventory?.orderable || effectiveInventory?.backorderable)
        ) {
            return true;
        }

        // For sets/bundles - must be orderable from effective inventory
        // isInStock takes child product inventory data into account
        if (
            (isProductASet || isProductABundle) &&
            (effectiveInventory?.orderable || effectiveInventory?.backorderable)
        ) {
            return true;
        }
        // Default: not allowed
        return false;
    }, [
        contextDegraded,
        hasPrice,
        quantity,
        maxQuantity,
        actualStockLevel,
        currentVariant,
        isInStock,
        effectiveInventory,
        isMasterOrVariantProduct,
        isProductASet,
        isProductABundle,
        skipInventoryValidation,
        isVariantInventoryLoading,
        hydratedProduct.value,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        streamedInventory.active,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        storeInventoryId,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        inventoryProduct,
        product,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        isPickupSelected,
    ]);

    // Handle successful cart updates
    useEffect(() => {
        if (!isAddingToOrUpdatingCart) {
            // Prevent toast fatigue
            return;
        }
        if (resumedAddRef.current) return;
        if (cartFetcher.data?.success && cartFetcher.data.basket) {
            const basketData = cartFetcher.data?.basket as unknown as ShopperBasketsV2.schemas['Basket'];
            // Publish the new revision so useBasket() consumers stay in sync, matching the other basket
            // mutation handlers. Dedups by `lastModified`. Shape-safe: no basket read or mutation sets
            // `expand`, so every response carries the SCAPI default and can't down-shape provider consumers.
            updateBasket(basketData);

            setIsAddingToOrUpdatingCart(false);
            // Only open mini cart for add to cart action, not edit cart
            if (!itemId) {
                if (preferMiniCartOverToast && openMiniCartOnAdd) {
                    setMiniCartOpen(true);
                } else if (addedToCartToastEnabled) {
                    notifyProductAdded({
                        name: product.name || t('common:product'),
                        imageUrl: getProductImageUrl(),
                    });
                } else if (openMiniCartOnAdd) {
                    setMiniCartOpen(true);
                } else {
                    addToast(t('product:addedToCart', { productName: product.name || t('common:product') }), 'success');
                }
            }
        } else if (cartFetcher.data?.success === false) {
            // Show error toast for both add and edit mode
            const errorMessage = itemId
                ? t('product:failedToUpdateCart', { error: cartFetcher.data.error?.message })
                : t('product:failedToAddToCart', { error: cartFetcher.data.error?.message });
            addToast(errorMessage, 'error');
            setIsAddingToOrUpdatingCart(false);
        }
        //As addToast, setIsAddingToOrUpdatingCart are unlikely to change, we don't need to include them in the dependency array
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [isAddingToOrUpdatingCart, cartFetcher.data, product.name, itemId, openMiniCartOnAdd, preferMiniCartOverToast]);

    useEffect(() => {
        if (!isAddingToOrUpdatingCart) {
            // Prevent toast fatigue
            return;
        }
        if (multipleItemsFetcher.data?.success && multipleItemsFetcher.data.basket) {
            const basketData = multipleItemsFetcher.data?.basket as unknown as ShopperBasketsV2.schemas['Basket'];
            // Publish the new revision so useBasket() consumers stay in sync, matching the other basket
            // mutation handlers. Dedups by `lastModified`. Shape-safe: no basket read or mutation sets
            // `expand`, so every response carries the SCAPI default and can't down-shape provider consumers.
            updateBasket(basketData);
            setIsAddingToOrUpdatingCart(false);
            if (addedToCartToastEnabled) {
                notifyProductAdded({
                    name: product.name || t('common:product'),
                    imageUrl: getProductImageUrl(),
                });
            } else {
                setMiniCartOpen(true);
            }
        } else if (multipleItemsFetcher.data?.success === false) {
            addToast(t('product:failedToAddItemsToCart', { error: multipleItemsFetcher.data.error?.message }), 'error');
            setIsAddingToOrUpdatingCart(false);
        }
        //As addToast, setIsAddingToOrUpdatingCart are unlikely to change, we don't need to include them in the dependency array
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [isAddingToOrUpdatingCart, multipleItemsFetcher.data]);

    useEffect(() => {
        if (!isAddingToOrUpdatingCart) {
            // Prevent toast fatigue
            return;
        }
        if (bundleFetcher.data?.success && bundleFetcher.data.basket) {
            const basketData = bundleFetcher.data?.basket as unknown as ShopperBasketsV2.schemas['Basket'];
            // Publish the new revision so useBasket() consumers stay in sync, matching the other basket
            // mutation handlers. Dedups by `lastModified`. Shape-safe: no basket read or mutation sets
            // `expand`, so every response carries the SCAPI default and can't down-shape provider consumers.
            updateBasket(basketData);
            setIsAddingToOrUpdatingCart(false);
            if (addedToCartToastEnabled) {
                notifyProductAdded({
                    name: product.name || t('common:product'),
                    imageUrl: getProductImageUrl(),
                });
            } else {
                setMiniCartOpen(true);
            }
        } else if (bundleFetcher.data?.success === false) {
            addToast(t('product:failedToAddBundleToCart', { error: bundleFetcher.data.error?.message }), 'error');
            setIsAddingToOrUpdatingCart(false);
        }
        //As addToast, setIsAddingToOrUpdatingCart are unlikely to change, we don't need to include them in the dependency array
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [isAddingToOrUpdatingCart, bundleFetcher.data]);

    // Handle wishlist fetcher response (for both direct clicks and component-executed pending actions)
    useEffect(() => {
        // Check if this is a pending action (from URL params)
        const urlParams = new URLSearchParams(location.search);
        const urlAction = urlParams.get('action');
        const isPendingAction = urlAction === 'addToWishlist';

        // Only handle responses when fetcher is idle and we have data
        if (wishlistFetcher.state !== 'idle' || !wishlistFetcher.data) {
            // Reset flag when fetcher starts a new request
            if (wishlistFetcher.state === 'submitting') {
                hasHandledWishlistResponseRef.current = false;
            }
            return;
        }

        // Prevent handling the same response multiple times
        if (hasHandledWishlistResponseRef.current) {
            return;
        }

        const result = wishlistFetcher.data as
            | {
                  success: boolean;
                  error?: { code: string; message: string };
                  alreadyInWishlist?: boolean;
              }
            | undefined;

        if (result?.success) {
            hasHandledWishlistResponseRef.current = true;

            // If this was a pending action, clear URL params after successful execution
            if (isPendingAction) {
                void navigate(location.pathname, { replace: true });
            }

            if (result.alreadyInWishlist) {
                addToast(
                    t('product:alreadyInWishlist', { productName: product.name || t('common:product') }) ||
                        t('product:itemAlreadyInWishlist'),
                    'info'
                );
            } else {
                addToast(
                    t('product:addedToWishlist', { productName: product.name || t('common:product') }) ||
                        t('product:addedToWishlistGeneric'),
                    'success'
                );
            }
        } else if (result?.success === false || result?.error) {
            hasHandledWishlistResponseRef.current = true;

            // If this was a pending action, clear URL params even on error
            if (isPendingAction) {
                void navigate(location.pathname, { replace: true });
            }

            addToast(t('product:failedToAddProductToWishlist'), 'error');
        }
        //As addToast, navigate are unlikely to change, we don't need to include them in the dependency array
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [wishlistFetcher.data, wishlistFetcher.state, product.name, location.pathname, location.search]);

    const reportAddFailure = useCallback(() => {
        setIsAddingToOrUpdatingCart(false);
        addToast(t('product:failedToAddProductToCart'), 'error');
    }, [addToast, t]);

    // Both an immediate add and a confirmed captured intent use the same native submission/error path.
    const submitProductAdd = useCallback(
        async (productItem: Record<string, unknown>, onComplete?: (success: boolean) => void) => {
            resumedAddRef.current = Boolean(onComplete);
            if (onComplete)
                registerPendingCartMutation(cartFetcherKey, 'resumed-add', {
                    previousData: cartFetcher.data,
                    authContextVersion,
                    onComplete: (success) => {
                        setIsAddingToOrUpdatingCart(false);
                        onComplete(success);
                    },
                });
            setIsAddingToOrUpdatingCart(true);
            try {
                await cartFetcher.submit(
                    { productItem: JSON.stringify(productItem) },
                    {
                        method: 'POST',
                        action: resourceRoutes.cartItemAdd,
                    }
                );
                if (!onComplete)
                    void analytics.trackCartItemAdd({
                        cartItems: [productItem as ShopperBasketsV2.schemas['ProductItem']],
                    });
            } catch {
                if (onComplete) unregisterPendingCartMutation(cartFetcherKey);
                reportAddFailure();
                onComplete?.(false);
            }
        },
        [cartFetcher, cartFetcherKey, authContextVersion, analytics, reportAddFailure]
    );

    // Handle adding to cart
    const handleAddToCart = useCallback(async () => {
        if (isAddingToOrUpdatingCart || !canAddToCart) {
            return;
        }

        // Remember: not all products have variation attributes, so `product` in this case could be a standard product
        const productToAdd = isMasterOrVariantProduct ? currentVariant : product;
        const itemProductId = getProductId(productToAdd);
        const price = productToAdd?.price;

        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        if (!itemProductId || !Number.isInteger(quantity) || quantity <= 0) return;
        let deferred = false;
        const resumedAdd = new Promise<boolean>((resolve) => {
            deferred = storeEntry.intercept(
                { productId: itemProductId, quantity, optionItems },
                (intent, selection) => {
                    void submitProductAdd(
                        {
                            ...intent,
                            storeId: selection.fulfillmentMode === 'pickup' ? selection.id : null,
                            inventoryId: selection.fulfillmentMode === 'pickup' ? selection.inventoryId : null,
                        },
                        resolve
                    );
                },
                () => {
                    reportAddFailure();
                    resolve(false);
                },
                () => resolve(false)
            );
            if (!deferred) resolve(false);
        });
        if (deferred) return resumedAdd;
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        // Pickup is stored by product.id (master) in DeliveryOptions; for variants, lookup by variant id may miss.
        const selectedPickupMetadata =
            fulfillmentSelection?.optionId === FULFILLMENT_OPTION_IDS.PICKUP
                ? fulfillmentSelection.metadata
                : undefined;
        let pickupInfo = fulfillmentSelection
            ? selectedPickupMetadata &&
              typeof selectedPickupMetadata.storeId === 'string' &&
              typeof selectedPickupMetadata.inventoryId === 'string'
                ? { storeId: selectedPickupMetadata.storeId, inventoryId: selectedPickupMetadata.inventoryId }
                : undefined
            : (pickupContext?.pickupBasketItems?.get(itemProductId ?? '') ??
              (product.id !== itemProductId ? pickupContext?.pickupBasketItems?.get(product.id) : undefined));
        let isPickupSelection = fulfillmentSelection?.optionId === FULFILLMENT_OPTION_IDS.PICKUP;
        // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
        const committedStore = storeEntry.getSelection();
        if (committedStore?.fulfillmentMode) {
            isPickupSelection = committedStore.fulfillmentMode === 'pickup';
            pickupInfo =
                isPickupSelection && committedStore.inventoryId
                    ? { storeId: committedStore.id, inventoryId: committedStore.inventoryId }
                    : undefined;
        }
        // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
        if (isPickupSelection && !pickupInfo) {
            addToast(tBopis('cart.pickupStoreInfo.missingStoreIdOrInventoryIdError'), 'error');
            return;
        }
        const storeId = pickupInfo?.storeId ?? null;

        // Opportunistic client-side validation: when the basket is already hydrated (e.g., the shopper opened the
        // mini-cart earlier), short-circuit a network round-trip and surface the localized conflict toast right away.
        // The cart-item-add server action remains authoritative — it re-validates against the server-side basket and
        // returns CONFLICT if the basket was undefined here.
        if (!isSelectedDeliveryOptionValid(basket, storeId, addToast)) return;
        // @sfdc-extension-block-end SFDC_EXT_BOPIS

        // Validate inputs
        if (!itemProductId || quantity <= 0) {
            addToast(t('product:failedToAddProductToCart'), 'error');
            return;
        }

        // @sfdc-extension-line SFDC_EXT_BOPIS
        const inventoryId = pickupInfo?.inventoryId ?? null;
        await submitProductAdd({
            productId: itemProductId,
            quantity,
            optionItems,
            price,
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            inventoryId,
            storeId,
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        });
    }, [
        product,
        submitProductAdd,
        quantity,
        optionItems,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        storeEntry,
        // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
        reportAddFailure,
        isMasterOrVariantProduct,
        currentVariant,
        isAddingToOrUpdatingCart,
        canAddToCart,
        addToast,
        // @sfdc-extension-line SFDC_EXT_BOPIS
        tBopis,
        t,
        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        basket,
        pickupContext,
        fulfillmentSelection,
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
    ]);

    /**
     * Generic helper to create product action handlers
     * Abstracts common pattern: validate product, set loading state, submit to action route
     */
    const createProductActionHandler = useCallback(
        <TParams extends Record<string, unknown> = Record<string, unknown>>(config: {
            actionRoute: string;
            isLoading?: boolean;
            setLoading?: (loading: boolean) => void;
            fetcher: ReturnType<typeof useFetcher>;
            errorMessage: string;
            buildFormData: (params: TParams) => FormData | Record<string, string>;
            actionName?: string; // For debug logging
        }) => {
            return async (
                selectedVariant?: ShopperProducts.schemas['Variant'],
                additionalParams?: Partial<TParams>
            ) => {
                const { actionRoute, isLoading, setLoading, fetcher, errorMessage, buildFormData } = config;

                if (isLoading) {
                    return;
                }

                // Prefer variant if available, otherwise fall back to master product ID
                // Let the API decide if master products are allowed
                const productToAdd = isMasterOrVariantProduct ? selectedVariant || currentVariant : product;
                const itemProductId = getProductId(productToAdd) || product.id;

                if (!itemProductId) {
                    addToast(errorMessage, 'error');
                    return;
                }

                setLoading?.(true);

                try {
                    const params = { productId: itemProductId, ...additionalParams } as unknown as TParams;
                    const formData = buildFormData(params);
                    await fetcher.submit(formData, {
                        method: 'POST',
                        action: actionRoute,
                    });
                    // Note: fetcher.data may not be immediately available after submit()
                    // Response handling should be done in a useEffect that watches fetcher.state
                } catch {
                    setLoading?.(false);
                    addToast(errorMessage, 'error');
                }
            };
        },
        [product, isMasterOrVariantProduct, currentVariant, addToast]
    );

    // Handle adding to wishlist. Guests are allowed: SCAPI accepts the gcid token
    // for product-list mutations, and the action route already rejects sessions
    // without a customerId as NOT_AUTHENTICATED.
    const handleAddToWishlist = useMemo(
        () =>
            createProductActionHandler<{ productId: string }>({
                actionRoute: resourceRoutes.wishlistAdd,
                fetcher: wishlistFetcher,
                errorMessage: t('product:failedToAddProductToWishlist'),
                buildFormData: (params) => ({ productId: String(params.productId) }),
                actionName: 'handleAddToWishlist',
            }),
        [createProductActionHandler, wishlistFetcher, t]
    );

    // Handle product set add to cart (multiple products)
    const handleProductSetAddToCart = useCallback(
        async (
            productSelections: ProductSelectionValues[],
            // @sfdc-extension-line SFDC_EXT_BOPIS
            parentFulfillment?: SelectedFulfillmentOption
        ) => {
            if (isAddingToOrUpdatingCart) return;

            // Validate inputs
            if (!productSelections || productSelections.length === 0) {
                addToast(t('product:failedToAddItemsToCartError'), 'error');
                return;
            }

            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            let missingPickupStore = false;
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
            const productItems = productSelections.map((selection) => {
                const selectionProductId = selection.variant?.productId || selection.product.id;
                // @sfdc-extension-block-start SFDC_EXT_BOPIS
                // Pickup can be stored by: (1) variant id, (2) master product id (per-child DeliveryOptions),
                // or (3) parent set product id (set-level DeliveryOptions). Try all.
                const selectedPickupMetadata =
                    parentFulfillment?.optionId === FULFILLMENT_OPTION_IDS.PICKUP
                        ? parentFulfillment.metadata
                        : undefined;
                const pickupInfo = parentFulfillment
                    ? selectedPickupMetadata &&
                      typeof selectedPickupMetadata.storeId === 'string' &&
                      typeof selectedPickupMetadata.inventoryId === 'string'
                        ? {
                              storeId: selectedPickupMetadata.storeId,
                              inventoryId: selectedPickupMetadata.inventoryId,
                          }
                        : undefined
                    : (pickupContext?.pickupBasketItems?.get(selectionProductId) ??
                      (selection.product.id !== selectionProductId
                          ? pickupContext?.pickupBasketItems?.get(selection.product.id)
                          : undefined) ??
                      pickupContext?.pickupBasketItems?.get(product.id));
                if (parentFulfillment?.optionId === FULFILLMENT_OPTION_IDS.PICKUP && !pickupInfo) {
                    missingPickupStore = true;
                }
                const inventoryId = pickupInfo?.inventoryId ?? null;
                const storeId = pickupInfo?.storeId ?? null;
                // @sfdc-extension-block-end SFDC_EXT_BOPIS

                return {
                    productId: selectionProductId,
                    quantity: selection.quantity,
                    price: selection.variant?.price || selection.product.price,
                    // @sfdc-extension-line SFDC_EXT_BOPIS
                    inventoryId,
                    // @sfdc-extension-line SFDC_EXT_BOPIS
                    storeId,
                };
            });

            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            if (missingPickupStore) {
                addToast(tBopis('cart.pickupStoreInfo.missingStoreIdOrInventoryIdError'), 'error');
                return;
            }
            // @sfdc-extension-block-end SFDC_EXT_BOPIS

            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            // Opportunistic client-side validation: see handleAddToCart for rationale.
            // A set's pickup items must share a single store, so the first non-null storeId is sufficient.
            const setStoreId = productItems.find((item) => item.storeId)?.storeId ?? null;
            if (!isSelectedDeliveryOptionValid(basket, setStoreId, addToast)) return;
            // @sfdc-extension-block-end SFDC_EXT_BOPIS

            setIsAddingToOrUpdatingCart(true);

            try {
                // Use server action to add multiple items to cart
                await multipleItemsFetcher.submit(
                    { productItems: JSON.stringify(productItems) },
                    {
                        method: 'POST',
                        action: resourceRoutes.cartSetAdd,
                    }
                );

                // Track cart item add
                void analytics.trackCartItemAdd({
                    cartItems: productItems as ShopperBasketsV2.schemas['ProductItem'][],
                });
            } catch {
                setIsAddingToOrUpdatingCart(false);
                addToast(t('product:failedToAddItemsToCartError'), 'error');
            }
        },
        [
            // @sfdc-extension-line SFDC_EXT_BOPIS
            product.id,
            isAddingToOrUpdatingCart,
            multipleItemsFetcher,
            addToast,
            analytics,
            t,
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            tBopis,
            basket,
            pickupContext,
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        ]
    );

    // Handle product bundle add to cart
    const handleProductBundleAddToCart = useCallback(
        async (
            qty: number,
            childProductSelections: ProductSelectionValues[],
            // @sfdc-extension-line SFDC_EXT_BOPIS
            selection?: SelectedFulfillmentOption
        ) => {
            if (isAddingToOrUpdatingCart) return;

            // Validate inputs
            if (!product.id || qty <= 0 || !childProductSelections || childProductSelections.length === 0) {
                addToast(t('product:failedToAddBundleToCartError'), 'error');
                return;
            }

            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            const selectedPickupMetadata =
                selection?.optionId === FULFILLMENT_OPTION_IDS.PICKUP ? selection.metadata : undefined;
            const pickupInfo = selection
                ? selectedPickupMetadata &&
                  typeof selectedPickupMetadata.storeId === 'string' &&
                  typeof selectedPickupMetadata.inventoryId === 'string'
                    ? { storeId: selectedPickupMetadata.storeId, inventoryId: selectedPickupMetadata.inventoryId }
                    : undefined
                : pickupContext?.pickupBasketItems?.get(product.id);
            if (selection?.optionId === FULFILLMENT_OPTION_IDS.PICKUP && !pickupInfo) {
                addToast(tBopis('cart.pickupStoreInfo.missingStoreIdOrInventoryIdError'), 'error');
                return;
            }
            const bundleInventoryId = pickupInfo?.inventoryId ?? null;
            const bundleStoreId = pickupInfo?.storeId ?? null;

            // Opportunistic client-side validation: see handleAddToCart for rationale.
            if (!isSelectedDeliveryOptionValid(basket, bundleStoreId, addToast)) return;
            // @sfdc-extension-block-end SFDC_EXT_BOPIS

            setIsAddingToOrUpdatingCart(true);

            try {
                const bundleItem = {
                    productId: product.id,
                    quantity: qty,
                    price: product.price,
                    // @sfdc-extension-line SFDC_EXT_BOPIS
                    inventoryId: bundleInventoryId,
                    // @sfdc-extension-line SFDC_EXT_BOPIS
                    storeId: bundleStoreId,
                };

                // Pass the full ProductSelectionValues[] structure instead of extracting just productId and quantity
                // This makes it clearer what type of entity we're dealing with (product, variant, standard, etc.)
                // Use server action to add bundle to cart
                await bundleFetcher.submit(
                    {
                        bundleItem: JSON.stringify(bundleItem),
                        childSelections: JSON.stringify(childProductSelections),
                    },
                    {
                        method: 'POST',
                        action: resourceRoutes.cartBundleAdd,
                    }
                );

                // Track cart item add
                void analytics.trackCartItemAdd({
                    cartItems: [
                        bundleItem as ShopperBasketsV2.schemas['ProductItem'],
                        ...childProductSelections.map(
                            (sel) =>
                                ({
                                    product: sel.product as ShopperBasketsV2.schemas['ProductItem']['product'],
                                    quantity: sel.quantity,
                                }) as ShopperBasketsV2.schemas['ProductItem']
                        ),
                    ],
                });
            } catch {
                setIsAddingToOrUpdatingCart(false);
                addToast(t('product:failedToAddBundleToCartError'), 'error');
            }
        },
        [
            product,
            isAddingToOrUpdatingCart,
            bundleFetcher,
            addToast,
            analytics,
            t,
            // @sfdc-extension-block-start SFDC_EXT_BOPIS
            tBopis,
            basket,
            pickupContext,
            // @sfdc-extension-block-end SFDC_EXT_BOPIS
        ]
    );

    // Handle product bundle update (quantity and/or child variants)
    const handleUpdateBundle = useCallback(
        async (bundleQuantity: number, childProductSelections: ProductSelectionValues[]) => {
            if (isAddingToOrUpdatingCart || !canAddToCart || !itemId) return;

            // Validate inputs
            if (!product.id || bundleQuantity <= 0 || !childProductSelections || childProductSelections.length === 0) {
                addToast(t('product:failedToUpdateBundleToCartError'), 'error');
                return;
            }

            setIsAddingToOrUpdatingCart(true);

            try {
                // Find the current bundle item in the basket
                const currentBundleItem = basketProductItems.find((item) => item.itemId === itemId) || {};

                if (!currentBundleItem?.bundledProductItems) {
                    setIsAddingToOrUpdatingCart(false);
                    return;
                }

                const itemsToBeUpdated: Array<{ itemId: string; productId: string; quantity: number }> = [];

                // Check each bundled child product to see if it needs updating
                currentBundleItem.bundledProductItems.forEach((bundleChild) => {
                    const childSelection = childProductSelections.find(
                        (childProduct) =>
                            childProduct.product?.id === bundleChild.productId ||
                            childProduct.product?.id === bundleChild.productId
                    );

                    const selectedProductId = childSelection?.variant?.productId || childSelection?.product?.id;

                    // Only update the item if the selected product is different from what's in the current bundle
                    if (childSelection && selectedProductId && selectedProductId !== bundleChild.productId) {
                        itemsToBeUpdated.push({
                            itemId: bundleChild.itemId || '',
                            productId: selectedProductId,
                            quantity: childSelection.quantity ?? bundleChild.quantity ?? 1,
                        });
                    }
                });

                // Update the parent bundle when the quantity changes
                // Since top level bundles don't have variants
                if (currentBundleItem.quantity !== bundleQuantity) {
                    itemsToBeUpdated.unshift({
                        itemId,
                        productId: currentBundleItem.productId || product.id || '',
                        quantity: bundleQuantity,
                    });
                }

                // Only make API call if there are items to update
                if (itemsToBeUpdated.length > 0) {
                    await bundleFetcher.submit(
                        { items: JSON.stringify(itemsToBeUpdated) },
                        {
                            method: 'PATCH',
                            action: resourceRoutes.cartBundleUpdate,
                        }
                    );
                } else {
                    // No changes detected, just close the modal
                    setIsAddingToOrUpdatingCart(false);
                }
            } catch {
                setIsAddingToOrUpdatingCart(false);
                addToast(t('product:failedToUpdateBundleToCartError'), 'error');
            }
        },
        // eslint complains about bundleFetcher and addToast missing from deps, these instances are not likely to change
        // oxlint-disable-next-line react-hooks/exhaustive-deps
        [product, isAddingToOrUpdatingCart, itemId, basketProductItems]
    );

    // Handle updating cart item (variant and/or quantity)
    const handleUpdateCart = useCallback(async () => {
        if (isAddingToOrUpdatingCart || !canAddToCart || !itemId) return;

        const productToUpdate = isMasterOrVariantProduct ? currentVariant : product;
        const selectedProductId = getProductId(productToUpdate);
        // Validate inputs
        if (!selectedProductId || quantity <= 0) {
            addToast(t('product:failedToUpdateItemToCart'), 'error');
            return;
        }

        setIsAddingToOrUpdatingCart(true);

        try {
            // Check if the selected variant already exists in the basket
            const existingItemWithSameVariant = basketProductItems.find(
                (item) => item.productId === selectedProductId && item.itemId !== itemId
            );

            const currentItem = basketProductItems.find((item) => item.itemId === itemId);
            const existingProductId = currentItem?.productId;

            // Case 1: User is only changing quantity (same variant)
            // Only send itemId and quantity (productId not needed for quantity-only updates)
            if (selectedProductId === existingProductId) {
                const updateFormData = new FormData();
                updateFormData.append('itemId', itemId);
                updateFormData.append('quantity', quantity.toString());
                await cartFetcher.submit(updateFormData, {
                    method: 'PATCH',
                    action: resourceRoutes.cartItemUpdate,
                });
            }
            // Case 2: User is selecting a different variant that already exists in basket
            // Remove current item and update the existing variant's quantity
            else if (existingItemWithSameVariant?.itemId) {
                // First remove the current item
                const removeFormData = new FormData();
                removeFormData.append('itemId', itemId);
                await cartFetcher.submit(removeFormData, {
                    method: 'POST',
                    action: resourceRoutes.cartItemRemove,
                });
                // Check if remove succeeded
                if (cartFetcher.data?.success === false) {
                    throw new Error(t('product:failedToRemoveItem'));
                }

                // Then update the existing variant's quantity
                const newQuantity = (existingItemWithSameVariant.quantity || 0) + quantity;
                const updateFormData = new FormData();
                updateFormData.append('itemId', existingItemWithSameVariant.itemId);
                updateFormData.append('productId', selectedProductId);
                updateFormData.append('quantity', newQuantity.toString());
                await cartFetcher.submit(updateFormData, {
                    method: 'PATCH',
                    action: resourceRoutes.cartItemUpdate,
                });

                // Check if update succeeded, if not, restore the removed item
                if (cartFetcher.data?.success === false) {
                    // Restore the removed item
                    const restoreFormData = new FormData();
                    restoreFormData.append(
                        'productItem',
                        JSON.stringify({
                            productId: currentItem?.productId,
                            quantity: currentItem?.quantity,
                            price: currentItem?.price,
                        })
                    );
                    await cartFetcher.submit(restoreFormData, {
                        method: 'POST',
                        action: resourceRoutes.cartItemAdd,
                    });
                    throw new Error(t('product:failedToUpdateItemQuantity'));
                }
            }
            // Case 3: User is selecting a different variant that doesn't exist in basket
            // Update current item with new variant
            else {
                const updateFormData = new FormData();
                updateFormData.append('itemId', itemId);
                updateFormData.append('productId', selectedProductId);
                updateFormData.append('quantity', quantity.toString());
                await cartFetcher.submit(updateFormData, {
                    method: 'PATCH',
                    action: resourceRoutes.cartItemUpdate,
                });
            }
        } catch (error) {
            setIsAddingToOrUpdatingCart(false);
            const errorMessage = error instanceof Error ? error.message : t('product:failedToUpdateItemToCart');
            addToast(errorMessage, 'error');
        }
        // eslint complains about cartFetcher and addToast missing from deps, these instances are not likely to change
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [
        product,
        quantity,
        isMasterOrVariantProduct,
        currentVariant,
        isAddingToOrUpdatingCart,
        canAddToCart,
        itemId,
        // oxlint-disable-next-line react/exhaustive-deps -- oxlint dependency analysis is stricter than eslint-plugin-react-hooks here
        basketProductItems,
    ]);

    return {
        // State
        /** Indicates if any add-to-cart operation is currently in progress */
        isAddingToOrUpdatingCart:
            isAddingToOrUpdatingCart ||
            cartFetcher.state === 'submitting' ||
            cartFetcher.state === 'loading' ||
            multipleItemsFetcher.state === 'submitting' ||
            multipleItemsFetcher.state === 'loading' ||
            bundleFetcher.state === 'submitting' ||
            bundleFetcher.state === 'loading',
        /** Current quantity selected for the product */
        quantity,
        /** Maximum quantity allowed (for bonus products, etc.) */
        maxQuantity,

        // Validation and inventory
        /**
         * The resolved variant this hook validated against (the controlled variant
         * passed to ProductViewProvider, or the URL-derived one). Exposed so
         * consumers gate "select all options" messaging on the SAME variant that
         * drives `canAddToCart` — otherwise a separately-derived variant can
         * disagree with the button's enabled state (e.g. in the Quick Add modal).
         */
        currentVariant,
        /** Determines if the product can be added to cart based on validation criteria */
        canAddToCart,
        /** Indicates if the product is currently in stock */
        isInStock,
        /** Convenience boolean - opposite of isInStock */
        isOutOfStock,
        /**
         * Indicates if the current selection is orderable based purely on inventory
         * (orderable or backorderable), independent of variant selection, quantity, etc.
         * Use this to render an "Out of stock" state separately from `canAddToCart`.
         */
        isOrderable,
        /** Indicates if the current quantity selection cannot be fulfilled due to insufficient stock */
        unfulfillable,
        /** Indicates if the product is a master or variant product (has variation attributes like size, color, etc.) */
        isMasterOrVariantProduct,
        /** Actual available stock level for the product */
        stockLevel: actualStockLevel,
        /**
         * True while the selected SKU's authoritative inventory is being fetched after a
         * client-side (no-navigation) size/width selection. Consumers should treat availability as
         * pending -- keep the add button disabled and inventory status unknown -- until it clears.
         * Always false on surfaces that don't opt into hydration (`hydrateVariantInventory`).
         */
        isVariantInventoryLoading,
        /**
         * The selected variant enriched with the hydrated SKU's authoritative `inventory` (site) and
         * `inventories` (per-store), or `undefined` when hydration is off/pending. Footwear's
         * ProductInfo feeds this into DeliveryOptions/InventoryMessage so they reflect the selected
         * SKU/store availability instead of the master's.
         */
        hydratedVariant: hydratedSkuProduct
            ? ({
                  ...(currentVariant as ShopperProducts.schemas['Variant']),
                  inventory: hydratedSkuProduct.inventory,
                  inventories: (
                      hydratedSkuProduct as {
                          inventories?: ShopperProducts.schemas['Inventory'][];
                      }
                  ).inventories,
              } as ShopperProducts.schemas['Variant'] & {
                  inventory?: ShopperProducts.schemas['Inventory'];
                  inventories?: ShopperProducts.schemas['Inventory'][];
              })
            : undefined,

        // Actions
        /** Adds the current product/variant to cart using the selected quantity. No parameters needed - the hook manages all state internally. */
        handleAddToCart,
        /** Updates an existing cart item with new variant and/or quantity */
        handleUpdateCart,
        /** Adds a product to the wishlist (placeholder implementation) */
        handleAddToWishlist,
        /** Adds multiple products from a product set to the cart simultaneously */
        handleProductSetAddToCart,
        /** Adds a product bundle (parent + child products) to the cart */
        handleProductBundleAddToCart,
        /** Updates an existing bundle item with new quantity and/or child variants */
        handleUpdateBundle,
        /** Updates the selected quantity for the product */
        setQuantity,
        fulfillmentSelection,
        setFulfillmentSelection,

        // @sfdc-extension-block-start SFDC_EXT_BOPIS
        // BOPIS: Pickup actions
        /** Pickup store for this basket item if it's set for pickup, undefined otherwise */
        basketPickupStore,
        /** Map of productId to {inventoryId, storeId} for items marked for store pickup */
        pickupBasketItems: pickupContext?.pickupBasketItems,
        /** Marks a product for store pickup by adding it to the pickup map */
        addItem: pickupContext?.addItem,
        /** Removes a product from store pickup by removing it from the pickup map */
        removeItem: pickupContext?.removeItem,
        /** Clears all pickup items from the pickup map */
        clearItems: pickupContext?.clearItems,
        // @sfdc-extension-block-end SFDC_EXT_BOPIS
    };
}
