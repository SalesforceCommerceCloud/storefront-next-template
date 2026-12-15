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
import { lazy, Suspense, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import { DynamicImage } from '@/components/dynamic-image';
import CartQuantityPicker from '@/components/cart/cart-quantity-picker';
import type { CartSubstitutionButtonProps } from '@/lib/cart/substitutes';

const CartSubstitutionButton = lazy(() => import('@/components/cart/cart-substitution-button'));
type Line = CartSubstitutionButtonProps['product'];
/** Real shortage rows retain native amounts and existing Remove confirmation controls. */
export default function UnavailableGroup({
    basket,
    products,
    unavailableIds,
    renderRemove,
}: {
    basket: CartSubstitutionButtonProps['basket'];
    products: Line[];
    unavailableIds: ReadonlySet<string | undefined>;
    renderRemove: (product: Line) => ReactNode;
}) {
    const { t } = useTranslation('cart');
    const titleId = useId();
    // Only shortage launchers subscribe to cart/fetcher changes. Retain those launchers through
    // their native response, but do not mount a swap controller for every healthy basket line.
    const activated = useRef({ basketId: basket.basketId, itemIds: new Set<string | undefined>() });
    const currentIds = new Set(products.map((product) => product.itemId));
    activated.current = {
        basketId: basket.basketId,
        itemIds: new Set(
            [
                ...(activated.current.basketId === basket.basketId ? activated.current.itemIds : []),
                ...unavailableIds,
            ].filter((itemId) => currentIds.has(itemId))
        ),
    };
    const rows = products.filter((product) => activated.current.itemIds.has(product.itemId));
    const count = products.filter((product) => unavailableIds.has(product.itemId)).length;
    if (activated.current.itemIds.size === 0) return null;
    return (
        <section
            hidden={count === 0}
            aria-labelledby={titleId}
            data-slot="cart-unavailable-group"
            className="mb-6 rounded-ui border border-warning-border bg-warning-bg px-4">
            <div className="flex items-start gap-3 border-b border-warning-border py-4">
                <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
                <div>
                    <h2 id={titleId} className="text-lg font-extrabold tracking-tight">
                        {t('substitutes.unavailableTitle', { count })}
                    </h2>
                    <p className="mt-1 text-sm">{t('substitutes.unavailableDescription')}</p>
                </div>
            </div>
            <ul className="divide-y divide-warning-border">
                {rows.map((product) => {
                    const native = basket.productItems?.find((line) => line.itemId === product.itemId);
                    const isBundle = !!native?.bundledProductItems?.length;
                    const isBonus = !!native?.bonusProductLineItem;
                    const name = product.productName || product.name || product.productId;
                    const image =
                        product.imageGroups?.find((group) => group.viewType === 'small')?.images?.[0]?.link ??
                        product.imageGroups?.[0]?.images?.[0]?.link;
                    return (
                        <li
                            key={product.itemId}
                            hidden={!unavailableIds.has(product.itemId)}
                            className="flex items-start gap-3 py-4">
                            {unavailableIds.has(product.itemId) && (
                                <span className="grid size-16 shrink-0 place-items-center rounded-xl bg-muted">
                                    {image && (
                                        <DynamicImage
                                            src={image}
                                            alt=""
                                            widths={[64, 128]}
                                            imageProps={{ className: 'size-14 object-contain mix-blend-multiply' }}
                                        />
                                    )}
                                </span>
                            )}
                            <div className="min-w-0 flex-1">
                                {unavailableIds.has(product.itemId) && (
                                    <>
                                        <h3 className="font-bold leading-snug">{name}</h3>
                                        <p className="mt-1 flex items-start gap-1 text-sm font-semibold text-warning">
                                            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                                            {t('substitutes.insufficientStock')}
                                        </p>
                                        {isBonus && (
                                            <p className="mt-1 text-sm">
                                                {t(
                                                    native?.bonusDiscountLineItemId
                                                        ? 'substitutes.bonusChoiceRetained'
                                                        : 'substitutes.bonusAutoRetained'
                                                )}
                                            </p>
                                        )}
                                        {isBundle ? (
                                            <p className="mt-1 text-sm">{t('substitutes.bundleRetained')}</p>
                                        ) : null}
                                        <p className="text-sm text-muted-foreground">
                                            {t('substitutes.requestedQuantity', { quantity: product.quantity })}
                                        </p>
                                    </>
                                )}
                                <div className="mt-2 flex flex-wrap items-center gap-3">
                                    {!isBundle && !isBonus && (
                                        <>
                                            <Suspense fallback={null}>
                                                <CartSubstitutionButton basket={basket} product={product} />
                                            </Suspense>
                                            {unavailableIds.has(product.itemId) && product.itemId && (
                                                <CartQuantityPicker
                                                    itemId={product.itemId}
                                                    product={product}
                                                    value={String(product.quantity)}
                                                    max={product.quantity}
                                                />
                                            )}
                                        </>
                                    )}
                                    {unavailableIds.has(product.itemId) &&
                                        (!isBonus || native?.bonusDiscountLineItemId) &&
                                        renderRemove(product)}
                                </div>
                            </div>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
