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
import {
    useState,
    memo,
    useCallback,
    useLayoutEffect,
    useMemo,
    useRef,
    lazy,
    Suspense,
    type ReactElement,
    type ReactNode,
    type ComponentProps,
} from 'react';

// Commerce SDK
import type { ShopperBasketsV2, ShopperProducts, ShopperPromotions, ShopperSearch } from '@/scapi';
import { useConfig } from '@salesforce/storefront-next-runtime/config';

// Components
import ProductItemsList from '@/components/product-items-list';
import { RemoveItemButtonWithConfirmation } from '@/components/buttons/remove-item-button-with-confirmation';
import { CartItemEditButton } from '@/components/cart/cart-item-edit-button';
import CartEmpty from '@/components/cart/cart-empty';
import { CartSwapBoundary } from '@/providers/cart-swap';
import { useCartSwapPending } from '@/hooks/use-cart-swap-pending';
import CartSwapProgress from '@/components/cart/cart-swap-progress';
import { hasCartStockShortage } from '@/lib/cart/substitution-policy';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { useStoreCommerceState } from '@/extensions/store-locator/providers/context';
// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
import { isStoreCartReviewEnabled } from '@/lib/shopper-context/store-change-policy';
import CartTitle from '@/components/cart/cart-title';
import CartSelection from '@/components/cart/cart-selection';

import { Await } from 'react-router';
import type { CartFulfillmentContext } from '@/components/cart/cart-fulfillment-summary';
const CartFulfillmentSummary = lazy(() => import('@/components/cart/cart-fulfillment-summary'));
import { confirmedInventoryIssues, partitionCartItemsByAvailability } from '@/lib/cart/availability-grouping';
import { getShippingOffer } from '@/lib/cart/shipping-offer';
import { getCartLayout } from '@/lib/cart/cart-layout';
import { uiConfig } from '@/lib/config.ui';
import OrderSummary from '@/components/order-summary';
import { OrderSummaryMobileAccordion } from '@/components/order-summary/mobile-heading';
import { Link } from '@/components/link';
import { getOrCreateCheckoutCorrelationId } from '@/lib/checkout/correlation';
import { countCartItems } from '@/lib/product/cart-item-presentation';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Typography } from '@/components/typography';
import { useTranslation } from 'react-i18next';
import { useCartFulfillmentTranslation } from '@/lib/cart/use-cart-fulfillment-translation';
import { violatesFulfillmentPolicy } from '@/lib/cart/fulfillment-policy';
import { TriangleAlert } from 'lucide-react';
import { useToast } from '@/components/toast';
import { useBasketUpdater } from '@/providers/basket';
// @sfdc-extension-line SFDC_EXT_BOPIS
import CartDeliveryOption from '@/components/fulfillment/cart-delivery-option';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
import CartPickup from '@/extensions/bopis/components/cart-pickup';
import { getFirstPickupStore, filterPickupProductItems } from '@/extensions/bopis/lib/basket-utils';
import { usePickup } from '@/extensions/bopis/context/pickup-context';
// @sfdc-extension-block-end SFDC_EXT_BOPIS
import { UITarget } from '@/targets/ui-target';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { useCartReview } from '@/extensions/store-locator/providers/cart-review-context';
import StoreCartReview from '@/extensions/store-locator/components/store-cart-review';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

// utils
import {
    isStandardProduct,
    isBonusProduct,
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    getBonusProductType,
    isRuleBasedPromotion,
    type EnrichedProductItem,
} from '@/lib/product/product-utils';
import { useCartInventoryValidation, type DeliveryInventoryOverride } from '@/lib/cart/inventory-validation';
import { getBonusDiscountSlotsForPromotion, getPromotionCalloutTextFromProduct } from '@/lib/cart/bonus-product-utils';
import { CartInventoryErrorBanner } from '@/components/cart/cart-inventory-error-banner';
import { routes } from '@/route-paths';

// @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
const LazyCartSubstitutionButton = lazy(() => import('@/components/cart/cart-substitution-button'));
const UnavailableGroup = lazy(() => import('@/components/cart/unavailable-group'));
const MemoizedOrderSummary = memo(OrderSummary);

const LazyBonusProductSelection = lazy(() => import('@/components/cart/bonus-product-selection'));
const EMPTY_WISHLIST: string[] = [];

export type CartLineRenderer = (
    item: ShopperBasketsV2.schemas['ProductItem'],
    product: ShopperProducts.schemas['Product'] | undefined,
    selection: ReactNode,
    onRemoved: (focusedRow: HTMLElement | null) => void,
    headingLevel: 2 | 3 | 4,
    extras: ReactNode,
    delivery: ReactNode,
    unavailable?: boolean
) => ReactElement | undefined;

function CartProductItems({
    selectionEnabled,
    renderCheckbox,
    renderGift,
    renderCartLine,
    onCartLineRemoved,
    renderCartLineActions,
    headingLevel,
    headingLevelForItem,
    isUnavailableForItem,
    secondaryActions,
    unavailableActions,
    deliveryActions,
    ...props
}: Omit<ComponentProps<typeof ProductItemsList>, 'lineItemExtra' | 'renderItem'> & {
    selectionEnabled: boolean;
    renderCheckbox: (itemId: string) => ReactNode;
    renderGift: (product: EnrichedProductItem) => ReactElement | undefined;
    renderCartLine?: CartLineRenderer;
    onCartLineRemoved: (focusedRow: HTMLElement | null) => void;
    renderCartLineActions: (product: EnrichedProductItem) => ReactNode;
    isUnavailableForItem: (item: ShopperBasketsV2.schemas['ProductItem']) => boolean;
    unavailableActions: (product: EnrichedProductItem) => ReactElement | undefined;
}) {
    const renderLeading = useCallback(
        (product: EnrichedProductItem) => (product.itemId ? renderCheckbox(product.itemId) : null),
        [renderCheckbox]
    );
    const lineItemExtra = useCallback(
        (product: EnrichedProductItem) => (isUnavailableForItem(product) ? undefined : renderGift(product)),
        [isUnavailableForItem, renderGift]
    );
    const resolvedSecondaryActions = useCallback(
        (product: EnrichedProductItem) =>
            isUnavailableForItem(product) ? unavailableActions(product) : secondaryActions?.(product),
        [isUnavailableForItem, unavailableActions, secondaryActions]
    );
    const renderItem = useMemo(
        () =>
            renderCartLine
                ? (
                      item: ShopperBasketsV2.schemas['ProductItem'],
                      product: ShopperProducts.schemas['Product'] | undefined,
                      enriched: EnrichedProductItem
                  ) =>
                      renderCartLine(
                          item,
                          product,
                          selectionEnabled && item.itemId ? renderCheckbox(item.itemId) : null,
                          onCartLineRemoved,
                          (headingLevelForItem?.(item) ?? headingLevel) === 'h4'
                              ? 4
                              : (headingLevelForItem?.(item) ?? headingLevel) === 'h3'
                                ? 3
                                : 2,
                          <>
                              {renderGift(enriched)}
                              {renderCartLineActions(enriched)}
                          </>,
                          deliveryActions?.(enriched),
                          isUnavailableForItem(item)
                      )
                : undefined,
        [
            renderCartLine,
            renderCheckbox,
            selectionEnabled,
            onCartLineRemoved,
            headingLevel,
            headingLevelForItem,
            isUnavailableForItem,
            deliveryActions,
            renderGift,
            renderCartLineActions,
        ]
    );
    return (
        <ProductItemsList
            {...props}
            headingLevel={headingLevel}
            headingLevelForItem={headingLevelForItem}
            isUnavailableForItem={isUnavailableForItem}
            secondaryActions={resolvedSecondaryActions}
            deliveryActions={deliveryActions}
            lineItemExtra={lineItemExtra}
            lineItemLeading={selectionEnabled ? renderLeading : undefined}
            renderItem={renderItem}
        />
    );
}
const LazyBonusProductModal = lazy(() =>
    import('@/components/bonus-product-modal').then((m) => ({ default: m.BonusProductModal }))
);
const LazyCartItemAddToWishlistButton = lazy(() =>
    import('@/components/cart/cart-item-add-to-wishlist-button').then((m) => ({
        default: m.CartItemAddToWishlistButton,
    }))
);

/**
 * Props for the CartContent component
 *
 * @interface CartContentProps
 * @property {ShopperBasketsV2.schemas['Basket'] | undefined} basket - The basket data from the loader
 * @property {Record<string, ShopperProducts.schemas['Product']>} [productsByItemId] - Item ID to product mapping
 * @property {Record<string, ShopperPromotions.schemas['Promotion']>} [promotions] - Promotion ID to promotion mapping
 * @property {string[]} [wishlistProductIds] - Product IDs in the shopper wishlist (from cart loader) for line-level wishlist state after refresh
 * @property {ReactNode} [recommendationsSlot] - Below-the-fold recommendations region; the route owns recommender selection, i18n, and promise pinning
 */
interface CartContentProps {
    basket: ShopperBasketsV2.schemas['Basket'] | undefined;
    productsByItemId: Record<string, ShopperProducts.schemas['Product']>;
    bonusProductsById: Record<string, ShopperProducts.schemas['Product']>;
    promotions?: Record<string, ShopperPromotions.schemas['Promotion']>;
    wishlistProductIds?: readonly string[];
    wishlistProductIdsPromise?: Promise<string[]>;
    renderCartLine?: CartLineRenderer;
    checkoutPending?: boolean;
    deliveryInventoryOverride?: DeliveryInventoryOverride;
    checkoutBlocked?: boolean;
    checkoutBlockReason?: ReactNode;
    unifiedFulfillmentRows?: boolean;
    renderEmptyCart?: (headingRef: (node: HTMLElement | null) => void) => ReactElement;
    recommendationsSlot?: ReactNode;
    /** The booking owner supplies both trusted context and its working editor. */
    fulfillmentContext?: CartFulfillmentContext;
    ruleBasedBonusProductsPromise: Promise<Record<string, ShopperSearch.schemas['ProductSearchHit'][]>>;
    onBulkRemovalStarting?: (ids: readonly string[]) => void;
    onBulkRemovalSettled?: () => void;
    onEmptyHeading?: (node: HTMLElement | null) => void;
    departmentOrder?: readonly string[];
    navigationRoot?: Promise<ShopperProducts.schemas['Category'] | undefined>;
    selectionHeaderStyle?: { icon: ReactNode; triggerClassName?: string };
}

/**
 * CartContent component that displays the shopping cart with items or empty state
 *
 * Features:
 * - Conditional rendering: Empty cart state when no items, full cart when items exist
 * - Responsive layout: Desktop grid (66% items, 33% summary) with mobile CTA section
 * - Component composition: Orchestrates CartTitle, ProductItemsList
 * - Data integration: Accepts basket, product mappings, and promotion mappings
 * - Mobile optimization: Separate mobile checkout section for better UX
 * - Accessibility: Proper semantic structure with test identifiers
 *
 * @param props - Component props
 * @returns JSX element representing the cart content
 */
export default function CartContent(props: CartContentProps) {
    return (
        <CartSwapBoundary basket={props.basket}>
            <CartContentBody {...props} />
        </CartSwapBoundary>
    );
}
function CartContentBody({
    basket,
    productsByItemId,
    bonusProductsById,
    promotions,
    wishlistProductIds = EMPTY_WISHLIST,
    wishlistProductIdsPromise,
    unifiedFulfillmentRows = false,
    renderEmptyCart,
    recommendationsSlot,
    fulfillmentContext,
    ruleBasedBonusProductsPromise,
    onBulkRemovalStarting,
    onBulkRemovalSettled,
    onEmptyHeading,
    departmentOrder,
    deliveryInventoryOverride,
    selectionHeaderStyle,
    renderCartLine,
    checkoutPending = false,
    checkoutBlocked = false,
    checkoutBlockReason,
}: CartContentProps): ReactElement {
    const { t } = useTranslation('cart');
    const tFulfillment = useCartFulfillmentTranslation();
    const swapping = useCartSwapPending();
    const config = useConfig();
    const selected: { inventoryId?: string; retainedIds?: Set<string>; assessedShortageIds?: Set<string> } = {};
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const commerce = useStoreCommerceState();
    const review = useCartReview();
    selected.assessedShortageIds = new Set(
        review?.assessment?.lines
            .filter(
                (line) =>
                    (line.components?.length ||
                        basket?.productItems?.some(
                            (item) => item.itemId === line.itemId && item.bonusProductLineItem
                        )) &&
                    ['unavailable', 'insufficient-quantity'].includes(line.status)
            )
            .map((line) => line.itemId) ?? []
    );
    selected.retainedIds = new Set(
        review?.assessment?.lines
            .filter((line) => !line.inventoryMatches && ['unavailable', 'insufficient-quantity'].includes(line.status))
            .map((line) => line.itemId) ?? []
    );
    selected.inventoryId = isStoreCartReviewEnabled(config, basket?.currency)
        ? commerce?.selectedStoreInfo?.inventoryId
        : undefined;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    const unavailable = (config.pages.cart.enableSubstitutions === true ? (basket?.productItems ?? []) : []).flatMap(
        (item) => {
            const product = item.itemId ? productsByItemId[item.itemId] : undefined;
            const isPickup = Boolean(
                item.shipmentId &&
                    basket?.shipments?.some(
                        (shipment) => shipment.shipmentId === item.shipmentId && shipment.c_fromStoreId
                    )
            );
            const nativeDeliveryAvailable =
                product &&
                !isPickup &&
                !selected.inventoryId &&
                typeof product.c_localInventoryId !== 'string' &&
                deliveryInventoryOverride?.(item, product) === true;
            return product &&
                (selected.assessedShortageIds?.has(item.itemId ?? '') ||
                    (!isBonusProduct(item) &&
                        !nativeDeliveryAvailable &&
                        hasCartStockShortage(
                            basket ?? {},
                            item,
                            product,
                            selected.inventoryId,
                            selected.retainedIds?.has(item.itemId ?? '') ?? false
                        )))
                ? [{ ...product, ...item }]
                : [];
        }
    );
    const inventoryValidation = useCartInventoryValidation(basket, productsByItemId, deliveryInventoryOverride);
    const confirmedIssues = useMemo(
        () => confirmedInventoryIssues(basket, productsByItemId, inventoryValidation.itemsExceedingInventory),
        [basket, productsByItemId, inventoryValidation.itemsExceedingInventory]
    );
    const availabilityEnabled = config.features.storeAvailability?.enabled === true;
    const unavailableIds = useMemo(
        () =>
            new Set([
                ...unavailable.map((item) => item.itemId),
                ...(availabilityEnabled ? confirmedIssues.map((issue) => issue.itemId) : []),
            ]),
        [unavailable, availabilityEnabled, confirmedIssues]
    );
    // Load only after a shortage appears, then retain the picker owner while its assessment
    // is invalidated by submission/revalidation. Unmounting it can lose an in-flight sheet.
    const shortageMounted = useRef({ basketId: basket?.basketId, needed: false });
    if (shortageMounted.current.basketId !== basket?.basketId)
        shortageMounted.current = { basketId: basket?.basketId, needed: false };
    if (unavailableIds.size > 0) shortageMounted.current.needed = true;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    // The shortage warning already owns Swap/Remove for these lines. Keep the shared review for
    // recovery, quantity/assignment resolution and errors without rendering each shortage twice.
    const unresolved = review?.assessment?.lines.filter((line) => line.status !== 'available') ?? [];
    const warningOwnsReview =
        review?.assessment?.status === 'needs-attention' &&
        !review.loading &&
        !review.error &&
        !review.mutationPending &&
        unresolved.length > 0 &&
        unresolved.every((line) => unavailableIds.has(line.itemId));
    const { t: tReview } = useTranslation('extStoreLocator');
    const removeControls = useRef(new Map<string, HTMLButtonElement>());
    const editControls = useRef(new Map<string, HTMLButtonElement>());
    const openCartControl = (controls: Map<string, HTMLButtonElement>, itemId: string) => {
        const control = controls.get(itemId);
        control?.focus();
        control?.click();
    };
    const reviewBlockedReason = review?.inventoryBlocked
        ? tReview('storeLocator.cartReview.checkoutBlocked')
        : undefined;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    const fulfillmentBlockedReason = violatesFulfillmentPolicy(basket, config.pages.cart.allowMixedFulfillment)
        ? t('mixedFulfillmentRestricted')
        : undefined;
    // Resolve eligibility before loading the optional UI so unsupported offers do not flash a placeholder.
    const shippingOffer =
        config.features.deliveryProgress?.enabled === true && basket ? getShippingOffer(basket) : undefined;
    const cartHeading = useRef<HTMLElement>(null);
    const removedLineFocus = useRef<HTMLElement | null>(null);
    const onCartLineRemoved = useCallback((focusedRow: HTMLElement | null) => {
        removedLineFocus.current = focusedRow;
    }, []);
    useLayoutEffect(() => {
        const previous = removedLineFocus.current;
        if (!previous) return;
        removedLineFocus.current = null;
        if (!previous.isConnected && document.activeElement === document.body) cartHeading.current?.focus();
    }, [basket]);
    const bulkRemovalPending = useRef<readonly string[] | null>(null);
    const { addToast } = useToast();
    const restoreBulkRemovalFocus = () => {
        const focused = document.activeElement;
        if (focused === document.body || focused?.closest('[data-slot="select-bar-actions"]')) {
            cartHeading.current?.focus();
        }
    };
    useLayoutEffect(() => {
        if (
            bulkRemovalPending.current !== null &&
            basket?.productItems &&
            bulkRemovalPending.current.every((id) => !basket.productItems?.some((item) => item.itemId === id))
        ) {
            const count = bulkRemovalPending.current.length;
            bulkRemovalPending.current = null;
            restoreBulkRemovalFocus();
            if (basket.productItems.length === 0) addToast(t('selection.removed', { count }), 'success');
        }
    }, [addToast, basket, t]);
    const cartLayout = getCartLayout(uiConfig.pages.cart);
    const compactFulfillment = cartLayout.fulfillmentPresentation === 'compact';
    const resolvedDepartmentOrder = departmentOrder ?? cartLayout.departmentOrder;

    // Calculate total item count for page heading
    const lineCount = (items: readonly ShopperBasketsV2.schemas['ProductItem'][]) =>
        cartLayout.countMode === 'lines' ? items.length : countCartItems(items);
    const totalItems = lineCount(basket?.productItems ?? []);
    const pageHeading = t('itemCount', { count: totalItems });

    // TEMPORARY: State to facilitate bonus product modal development
    const [bonusModalOpen, setBonusModalOpen] = useState(false);
    const [selectedBonusProduct, setSelectedBonusProduct] = useState<{
        productId: string;
        productName: string;
        promotionId: string;
        bonusDiscountLineItemId: string;
        maxBonusItems: number;
    } | null>(null);

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const pickup = usePickup();
    const store = getFirstPickupStore(basket, pickup?.pickupStores);
    const pickupItems = filterPickupProductItems(basket).filter((item) => !unavailableIds.has(item.itemId));
    // Scope the "Change Store" picker to the item being collected so an inventory-aware picker can pre-disable
    // boutiques that don't stock it. Only a single-item pickup group gives an accurate signal — for a mixed group
    // one product's stock can't stand in for the others, so leave the picker unscoped.
    const pickupContext =
        pickupItems.length === 1 && pickupItems[0]?.productId
            ? { productId: pickupItems[0].productId, quantity: pickupItems[0].quantity ?? 1 }
            : undefined;
    // @sfdc-extension-block-end SFDC_EXT_BOPIS

    // Validate cart-wide inventory for checkout button state
    let showExpressCheckout = !inventoryValidation.hasInventoryIssues && !fulfillmentBlockedReason;
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    showExpressCheckout = showExpressCheckout && !reviewBlockedReason;
    const reviewCheckoutState: { reason?: string } = {
        reason: unavailable.length ? t('substitutes.checkoutBlocked') : undefined,
    };
    // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
    reviewCheckoutState.reason = reviewCheckoutState.reason ?? reviewBlockedReason;
    reviewCheckoutState.reason = reviewCheckoutState.reason ?? fulfillmentBlockedReason;
    showExpressCheckout = showExpressCheckout && !reviewCheckoutState.reason;

    // Per-BLI slot rows for the currently-selected promotion. Gated on `selectedBonusProduct` so the basket walk
    // only runs after the user opens the modal — the modal is null for the overwhelming majority of cart sessions.
    const bonusDiscountSlots = useMemo(
        () => (selectedBonusProduct ? getBonusDiscountSlotsForPromotion(basket, selectedBonusProduct.promotionId) : []),
        [basket, selectedBonusProduct]
    );

    // Sync cart page loader basket into basket context pre-paint, so descendants like CartDeliveryOption observe the
    // hydrated basket on the first painted frame.
    // Shape-safe: no basket read or mutation sets `expand`, so every response carries the SCAPI default and can't
    // down-shape provider consumers.
    const updateBasket = useBasketUpdater();
    useLayoutEffect(() => {
        if (basket?.basketId) {
            updateBasket(basket);
        }
    }, [basket, updateBasket]);

    // The mobile order-summary panel below is `position: fixed`, so it can grow (e.g. when its
    // accordion expands) and visually cover cart line items beneath it at narrow widths (WCAG
    // 1.4.10 reflow, 2.4.11 focus obscured). Three cooperating mechanisms keep an underlying cart
    // control reachable:
    //   - The panel itself is height-capped (`max-h-[calc(100dvh-4rem)]`) and scrolls internally
    //     (`overflow-y-auto overscroll-contain`), so however far its accordion expands it can never
    //     fill the whole viewport at 400% zoom — at least a 4rem band always stays above it.
    //   - `--cart-mobile-summary-spacer`, the panel's live (capped) height, is consumed as real
    //     bottom padding on the scrollable content below (see `sf-cart-container`), so there is
    //     always genuine layout space to scroll content out from under the panel. This is what
    //     prevents overlap for pointer/zoom users; scroll-padding alone only affects focus-scroll
    //     targeting, not layout.
    //   - `scroll-padding-bottom` (same technique this codebase already uses for the sticky header
    //     via `scroll-padding-top`) plus a `focusin` handler (see below) keep keyboard focus clear
    //     of the panel. scroll-padding is only a targeting hint — the browser skips it entirely for
    //     a control it deems already visible in the raw viewport — so the handler is what actually
    //     guarantees a focused control is lifted fully above the panel.
    //
    // The spacer + focusin wiring is driven by a ref callback (not a mount-once effect) so its
    // lifecycle follows the panel DOM node: the panel is only rendered for a non-empty cart, so if
    // the cart starts empty and later fills (e.g. revalidation after an add), the callback runs when
    // the node mounts and wires everything then. A `[]`-dependency effect would have bailed on the
    // first empty render and never re-run. On detach we restore the root's prior inline values
    // instead of clearing them, so we never stomp a `scroll-padding-bottom` another owner set on the
    // shared <html> element.
    const syncMobileSummarySpacer = useCallback((panel: HTMLDivElement | null) => {
        if (!panel) {
            return;
        }
        const root = document.documentElement;
        const priorScrollPaddingBottom = root.style.scrollPaddingBottom;
        const priorSpacer = root.style.getPropertyValue('--cart-mobile-summary-spacer');
        const syncPanelHeight = () => {
            const height = `${panel.offsetHeight}px`;
            root.style.scrollPaddingBottom = height;
            root.style.setProperty('--cart-mobile-summary-spacer', height);
        };
        syncPanelHeight();
        const observer = new ResizeObserver(syncPanelHeight);
        observer.observe(panel);

        // The fixed panel obscures only the cart's own scrolling content, so focus corrections are
        // scoped to that region — the scrollable cart container the panel is nested inside. The
        // listener is attached to `document` (focus can land anywhere), but other fixed or portaled
        // UI at these narrow widths also reports focus here: the fixed tracking-consent dialog and
        // dialogs/menus React portals to `document.body`. Their bottom edge can overlap the panel
        // too, but they are pinned to the viewport — scrolling the page would move the cart behind
        // them while they stayed put, never clearing the (unrelated) overlap. Restricting the lift
        // to controls inside `sf-cart-container` ignores every out-of-cart overlay.
        const cartContent = panel.closest('[data-testid="sf-cart-container"]');

        // Bottom edge of any header pinned across the top of the viewport, so the lift below never
        // parks a control behind it. A control shoved up behind the header is as obscured as one left
        // behind the panel (WCAG 2.4.11). Verticals differ here: the canonical header goes `static` at
        // the short heights 400% zoom produces (dropping out of the way), while the cosmetic header
        // stays `fixed`/`sticky` at the top — so this measures the live header rather than assuming a
        // vertical. Returns 0 when no header is pinned (e.g. canonical at short height), making the
        // clamp a no-op there.
        const topChromeBottom = () => {
            let bottom = 0;
            for (const header of document.querySelectorAll('header')) {
                const position = getComputedStyle(header).position;
                if (position !== 'fixed' && position !== 'sticky') {
                    continue;
                }
                const rect = header.getBoundingClientRect();
                if (rect.top <= 0 && rect.bottom > bottom) {
                    bottom = rect.bottom;
                }
            }
            return bottom;
        };

        // Native focus scrolling (even with the scroll-padding-bottom above) does not reliably lift
        // a focused control clear of the fixed panel: the browser treats a control as "visible" when
        // it is anywhere inside the raw viewport, so one whose lower edge sits behind the panel is
        // left partially obscured (WCAG 2.4.11). When focus lands on a cart control below the panel's
        // top edge, nudge the page up just enough that the control sits fully above the panel with a
        // small buffer. No-ops when the panel isn't displayed (md+ desktop, `offsetHeight === 0`),
        // when the focused control is inside the panel itself (its own trigger/checkout controls), or
        // when it is outside the cart content (a fixed/portaled overlay — see above).
        const FOCUS_CLEARANCE_BUFFER_PX = 8;
        const keepFocusClearOfPanel = (event: FocusEvent) => {
            const target = event.target as HTMLElement | null;
            if (!target || panel.offsetHeight === 0 || panel.contains(target)) {
                return;
            }
            if (!cartContent || !cartContent.contains(target)) {
                return;
            }
            const targetRect = target.getBoundingClientRect();
            const overlap = targetRect.bottom - panel.getBoundingClientRect().top;
            if (overlap <= 0) {
                return;
            }
            // Cap the lift at the header's bottom edge: never scroll the control's top above a pinned
            // header. When the band between the header and the panel is shorter than the control, lift
            // only as far as the header allows — the control's top then rests just below the header,
            // keeping it partially visible (2.4.11 asks that it be not *entirely* hidden) rather than
            // pushing it out of sight behind the header.
            const maxLift = Math.max(0, targetRect.top - topChromeBottom());
            const lift = Math.min(overlap + FOCUS_CLEARANCE_BUFFER_PX, maxLift);
            if (lift > 0) {
                window.scrollBy({ top: lift });
            }
        };
        document.addEventListener('focusin', keepFocusClearOfPanel);

        return () => {
            observer.disconnect();
            document.removeEventListener('focusin', keepFocusClearOfPanel);
            if (priorScrollPaddingBottom) {
                root.style.scrollPaddingBottom = priorScrollPaddingBottom;
            } else {
                root.style.removeProperty('scroll-padding-bottom');
            }
            if (priorSpacer) {
                root.style.setProperty('--cart-mobile-summary-spacer', priorSpacer);
            } else {
                root.style.removeProperty('--cart-mobile-summary-spacer');
            }
        };
    }, []);

    // Render prop function for cart-specific secondary actions
    const cartSecondaryActions = useCallback(
        (product: EnrichedProductItem, includeRemove = true, onlyRemove = false) => {
            // Return undefined if no itemId - this will hide the buttons in the UI
            const itemId = product.itemId;
            if (!itemId) {
                return undefined;
            }

            const isBonusProd = isBonusProduct(product);
            const isStandardProd = isStandardProduct(product);
            let showStandardEdit = false;
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            showStandardEdit = !!review && !!productsByItemId[itemId];
            const shouldShowEditButton = !onlyRemove && (!isStandardProd || showStandardEdit) && !isBonusProd;
            const shouldShowWishlist = !onlyRemove && !isBonusProd;

            return (
                <div className="flex flex-wrap gap-2">
                    {includeRemove && (
                        <RemoveItemButtonWithConfirmation
                            itemId={itemId}
                            className="pl-0"
                            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                            buttonRef={(element) => {
                                if (element) removeControls.current.set(itemId, element);
                                else removeControls.current.delete(itemId);
                            }}
                            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                        />
                    )}
                    {shouldShowEditButton && (
                        <CartItemEditButton
                            product={product}
                            className="pl-0"
                            // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                            buttonRef={(element) => {
                                if (element) editControls.current.set(itemId, element);
                                else editControls.current.delete(itemId);
                            }}
                            // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                        />
                    )}
                    {shouldShowWishlist && (
                        <Suspense fallback={null}>
                            {wishlistProductIdsPromise ? (
                                <Await
                                    resolve={wishlistProductIdsPromise}
                                    errorElement={
                                        <LazyCartItemAddToWishlistButton
                                            product={product}
                                            wishlistProductIds={EMPTY_WISHLIST}
                                            className="pl-0"
                                        />
                                    }>
                                    {(ids: string[]) => (
                                        <LazyCartItemAddToWishlistButton
                                            product={product}
                                            wishlistProductIds={ids}
                                            className="pl-0"
                                        />
                                    )}
                                </Await>
                            ) : (
                                <LazyCartItemAddToWishlistButton
                                    product={product}
                                    wishlistProductIds={wishlistProductIds}
                                    className="pl-0"
                                />
                            )}
                        </Suspense>
                    )}
                </div>
            );
        },
        [
            wishlistProductIds,
            wishlistProductIdsPromise,
            productsByItemId,
            // @sfdc-extension-line SFDC_EXT_STORE_LOCATOR
            review,
        ]
    );

    const unavailableCartActions = useCallback(
        (product: EnrichedProductItem) => cartSecondaryActions(product, true, true),
        [cartSecondaryActions]
    );

    const renderCartLineActions = useCallback(
        (product: EnrichedProductItem) => cartSecondaryActions(product, false),
        [cartSecondaryActions]
    );

    /**
     * Gift checkbox rendered at the end of each cart line-item's right column (layout only).
     * Not persisted: no SCAPI / basket update is wired yet.
     * Wire to updateItemInBasket (or equivalent) when line-level gift is supported — see e2e/specs/checkout/gift-message.spec.md.
     * "Learn more" is a non-navigating control until a destination (e.g. modal or policy page) is defined.
     */
    const CartLineItemGift = useCallback(
        (product: EnrichedProductItem): ReactElement | undefined => {
            if (!product.itemId || isBonusProduct(product)) {
                return undefined;
            }
            const fieldId = `cart-gift-${product.itemId}`;
            return (
                <div className="flex flex-wrap items-center justify-start gap-x-2 gap-y-1 md:justify-end">
                    <Checkbox id={fieldId} />
                    <div className="flex flex-wrap items-center gap-1">
                        <Label
                            htmlFor={fieldId}
                            className="text-sm font-normal leading-none text-foreground cursor-pointer">
                            {t('lineItem.giftLabel')}
                        </Label>
                        <Button
                            type="button"
                            variant="ghost"
                            className="text-sm font-normal leading-none text-foreground cursor-pointer shrink-0 p-0 h-auto">
                            {t('lineItem.giftLearnMore')}
                        </Button>
                    </div>
                </div>
            );
        },
        [t]
    );

    // Per-line pickup vs delivery (BOPIS). Defined only inside the extension block so a
    // storefront that strips SFDC_EXT_BOPIS does not reference CartDeliveryOption after its import is removed.
    const cartDeliveryActionsState: { value: ((product: EnrichedProductItem) => ReactElement) | undefined } = {
        value: undefined,
    };
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    cartDeliveryActionsState.value = useCallback(
        (product: EnrichedProductItem) => (
            <CartDeliveryOption key={product.itemId || product.productId} product={product} />
        ),
        []
    );
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const cartDeliveryActions = cartDeliveryActionsState.value;

    const isUnavailableForItem = useCallback(
        (item: ShopperBasketsV2.schemas['ProductItem']) => Boolean(item.itemId && unavailableIds.has(item.itemId)),
        [unavailableIds]
    );
    const headingLevelForItem = useCallback(
        (item: ShopperBasketsV2.schemas['ProductItem']) =>
            compactFulfillment && item.itemId && unavailableIds.has(item.itemId) ? ('h3' as const) : undefined,
        [compactFulfillment, unavailableIds]
    );

    // Check if cart is empty
    if (!basket || !basket.productItems || basket.productItems.length === 0) {
        const headingRef = (node: HTMLElement | null) => {
            cartHeading.current = node;
            onEmptyHeading?.(node);
        };
        return renderEmptyCart ? renderEmptyCart(headingRef) : <CartEmpty headingRef={headingRef} />;
    }

    const deliveryItemsState = { value: basket.productItems.filter((item) => !unavailableIds.has(item.itemId)) };

    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    // Only filter pickup items from delivery if we have a store to render them in the pickup section
    // If no store exists, render all items as delivery items
    const pickupShipmentId = new Set(basket?.shipments?.filter((s) => s.c_fromStoreId).map((s) => s.shipmentId));
    deliveryItemsState.value = store
        ? deliveryItemsState.value.filter((item) => !item.shipmentId || !pickupShipmentId.has(item.shipmentId))
        : deliveryItemsState.value;

    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const deliveryItems = deliveryItemsState.value;
    const unknownInventory = confirmedIssues.length !== inventoryValidation.itemsExceedingInventory.length;
    const { unavailableItems } = partitionCartItemsByAvailability(
        basket.productItems,
        availabilityEnabled && !config.pages.cart.enableSubstitutions ? confirmedIssues : []
    );
    const availableDeliveryItems = deliveryItems.filter((item) => !item.itemId || !unavailableIds.has(item.itemId));
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    const availablePickupItems = store
        ? pickupItems.filter((item) => !item.itemId || !unavailableIds.has(item.itemId))
        : [];
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    // The offer selector already checks for one resolved delivery shipment and excludes pickup.
    const showFulfillmentSummary = typeof fulfillmentContext?.openContext === 'function' || Boolean(shippingOffer);
    const inventoryBlockMessage = unknownInventory
        ? tFulfillment('unavailable.availabilityUnknown')
        : availabilityEnabled
          ? tFulfillment('unavailable.checkoutBlockedRemove')
          : undefined;

    // TEMPORARY: Logic to facilitate bonus product modal - extract bonus product data
    const bonusDiscountItems = basket?.bonusDiscountLineItems || [];
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const reviewVisibleItems = [...deliveryItems, ...unavailable];
    // @sfdc-extension-block-start SFDC_EXT_BOPIS
    if (store) reviewVisibleItems.push(...pickupItems);
    // @sfdc-extension-block-end SFDC_EXT_BOPIS
    const reviewLineActions = Object.fromEntries(
        reviewVisibleItems
            .filter((item) => item.itemId)
            .map((item) => {
                const bonusType = getBonusProductType(item, bonusDiscountItems);
                return [
                    String(item.itemId),
                    {
                        remove: bonusType !== 'auto',
                        keep: !bonusType,
                        changeQuantity:
                            !bonusType && !unavailableIds.has(item.itemId) && !!productsByItemId[String(item.itemId)],
                    },
                ];
            })
    );
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

    // TEMPORARY: Handler to facilitate bonus product modal - open modal with selected product
    const handleBonusProductSelect = (
        productId: string,
        productName: string,
        promotionId: string,
        bonusDiscountLineItemId: string,
        maxBonusItems: number
    ) => {
        setSelectedBonusProduct({ productId, productName, promotionId, bonusDiscountLineItemId, maxBonusItems });
        setBonusModalOpen(true);
    };

    const renderCartItems = (
        items: ShopperBasketsV2.schemas['ProductItem'][],
        renderCheckbox: (itemId: string) => ReactNode,
        sections?: ComponentProps<typeof ProductItemsList>['sections'],
        // @sfdc-extension-line SFDC_EXT_BOPIS
        isPickup = false
    ) => {
        return (
            <CartProductItems
                headingLevel={resolvedDepartmentOrder.length ? 'h4' : sections ? 'h3' : undefined}
                headingLevelForItem={headingLevelForItem}
                isUnavailableForItem={isUnavailableForItem}
                unavailableActions={unavailableCartActions}
                sections={sections}
                promotions={promotions}
                productItems={items}
                allProductItems={basket?.productItems}
                productsByItemId={productsByItemId}
                bonusDiscountLineItems={bonusDiscountItems}
                secondaryActions={cartSecondaryActions}
                deliveryActions={cartDeliveryActions}
                selectionEnabled={cartLayout.bulkSelection}
                renderCheckbox={renderCheckbox}
                renderGift={CartLineItemGift}
                renderCartLine={renderCartLine}
                onCartLineRemoved={onCartLineRemoved}
                renderCartLineActions={renderCartLineActions}
                departmentGrouping={
                    cartLayout.catalogDepartmentGrouping || resolvedDepartmentOrder.length || sections
                        ? {
                              departmentOrder: resolvedDepartmentOrder,
                              otherLabel: tFulfillment('departments.other'),
                              headingLevel: 3,
                          }
                        : undefined
                }
                // @sfdc-extension-line SFDC_EXT_BOPIS
                isPickup={isPickup}
                // @sfdc-extension-block-start SFDC_EXT_BOPIS
                isPickupForItem={
                    sections ? (item) => !!item.shipmentId && pickupShipmentId.has(item.shipmentId) : undefined
                }
                // @sfdc-extension-block-end SFDC_EXT_BOPIS
            />
        );
    };

    return (
        <div
            className="flex-1 min-h-screen bg-background mb-10 md:mb-10 pb-[var(--cart-mobile-summary-spacer,8rem)] md:pb-0"
            data-testid="sf-cart-container"
            data-swap-pending={swapping || undefined}>
            <CartSwapProgress active={swapping} />
            <div
                inert={swapping || undefined}
                aria-busy={swapping || undefined}
                className="section-container inert:opacity-60">
                <CartSelection
                    actionsInChildren
                    enabled={cartLayout.bulkSelection}
                    pending={checkoutPending}
                    basket={basket}
                    excludedItemIds={unavailableIds}
                    onRemoved={(updatedBasket) => {
                        restoreBulkRemovalFocus();
                        if (updatedBasket.productItems?.length) onBulkRemovalSettled?.();
                    }}
                    onStarting={(ids) => {
                        if (onBulkRemovalStarting) onBulkRemovalStarting(ids);
                        else bulkRemovalPending.current = ids;
                    }}
                    onSettled={() => {
                        bulkRemovalPending.current = null;
                        onBulkRemovalSettled?.();
                    }}
                    triggerVariant={selectionHeaderStyle ? 'secondary' : 'outline'}
                    triggerIcon={selectionHeaderStyle?.icon}
                    triggerClassName={selectionHeaderStyle?.triggerClassName}
                    renderHeader={(trigger) => (
                        <div
                            className={
                                selectionHeaderStyle ? 'mb-6 flex flex-wrap items-center justify-between gap-3' : 'mb-6'
                            }>
                            <Typography
                                ref={(node) => {
                                    cartHeading.current = node;
                                }}
                                tabIndex={-1}
                                data-cart-heading
                                variant="h1"
                                as="h1"
                                aria-label={selectionHeaderStyle ? pageHeading : undefined}
                                className={`focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-4${
                                    selectionHeaderStyle ? ' flex items-baseline gap-2 text-3xl md:text-4xl' : ''
                                }`}>
                                {selectionHeaderStyle ? (
                                    <>
                                        <span aria-hidden="true">{t('title')}</span>
                                        <span
                                            aria-hidden="true"
                                            className="text-sm font-normal text-muted-foreground md:text-base">
                                            {t('headingCount', { count: totalItems })}
                                        </span>
                                    </>
                                ) : (
                                    pageHeading
                                )}
                            </Typography>
                            {trigger}
                        </div>
                    )}>
                    {(renderCheckbox, selectionActions) => (
                        <>
                            {/* @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR */}
                            {review && !warningOwnsReview && (
                                <div className="mb-6" data-testid="store-cart-review">
                                    <StoreCartReview
                                        {...review}
                                        storeName={review.storeName || tReview('storeLocator.cartReview.selectedStore')}
                                        lineActions={reviewLineActions}
                                        coveredItemIds={unavailableIds}
                                        onRetry={review.retry}
                                        onKeep={review.keepItem}
                                        renderSubstitutionTrigger={(itemId) => {
                                            const item = basket.productItems?.find((entry) => entry.itemId === itemId);
                                            const product = productsByItemId[itemId];
                                            return item && product ? (
                                                <Suspense fallback={null}>
                                                    <LazyCartSubstitutionButton
                                                        basket={basket}
                                                        product={{ ...product, ...item }}
                                                    />
                                                </Suspense>
                                            ) : null;
                                        }}
                                        onRemove={(itemId) => openCartControl(removeControls.current, itemId)}
                                        onChangeQuantity={(itemId) => openCartControl(editControls.current, itemId)}
                                    />
                                </div>
                            )}
                            {/* @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR */}

                            {showFulfillmentSummary && (
                                <Suspense
                                    fallback={
                                        <div
                                            aria-hidden="true"
                                            className="mb-4 h-14 animate-pulse rounded-ui bg-muted motion-reduce:animate-none md:hidden"
                                        />
                                    }>
                                    <CartFulfillmentSummary
                                        basket={basket}
                                        hasDeliveryItems={Boolean(shippingOffer)}
                                        fulfillmentContext={fulfillmentContext}
                                        presentation={compactFulfillment ? 'compact' : 'standard'}
                                        className="md:hidden"
                                    />
                                </Suspense>
                            )}
                            {/* Mobile Order Summary - visible only on mobile */}
                            <div className="md:hidden mb-3">
                                <div
                                    ref={syncMobileSummarySpacer}
                                    data-testid="sf-cart-mobile-summary-panel"
                                    className="bg-background border-t border-border fixed left-0 right-0 z-50 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain"
                                    style={{ bottom: 'var(--tab-bar-height, 0px)' }}>
                                    <OrderSummaryMobileAccordion
                                        basket={basket}
                                        itemCount={totalItems}
                                        defaultExpanded={false}
                                        contentClassName="max-h-[40vh] overflow-y-auto">
                                        <MemoizedOrderSummary
                                            basket={basket}
                                            showCartItems={false}
                                            showHeading={false}
                                            isEstimate={true}
                                            productsByItemId={productsByItemId}
                                            showPromoCodeForm={true}
                                            showCheckoutAction={false}
                                            checkoutPending={checkoutPending}
                                            checkoutBlocked={checkoutBlocked}
                                            checkoutBlockReason={checkoutBlockReason}
                                            className="border-none !py-0 [--cart-summary-px:1rem]"
                                        />
                                    </OrderSummaryMobileAccordion>
                                    <div className="px-[var(--cart-summary-px)] py-4">
                                        {/* Inventory error banner */}
                                        {fulfillmentBlockedReason && (
                                            <p
                                                id="cart-fulfillment-error-mobile"
                                                role="alert"
                                                className="text-sm text-destructive">
                                                {fulfillmentBlockedReason}
                                            </p>
                                        )}
                                        <CartInventoryErrorBanner
                                            issues={inventoryValidation.itemsExceedingInventory}
                                            message={inventoryBlockMessage}
                                            className="mb-3"
                                            id="cart-inventory-error-mobile"
                                        />
                                        {reviewCheckoutState.reason &&
                                            reviewCheckoutState.reason !== fulfillmentBlockedReason && (
                                                <p role="status" id="store-cart-review-mobile-block">
                                                    {reviewCheckoutState.reason}
                                                </p>
                                            )}
                                        {checkoutBlocked && (
                                            <p role="status" id="cart-checkout-unavailable">
                                                {checkoutBlockReason}
                                            </p>
                                        )}
                                        <Button
                                            asChild={
                                                !inventoryValidation.hasInventoryIssues &&
                                                !checkoutPending &&
                                                !checkoutBlocked &&
                                                !reviewCheckoutState.reason
                                            }
                                            className="w-full text-sm"
                                            disabled={
                                                inventoryValidation.hasInventoryIssues ||
                                                checkoutPending ||
                                                checkoutBlocked ||
                                                !!reviewCheckoutState.reason
                                            }
                                            aria-disabled={
                                                inventoryValidation.hasInventoryIssues ||
                                                checkoutPending ||
                                                checkoutBlocked ||
                                                !!reviewCheckoutState.reason
                                            }
                                            aria-describedby={
                                                fulfillmentBlockedReason
                                                    ? 'cart-fulfillment-error-mobile'
                                                    : reviewCheckoutState.reason
                                                      ? 'store-cart-review-mobile-block'
                                                      : inventoryValidation.hasInventoryIssues
                                                        ? 'cart-inventory-error-mobile'
                                                        : checkoutBlocked
                                                          ? 'cart-checkout-unavailable'
                                                          : undefined
                                            }>
                                            {inventoryValidation.hasInventoryIssues ||
                                            checkoutPending ||
                                            checkoutBlocked ||
                                            !!reviewCheckoutState.reason ? (
                                                <span>{t('checkout.continueToCheckout')}</span>
                                            ) : (
                                                <Link
                                                    to={routes.checkout}
                                                    onClick={() => getOrCreateCheckoutCorrelationId()}>
                                                    {t('checkout.continueToCheckout')}
                                                </Link>
                                            )}
                                        </Button>
                                        {showExpressCheckout && !checkoutPending && !checkoutBlocked && (
                                            <UITarget targetId="sfcc.cart.payments.expressCheckout" />
                                        )}
                                    </div>
                                </div>
                                <UITarget targetId="sfcc.cart.bnpl.message" />
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-[66%_1fr] lg:gap-11">
                                <div className="md:order-2 lg:order-1">
                                    <UITarget targetId="sfcc.cart.promotions.approachingDiscounts" />
                                    {config.pages.cart.enableSubstitutions === true &&
                                        shortageMounted.current.needed && (
                                            <Suspense fallback={null}>
                                                <UnavailableGroup
                                                    basket={basket}
                                                    products={(basket.productItems ?? []).flatMap((item) => {
                                                        const product = item.itemId
                                                            ? productsByItemId[item.itemId]
                                                            : undefined;
                                                        return product ? [{ ...product, ...item }] : [];
                                                    })}
                                                    unavailableIds={unavailableIds}
                                                    renderRemove={(product) => {
                                                        const itemId = product.itemId;
                                                        if (!itemId) return null;
                                                        return (
                                                            <RemoveItemButtonWithConfirmation
                                                                itemId={itemId}
                                                                productName={
                                                                    product.productName ||
                                                                    product.name ||
                                                                    product.productId
                                                                }
                                                                className="px-0 font-bold text-foreground"
                                                                // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
                                                                buttonRef={(element) => {
                                                                    if (element)
                                                                        removeControls.current.set(itemId, element);
                                                                    else removeControls.current.delete(itemId);
                                                                }}
                                                                // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
                                                            />
                                                        );
                                                    }}
                                                />
                                            </Suspense>
                                        )}

                                    {availabilityEnabled || unifiedFulfillmentRows ? (
                                        renderCartItems(basket.productItems ?? [], renderCheckbox, [
                                            {
                                                id: 'unavailable',
                                                items: unavailableItems,
                                                groupByDepartment: !compactFulfillment,
                                                rowClassName: compactFulfillment
                                                    ? '!mt-0 border-x border-warning-border bg-warning-bg px-4'
                                                    : undefined,
                                                lastRowClassName: compactFulfillment
                                                    ? 'rounded-b-ui border-b border-warning-border'
                                                    : undefined,

                                                headingLevel: 3,
                                                header: compactFulfillment ? (
                                                    <div className="flex items-start gap-3 rounded-t-ui border border-warning-border bg-warning-bg px-4 py-4">
                                                        <TriangleAlert
                                                            className="mt-0.5 size-5 shrink-0 text-warning"
                                                            aria-hidden="true"
                                                        />
                                                        <div>
                                                            <h2 className="text-lg font-extrabold">
                                                                {tFulfillment('unavailable.heading')}
                                                            </h2>
                                                            <p className="mt-0.5 text-sm">
                                                                {tFulfillment('unavailable.descriptionRemove')}
                                                            </p>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div className="rounded-ui border border-border bg-muted p-4">
                                                        <h2 className="text-lg font-semibold">
                                                            {tFulfillment('unavailable.heading')}
                                                        </h2>
                                                        <p className="text-sm text-muted-foreground">
                                                            {tFulfillment('unavailable.descriptionRemove')}
                                                        </p>
                                                    </div>
                                                ),
                                                description: tFulfillment('unavailable.heading'),
                                            },
                                            // @sfdc-extension-block-start SFDC_EXT_BOPIS
                                            {
                                                id: 'pickup',
                                                items: availablePickupItems,
                                                header: store ? (
                                                    <CartPickup
                                                        store={store}
                                                        pickupCount={lineCount(availablePickupItems)}
                                                        totalCount={totalItems}
                                                        pickupContext={pickupContext}
                                                    />
                                                ) : undefined,
                                            },
                                            // @sfdc-extension-block-end SFDC_EXT_BOPIS
                                            {
                                                id: 'delivery',
                                                items: availableDeliveryItems,
                                                header: (
                                                    <CartTitle
                                                        basket={basket}
                                                        deliveryCount={lineCount(availableDeliveryItems)}
                                                        totalCount={totalItems}
                                                    />
                                                ),
                                            },
                                        ])
                                    ) : (
                                        <>
                                            {/* @sfdc-extension-block-start SFDC_EXT_BOPIS */}
                                            {/* Group store info cards with their product items */}
                                            {availablePickupItems.length > 0 && store && (
                                                <div
                                                    key={store.id}
                                                    className="md:p-8 p-3 rounded-ui border border-border mb-3">
                                                    <CartPickup
                                                        store={store}
                                                        pickupCount={lineCount(availablePickupItems)}
                                                        totalCount={totalItems}
                                                        pickupContext={pickupContext}
                                                    />
                                                    <div className="mt-4">
                                                        {renderCartItems(
                                                            availablePickupItems,
                                                            renderCheckbox,
                                                            undefined,
                                                            true
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                            {/* @sfdc-extension-block-end SFDC_EXT_BOPIS */}
                                            {/* Show delivery items if any exist */}
                                            {availableDeliveryItems.length > 0 && (
                                                <div
                                                    data-slot="cart-delivery-group"
                                                    className="md:p-8 p-3 rounded-ui border border-muted-foreground/10 mb-3">
                                                    <CartTitle
                                                        basket={basket}
                                                        deliveryCount={lineCount(availableDeliveryItems)}
                                                        totalCount={totalItems}
                                                    />
                                                    {renderCartItems(availableDeliveryItems, renderCheckbox)}
                                                </div>
                                            )}
                                        </>
                                    )}
                                    {selectionActions}
                                </div>
                                <div data-slot="order-summary" className="hidden md:block md:order-1 lg:order-2">
                                    <UITarget targetId="sfcc.cart.orderSummary.before" />
                                    {showFulfillmentSummary && !compactFulfillment && (
                                        <Suspense
                                            fallback={
                                                <div
                                                    aria-hidden="true"
                                                    className="mb-4 h-14 animate-pulse rounded-ui bg-muted motion-reduce:animate-none"
                                                />
                                            }>
                                            <CartFulfillmentSummary
                                                basket={basket}
                                                hasDeliveryItems={Boolean(shippingOffer)}
                                                fulfillmentContext={fulfillmentContext}
                                                presentation={compactFulfillment ? 'compact' : 'standard'}
                                            />
                                        </Suspense>
                                    )}
                                    <MemoizedOrderSummary
                                        basket={basket}
                                        surface="cart"
                                        showCartItems={false}
                                        isEstimate={true}
                                        productsByItemId={productsByItemId}
                                        showPromoCodeForm={true}
                                        showCheckoutAction={true}
                                        inventoryValidation={inventoryValidation}
                                        checkoutBlockedReason={reviewCheckoutState.reason}
                                        inventoryBlockMessage={inventoryBlockMessage}
                                        checkoutPending={checkoutPending}
                                        checkoutBlocked={checkoutBlocked}
                                        checkoutBlockReason={checkoutBlockReason}
                                        className={compactFulfillment ? 'bg-muted border-0' : undefined}
                                        beforeHeading={
                                            compactFulfillment && showFulfillmentSummary ? (
                                                <Suspense fallback={null}>
                                                    <CartFulfillmentSummary
                                                        basket={basket}
                                                        hasDeliveryItems={Boolean(shippingOffer)}
                                                        fulfillmentContext={fulfillmentContext}
                                                        presentation="compact"
                                                        section="slot"
                                                    />
                                                </Suspense>
                                            ) : undefined
                                        }
                                        afterTotals={
                                            compactFulfillment && showFulfillmentSummary ? (
                                                <Suspense fallback={null}>
                                                    <CartFulfillmentSummary
                                                        basket={basket}
                                                        hasDeliveryItems={Boolean(shippingOffer)}
                                                        fulfillmentContext={fulfillmentContext}
                                                        presentation="compact"
                                                        section="progress"
                                                    />
                                                </Suspense>
                                            ) : undefined
                                        }
                                    />
                                    <UITarget targetId="sfcc.cart.bnpl.message" />
                                </div>
                            </div>
                        </>
                    )}
                </CartSelection>

                {/* Bonus Product Carousels - one per bonusDiscountLineItem (lazy chunks reduce cart script size) */}
                {bonusDiscountItems.map((bonusItem, index) => {
                    const isRuleBased = isRuleBasedPromotion(bonusItem);
                    if (!isRuleBased && (!bonusItem.bonusProducts || bonusItem.bonusProducts.length === 0)) {
                        return null;
                    }
                    const promotionId = bonusItem.promotionId;
                    const mappedPromotion = promotionId ? promotions?.[promotionId] : undefined;

                    // `name` only ever comes from the promotions map (the trigger product's productPromotions
                    // carry no name). Keep it distinct — never backfilled from callout or the id.
                    const name = mappedPromotion?.name;

                    // `calloutMsg` prefers the promotions map; pre-selection (and at max) the promo is absent
                    // from that map, so fall back to the trigger product's productPromotions callout. The
                    // trigger product is whichever cart product advertises this promotionId in its
                    // productPromotions[]. N is cart-line small, so a linear scan with early break is fine —
                    // don't "optimize" into a prebuilt map.
                    let calloutMsg = mappedPromotion?.calloutMsg ?? undefined;
                    if (!calloutMsg && promotionId) {
                        for (const candidate of Object.values(productsByItemId)) {
                            const callout = getPromotionCalloutTextFromProduct(candidate, promotionId);
                            if (callout) {
                                calloutMsg = callout;
                                break;
                            }
                        }
                    }

                    // Distinct fields for vertical consumers (cosmetic uses calloutMsg for the title; name is
                    // the BM/admin label). Canonical/fashion title shape is unchanged: callout preferred, then
                    // name — now also populated pre-selection instead of falling back to the generic title.
                    const promotion = name !== undefined || calloutMsg !== undefined ? { name, calloutMsg } : undefined;
                    const promotionName = calloutMsg || name;
                    return (
                        <div key={bonusItem.id || index} data-slot="bonus-products-rail" className="mt-6">
                            <Suspense fallback={null}>
                                <LazyBonusProductSelection
                                    bonusDiscountLineItem={bonusItem}
                                    bonusProductsById={bonusProductsById}
                                    basket={basket}
                                    promotionName={promotionName}
                                    promotion={promotion}
                                    ruleBasedBonusProductsPromise={
                                        isRuleBased ? ruleBasedBonusProductsPromise : undefined
                                    }
                                    onProductSelect={(productId, productName, requiresModal) => {
                                        if (requiresModal) {
                                            handleBonusProductSelect(
                                                productId,
                                                productName,
                                                bonusItem.promotionId || '',
                                                bonusItem.id || '',
                                                bonusItem.maxBonusItems || 0
                                            );
                                        }
                                    }}
                                />
                            </Suspense>
                        </div>
                    );
                })}

                {recommendationsSlot}

                {selectedBonusProduct && (
                    <Suspense fallback={null}>
                        <LazyBonusProductModal
                            open={bonusModalOpen}
                            onOpenChange={setBonusModalOpen}
                            productId={selectedBonusProduct.productId}
                            productName={selectedBonusProduct.productName}
                            promotionId={selectedBonusProduct.promotionId}
                            bonusDiscountLineItemId={selectedBonusProduct.bonusDiscountLineItemId}
                            bonusDiscountSlots={bonusDiscountSlots}
                        />
                    </Suspense>
                )}
            </div>
        </div>
    );
}
