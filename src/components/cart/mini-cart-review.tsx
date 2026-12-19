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
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { useTranslation } from 'react-i18next';
import { isStoreCartReviewEnabled } from '@/lib/shopper-context/store-change-policy';
import { Button } from '@/components/ui/button';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useRef, type ReactNode } from 'react';
import type { ShopperBasketsV2 } from '@/scapi';
import type { BasketItemWithProduct } from '@/hooks/use-mini-cart-data';

import { CartSwapBoundary } from '@/providers/cart-swap';
import { useCartSwapPending } from '@/hooks/use-cart-swap-pending';
import CartSwapProgress from '@/components/cart/cart-swap-progress';
import UnavailableGroup from '@/components/cart/unavailable-group';
import { RemoveItemButtonWithConfirmation } from '@/components/buttons/remove-item-button-with-confirmation';
import { hasCartStockShortage } from '@/lib/cart/substitution-policy';
import { isBonusProduct } from '@/lib/product/product-utils';
// @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
import { CartReviewProvider } from '@/extensions/store-locator/providers/cart-review';
import { useCartReview, type CartReviewResponse } from '@/extensions/store-locator/providers/cart-review-context';
import { useStoreCommerceState } from '@/extensions/store-locator/providers/context';
// @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR

export interface MiniCartReviewPresentation {
    warning?: ReactNode;
    swapping?: boolean;
    progress?: ReactNode;
    unavailableItemIds: ReadonlySet<string | undefined>;
    checkoutBlocked: boolean;
}
export interface MiniCartReviewProps {
    basket: ShopperBasketsV2.schemas['Basket'] | null | undefined;
    products: BasketItemWithProduct[];
    /** The mini-cart basket/products read is still in flight. */
    loading?: boolean;
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    initialReview?: CartReviewResponse;
    initialReviewPending?: boolean;
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    children: (review: MiniCartReviewPresentation) => ReactNode;
}

/** Reuse cart verification and substitution controls for the mini cart's own basket/product snapshot. */
export default function MiniCartReview(props: MiniCartReviewProps) {
    const content = (
        <CartSwapBoundary basket={props.basket}>
            <MiniCartReviewContent {...props} />
        </CartSwapBoundary>
    );
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    return (
        <CartReviewProvider
            basket={props.basket ?? {}}
            basketLoading={props.loading}
            initialReview={props.initialReview}
            initialReviewPending={props.initialReviewPending}>
            {content}
        </CartReviewProvider>
    );
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    return content;
}

function MiniCartReviewContent({ basket, products, children }: MiniCartReviewProps) {
    const swapping = useCartSwapPending();
    const config = useConfig();
    // Mount mutation launchers only after a shortage appears, then retain them through its response.
    const warningMounted = useRef({ basketId: basket?.basketId, needed: false });
    if (warningMounted.current.basketId !== basket?.basketId)
        warningMounted.current = { basketId: basket?.basketId, needed: false };
    const selected: {
        inventoryId?: string;
        retainedIds?: Set<string>;
        assessedShortageIds?: Set<string>;
        blocked?: boolean;
        status?: ReactNode;
    } = {};
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    const { t } = useTranslation('extStoreLocator');
    const commerce = useStoreCommerceState();
    const review = useCartReview();
    selected.inventoryId = isStoreCartReviewEnabled(config, basket?.currency)
        ? commerce?.selectedStoreInfo?.inventoryId
        : undefined;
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
    selected.blocked = review?.inventoryBlocked;
    if (review?.loading)
        selected.status = (
            <p role="status" className="mb-3 text-sm">
                {t('storeLocator.cartReview.loading', { store: review.storeName })}
            </p>
        );
    else if (review?.error)
        selected.status = (
            <div className="mb-3 text-sm">
                <p role="alert">
                    {t(
                        review.error === 'stale'
                            ? 'storeLocator.cartReview.stale'
                            : 'storeLocator.cartReview.unverified'
                    )}
                </p>
                <Button variant="link" onClick={review.retry}>
                    {t('storeLocator.cartReview.retry')}
                </Button>
            </div>
        );
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    const unavailableItemIds = new Set(
        (config.pages.cart.enableSubstitutions === true ? products : [])
            .filter((product) => {
                const source = basket?.productItems?.find((item) => item.itemId === product.itemId);
                return (
                    source &&
                    (selected.assessedShortageIds?.has(product.itemId ?? '') ||
                        (!isBonusProduct(source) &&
                            hasCartStockShortage(
                                basket ?? {},
                                source,
                                product,
                                selected.inventoryId,
                                selected.retainedIds?.has(product.itemId ?? '') ?? false
                            )))
                );
            })
            .map((product) => product.itemId)
    );
    // @sfdc-extension-block-start SFDC_EXT_STORE_LOCATOR
    if (review?.inventoryBlocked && !selected.status && !unavailableItemIds.size) {
        selected.status = (
            <p role="alert" className="mb-3 text-sm">
                {t('storeLocator.cartReview.checkoutBlocked')}
            </p>
        );
    }
    // @sfdc-extension-block-end SFDC_EXT_STORE_LOCATOR
    if (unavailableItemIds.size > 0) warningMounted.current.needed = true;
    return children({
        swapping,
        progress: <CartSwapProgress active={swapping} />,
        checkoutBlocked: !!selected.blocked || unavailableItemIds.size > 0,
        unavailableItemIds,
        warning: basket && (
            <>
                {selected.status}
                {warningMounted.current.needed && (
                    <UnavailableGroup
                        basket={basket}
                        products={products}
                        unavailableIds={unavailableItemIds}
                        renderRemove={(product) =>
                            product.itemId ? (
                                <RemoveItemButtonWithConfirmation
                                    itemId={product.itemId}
                                    productName={product.productName || product.name || product.productId}
                                />
                            ) : null
                        }
                    />
                )}
            </>
        ),
    });
}
