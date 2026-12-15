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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { useTranslation } from 'react-i18next';
import type { StoreCartAssessment } from '@/lib/cart/store-cart/assessment';
import { Button } from '@/components/ui/button';
import type { ReactNode } from 'react';

export type StoreCartReviewProps = {
    storeName: string;
    /** Lines already presented by the merchant shortage group. */
    coveredItemIds?: ReadonlySet<string | undefined>;
    assessment?: StoreCartAssessment;
    loading?: boolean;
    error?: 'unverified' | 'stale';
    mutationPending?: boolean;
    onRetry: () => void;
    onKeep?: (itemId: string) => void;
    /** Shared cart picker, when the host supplies native cart/product data. */
    renderSubstitutionTrigger?: (itemId: string) => ReactNode;
    lineActions?: Record<string, { remove: boolean; changeQuantity: boolean; keep?: boolean }>;
    onRemove?: (itemId: string) => void;
    onChangeQuantity?: (itemId: string) => void;
};

/** Merchant cart review. Mount with the shared server checkout guard; this view grants no authorization.
 * Closing/leaving it never changes the active store. The parent owns mutations and verified publication.
 */
export default function StoreCartReview({
    storeName,
    coveredItemIds,
    assessment,
    loading,
    error,
    mutationPending,
    onRetry,
    onKeep,
    renderSubstitutionTrigger,
    onRemove,
    lineActions,
    onChangeQuantity,
}: StoreCartReviewProps) {
    const { t, i18n } = useTranslation('extStoreLocator');
    const number = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
    if (loading) return <p role="status">{t('storeLocator.cartReview.loading', { store: storeName })}</p>;
    if (error || !assessment || assessment.status === 'unverified')
        return (
            <section aria-label={t('storeLocator.cartReview.title', { store: storeName })}>
                <p role="alert">
                    {t(error === 'stale' ? 'storeLocator.cartReview.stale' : 'storeLocator.cartReview.unverified')}
                </p>
                <Button onClick={onRetry}>{t('storeLocator.cartReview.retry')}</Button>
            </section>
        );
    const unresolved = assessment.lines.filter(
        (line) => line.status !== 'available' && !coveredItemIds?.has(line.itemId)
    );
    if (!assessment.inventoryReady && !unresolved.length && coveredItemIds?.size) return null;
    if (assessment.inventoryReady)
        return <p role="status">{t('storeLocator.cartReview.ready', { store: storeName })}</p>;
    return (
        <section
            aria-label={t('storeLocator.cartReview.title', { store: storeName })}
            aria-busy={!!mutationPending}
            className="space-y-4">
            <h2 className="text-lg font-semibold">{t('storeLocator.cartReview.title', { store: storeName })}</h2>
            <p role="alert">{t('storeLocator.cartReview.attention', { count: unresolved.length, store: storeName })}</p>
            <p className="text-sm text-muted-foreground">{t('storeLocator.cartReview.provisional')}</p>
            <ul className="space-y-6">
                {unresolved.map((line) => {
                    const actions = lineActions?.[line.itemId];
                    const isBundle = !!line.components?.length;
                    const canRemove = !!onRemove && (!lineActions || !!actions?.remove);
                    const canChangeQuantity = !!onChangeQuantity && (!lineActions || !!actions?.changeQuantity);
                    return (
                        <li key={line.itemId} className="space-y-2 border-b pb-4">
                            <h3 className="font-medium">{line.name}</h3>
                            <p>{t('storeLocator.cartReview.quantity', { quantity: number(line.quantity) })}</p>
                            {line.options.length > 0 && (
                                <p>
                                    {t('storeLocator.cartReview.options', {
                                        options: line.options
                                            .map((option) => `${option.optionId}: ${option.value}`)
                                            .join(', '),
                                    })}
                                </p>
                            )}
                            <p>
                                {isBundle
                                    ? t('storeLocator.cartReview.bundleAttention', { store: storeName })
                                    : line.status === 'unavailable'
                                      ? t('storeLocator.cartReview.unavailable', { store: storeName })
                                      : line.status === 'insufficient-quantity'
                                        ? t('storeLocator.cartReview.insufficient', {
                                              available: number(line.availableQuantity ?? 0),
                                              requested: number(line.skuQuantity),
                                          })
                                        : t('storeLocator.cartReview.needsUpdate', { store: storeName })}
                            </p>
                            {isBundle && <p className="text-sm">{t('storeLocator.cartReview.bundleRetained')}</p>}
                            <div className="flex flex-wrap gap-2">
                                {!isBundle &&
                                    line.status !== 'needs-inventory-update' &&
                                    renderSubstitutionTrigger?.(line.itemId)}
                                {!isBundle && line.status === 'needs-inventory-update' && actions?.keep !== false && (
                                    <Button
                                        disabled={mutationPending}
                                        onClick={onKeep ? () => onKeep(line.itemId) : onRetry}>
                                        {t(
                                            onKeep
                                                ? 'storeLocator.cartReview.keepItem'
                                                : 'storeLocator.cartReview.retry'
                                        )}
                                    </Button>
                                )}
                                {!isBundle && line.status === 'insufficient-quantity' && (
                                    <Button
                                        variant="secondary"
                                        disabled={mutationPending || !canChangeQuantity}
                                        onClick={() => onChangeQuantity?.(line.itemId)}
                                        aria-label={t('storeLocator.cartReview.changeFor', { name: line.name })}>
                                        {t('storeLocator.cartReview.change')}
                                    </Button>
                                )}
                                <Button
                                    variant="secondary"
                                    disabled={mutationPending || !canRemove}
                                    onClick={() => onRemove?.(line.itemId)}
                                    aria-label={t('storeLocator.cartReview.removeFor', { name: line.name })}>
                                    {t('storeLocator.cartReview.remove')}
                                </Button>
                            </div>
                            {lineActions &&
                                (!canRemove || (line.status === 'insufficient-quantity' && !canChangeQuantity)) && (
                                    <p role="note">{t('storeLocator.cartReview.actionsUnavailable')}</p>
                                )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
