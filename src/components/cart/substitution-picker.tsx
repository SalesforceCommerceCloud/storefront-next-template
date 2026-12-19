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
import { useTranslation } from 'react-i18next';
import { useCartFulfillmentTranslation } from '@/lib/cart/use-cart-fulfillment-translation';
import { Button } from '@/components/ui/button';
import CartSwapProgress from '@/components/cart/cart-swap-progress';
import { DynamicImage } from '@/components/dynamic-image';
import type {
    CartSubstitutionButtonProps,
    CartSubstituteResponse,
    CartSubstituteChoices,
} from '@/lib/cart/substitutes';

/** Lazy discovery UI. The persistent launcher owns the explicit replacement submission. */
export default function SubstitutionPicker({
    basket,
    product,
    onClose,
    onApply,
    response,
    loading,
    onRetry,
    applying = false,
    failed = false,
}: CartSubstitutionButtonProps & {
    onClose: () => void;
    response?: CartSubstituteResponse;
    loading: boolean;
    onRetry: () => void;
    onApply?: (choices: CartSubstituteChoices, productId: string) => void;
    applying?: boolean;
    failed?: boolean;
}) {
    const { t, i18n } = useTranslation('cart');
    const tCart = useCartFulfillmentTranslation();
    const choices = response?.success ? response.choices : undefined;
    const matches =
        choices &&
        choices.basketId === basket.basketId &&
        choices.basketLastModified === basket.lastModified &&
        choices.itemId === product.itemId &&
        choices.productId === product.productId &&
        choices.quantity === product.quantity &&
        choices.currency === basket.currency;
    const disabled = applying || failed;
    const status = loading
        ? t('substitutes.loading')
        : matches && choices.products.length === 0
          ? t('substitutes.empty')
          : '';
    return (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 sm:px-6">
            <CartSwapProgress active={applying} announce />
            <p
                role="status"
                aria-live="polite"
                aria-atomic="true"
                aria-label={t('substitutes.choices')}
                className={status ? undefined : 'sr-only'}>
                {status}
            </p>
            {!loading &&
                (!matches ? (
                    <div>
                        <p role="alert">{t('substitutes.error')}</p>
                        <Button onClick={onRetry}>{t('substitutes.retry')}</Button>
                    </div>
                ) : (
                    <>
                        {choices.products.length > 0 && (
                            <ul
                                aria-label={t('substitutes.choices')}
                                aria-busy={applying || undefined}
                                className="divide-y divide-border">
                                {choices.products.map((candidate) => (
                                    <li
                                        key={candidate.productId}
                                        className="flex items-center gap-3 py-4 sm:gap-4 sm:py-5">
                                        <span className="grid size-16 shrink-0 place-items-center rounded-xl bg-muted sm:size-20">
                                            {candidate.image && (
                                                <DynamicImage
                                                    src={candidate.image}
                                                    alt=""
                                                    widths={[64, 128]}
                                                    imageProps={{
                                                        className:
                                                            'size-14 object-contain mix-blend-multiply sm:size-16',
                                                    }}
                                                />
                                            )}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <p className="font-bold leading-snug sm:text-lg">{candidate.name}</p>
                                            <p className="text-sm text-muted-foreground">
                                                {t('substitutes.sameCategory')}
                                            </p>
                                            <p className="mt-1 text-lg font-extrabold sm:text-xl">
                                                {new Intl.NumberFormat(i18n.language, {
                                                    style: 'currency',
                                                    currency: choices.currency,
                                                }).format(candidate.unitPrice)}
                                            </p>
                                        </div>
                                        <Button
                                            className="shrink-0 px-4 aria-disabled:opacity-50"
                                            disabled={!onApply}
                                            aria-disabled={disabled || undefined}
                                            aria-label={t('substitutes.swapFor', { name: candidate.name })}
                                            onClick={() => {
                                                if (!disabled) onApply?.(choices, candidate.productId);
                                            }}>
                                            {t('substitutes.swap')}
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                ))}
            <p className="mt-3 text-sm text-muted-foreground">{tCart('substitutes.priceNote')}</p>
            <p role="note" className="mt-4 text-sm text-muted-foreground">
                {tCart('substitutes.swapNote')}
            </p>
            {failed && (
                <div className="mt-3">
                    <p role="alert">{tCart('substitutes.applyError')}</p>
                    <Button variant="secondary" onClick={onRetry}>
                        {t('substitutes.retry')}
                    </Button>
                </div>
            )}
            <Button variant="secondary" className="mt-4" disabled={applying} onClick={onClose}>
                {t('substitutes.close')}
            </Button>
        </div>
    );
}
