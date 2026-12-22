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
import type { ReactElement, ReactNode } from 'react';
import { OrderOptions } from '@/components/account/order-details/order-options';
import { Link } from '@/components/link';
import { Button } from '@/components/ui/button';
import { Typography } from '@/components/typography';
import {
    ProductItemVariantImage,
    ProductItemVariantName,
    ProductItemVariantAttributes,
} from '@/components/product-item';
import ProductPrice from '@/components/product-price';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useTranslation } from 'react-i18next';
import type { EnrichedProductItem } from '@/lib/product/product-utils';
import type { ShopperOrders, ShopperProducts } from '@/scapi';
import { createProductUrl } from '@/route-paths';
import { accountPrimaryButtonClasses } from '@/lib/account-action-styles';
import { useSeoUrlContext } from '@/hooks/use-seo-url-context';
// @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
import { getOrderLineReviewKey } from '@/components/account/order-details/order-line-review-key';
import { UITarget } from '@/targets/ui-target';
import { OrderLineReviewSlot } from '@/extensions/ratings-reviews/components/order-line-review-context';
// @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS

type OrderItem = ShopperOrders.schemas['ProductItem'];

export type ProductDataById = Record<string, ShopperProducts.schemas['Product'] | undefined>;

export type OrderItemsListProps = {
    items: OrderItem[];
    productsById: ProductDataById;
    /** Parent order number; used in fallback line keys when SCAPI omits `itemId` on a line. */
    orderNo?: string;
    /** Persisted order currency; browsing currency can change after placement. */
    orderCurrency?: string;
    /** When set with `onOrderLineReviewSubmitted`, shows Rate & review per shippable line with product data. */
    submittedReviewLineKeys?: ReadonlySet<string>;
    onOrderLineReviewSubmitted?: (lineKey: string) => void;
    /** Render slot for per-line trailing actions. When provided, replaces the default "Buy Again" link. */
    lineActions?: (item: OrderItem, productData: ShopperProducts.schemas['Product'] | undefined) => ReactNode;
};

/**
 * Renders a list of order line items with image, name, variant, quantity, price, and Buy Again link.
 * Matches PWA-Kit order details line-item pattern (product row with image, details, price, reorder).
 */
export function OrderItemsList({
    items,
    productsById,
    // @sfdc-extension-line SFDC_EXT_RATINGS_REVIEWS
    orderNo,
    orderCurrency,
    // @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
    submittedReviewLineKeys,
    onOrderLineReviewSubmitted,
    // @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS
    lineActions,
}: OrderItemsListProps): ReactElement {
    const { t } = useTranslation('account');
    const { t: tProduct } = useTranslation('product');
    const { currency: siteCurrency } = useSite();
    const currency = orderCurrency ?? siteCurrency;
    const seoUrlContext = useSeoUrlContext();
    // @sfdc-extension-line SFDC_EXT_RATINGS_REVIEWS
    const showLineReviews = submittedReviewLineKeys != null && onOrderLineReviewSubmitted != null;

    if (items.length === 0) {
        return (
            <Typography variant="p" className="text-muted-foreground">
                {t('orders.emptyItemsFallback')}
            </Typography>
        );
    }

    return (
        <ul className="space-y-4">
            {items.map((item, index) => {
                const productData = item.productId ? productsById[item.productId] : undefined;
                const productKey = item.itemId ? `${item.itemId}-${index}` : `${item.productId ?? 'item'}-${index}`;
                const productName = item.productName;
                // @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
                const lineReviewKey = getOrderLineReviewKey(orderNo, item, index);
                const reviewSubmitted = submittedReviewLineKeys?.has(lineReviewKey) ?? false;
                // @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS
                const enrichedItem: EnrichedProductItem = { ...productData, ...item } as EnrichedProductItem;
                const productImage = <ProductItemVariantImage productItem={enrichedItem} className="h-24 w-24" />;
                return (
                    <li key={productKey} data-testid="order-item">
                        <div className="flex flex-col gap-4 rounded-ui border border-muted-foreground/20 bg-card p-4 transition-colors hover:bg-muted/50 sm:flex-row sm:items-center">
                            {item.productId ? (
                                <Link
                                    to={createProductUrl({ productId: item.productId }, seoUrlContext)}
                                    className="flex-shrink-0 block"
                                    aria-label={
                                        productName
                                            ? tProduct('viewProductAriaLabel', { productName })
                                            : t('orders.productImageLinkFallback')
                                    }>
                                    {productImage}
                                </Link>
                            ) : (
                                <div className="flex-shrink-0">{productImage}</div>
                            )}
                            <div className="min-w-0 flex-1 space-y-1">
                                <ProductItemVariantName productItem={enrichedItem} headingLevel="h4" />
                                <ProductItemVariantAttributes productItem={enrichedItem} />
                                <OrderOptions item={item} />
                                <p className="text-xs text-muted-foreground">
                                    {t('orders.quantityLabel', { count: item.quantity ?? 1 })}
                                </p>
                                {/* @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS */}
                                {showLineReviews && productData ? (
                                    <div className="pt-1">
                                        <OrderLineReviewSlot
                                            product={productData}
                                            lineKey={lineReviewKey}
                                            reviewSubmitted={reviewSubmitted}
                                            onLineReviewSubmitted={onOrderLineReviewSubmitted}>
                                            <UITarget targetId="sfcc.account.orderDetail.lineReview" />
                                        </OrderLineReviewSlot>
                                    </div>
                                ) : null}
                                {/* @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS */}
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1 sm:self-start">
                                {currency ? (
                                    <ProductPrice
                                        product={item}
                                        currency={currency}
                                        quantity={item.quantity ?? 1}
                                        labelForA11y={productName}
                                    />
                                ) : null}
                                {lineActions
                                    ? lineActions(item, productData)
                                    : item.productId && (
                                          <Button
                                              asChild
                                              variant="default"
                                              size="sm"
                                              className={`${accountPrimaryButtonClasses} text-xs`}>
                                              <Link to={createProductUrl({ productId: item.productId }, seoUrlContext)}>
                                                  {t('orders.buyAgain')}
                                              </Link>
                                          </Button>
                                      )}
                            </div>
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}

export default OrderItemsList;
