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
import { lazy, Suspense } from 'react';
import { useConfig } from '@salesforce/storefront-next-runtime/config';
import { useSite } from '@salesforce/storefront-next-runtime/site-context';
import { useCartFulfillmentTranslation } from '@/lib/cart/use-cart-fulfillment-translation';
import { Clock } from 'lucide-react';
import type { ShopperBasketsV2 } from '@/scapi';
import type { CartBookedSlot } from '@/components/cart/slot-card';
import { cn } from '@/lib/utils';
import { getShippingOffer } from '@/lib/cart/shipping-offer';

const SlotCard = lazy(() => import('@/components/cart/slot-card'));
const DeliveryProgress = lazy(() => import('@/components/cart/delivery-progress'));

/** Supplied by the booking owner when a slot editor is available. Booked data requires store verification. */
export interface CartFulfillmentContext {
    bookedSlot?: CartBookedSlot;
    preferredMode?: 'delivery' | 'pickup';
    openContext: () => void;
    needsRebooking?: boolean;
    /** A request cookie provides layout data only until the selected store is verified. */
    verifying?: boolean;
}

export default function CartFulfillmentSummary({
    basket,
    hasDeliveryItems,
    fulfillmentContext,
    className,
    presentation = 'standard',
    section = 'all',
}: {
    basket: ShopperBasketsV2.schemas['Basket'];
    hasDeliveryItems: boolean;
    fulfillmentContext?: CartFulfillmentContext;
    className?: string;
    presentation?: 'standard' | 'compact';
    section?: 'all' | 'slot' | 'progress';
}) {
    const compact = presentation === 'compact';
    const config = useConfig();
    const { locale } = useSite();
    const t = useCartFulfillmentTranslation();
    const offer = config.features.deliveryProgress?.enabled && hasDeliveryItems ? getShippingOffer(basket) : undefined;
    const trustedContext = typeof fulfillmentContext?.openContext === 'function' ? fulfillmentContext : undefined;
    const showSlot = section !== 'progress';
    const showProgress = section !== 'slot';
    if ((!showSlot || !trustedContext || (!trustedContext.bookedSlot && !compact)) && (!showProgress || !offer))
        return null;
    return (
        <div
            className={cn(section === 'all' ? 'mb-4 space-y-4' : undefined, className)}
            data-slot="cart-fulfillment-summary">
            {showSlot && compact && trustedContext && !trustedContext.bookedSlot && !trustedContext.verifying && (
                <div className={compact && section === 'all' ? 'md:rounded-ui md:bg-muted md:p-5' : undefined}>
                    <button
                        type="button"
                        data-slot="cart-slot-card"
                        data-state="unbooked"
                        aria-haspopup="dialog"
                        onClick={trustedContext.openContext}
                        className={cn(
                            'flex w-full items-center gap-3 rounded-ui bg-muted p-4 text-left hover:bg-muted-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            compact && '[--ui-radius:1rem] md:bg-background md:hover:bg-background',
                            !compact && 'border border-border'
                        )}>
                        <Clock className="size-6 shrink-0 text-tertiary" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                            <span
                                className={cn(
                                    'block text-base text-foreground',
                                    compact ? 'font-extrabold' : 'font-semibold'
                                )}>
                                {t(
                                    trustedContext.preferredMode === 'delivery'
                                        ? 'fulfillment.chooseDelivery'
                                        : trustedContext.preferredMode === 'pickup'
                                          ? 'fulfillment.choosePickup'
                                          : 'fulfillment.chooseSlot'
                                )}
                            </span>
                            <span className="block text-sm text-muted-foreground">
                                {t(
                                    trustedContext.preferredMode === 'delivery'
                                        ? 'fulfillment.chooseDeliveryHint'
                                        : trustedContext.preferredMode === 'pickup'
                                          ? 'fulfillment.choosePickupHint'
                                          : 'fulfillment.chooseSlotHint'
                                )}
                            </span>
                        </span>
                        <span
                            className={
                                compact
                                    ? 'shrink-0 rounded-ui bg-background px-3.5 py-2 text-sm font-bold text-foreground [--ui-radius:var(--control-radius)]'
                                    : 'shrink-0 text-sm font-semibold'
                            }>
                            {t('fulfillment.choose')}
                        </span>
                    </button>
                </div>
            )}
            {showSlot && trustedContext?.verifying && (
                <div
                    data-slot="cart-slot-card-skeleton"
                    aria-hidden="true"
                    className="h-28 animate-pulse rounded-ui border border-border bg-muted motion-reduce:animate-none"
                />
            )}
            {showSlot && trustedContext?.needsRebooking && !trustedContext.verifying && (
                <div role="status" className="rounded-ui border border-border p-4">
                    <p>{t('fulfillment.storeChanged')}</p>
                    <button type="button" onClick={trustedContext.openContext}>
                        {t('fulfillment.rebook')}
                    </button>
                </div>
            )}
            {showSlot && trustedContext?.bookedSlot && !trustedContext.needsRebooking && !trustedContext.verifying && (
                <Suspense
                    fallback={
                        <div
                            data-slot="cart-slot-card-skeleton"
                            aria-hidden="true"
                            className="h-28 animate-pulse rounded-ui border border-border bg-muted motion-reduce:animate-none"
                        />
                    }>
                    <div className={compact && section === 'all' ? 'md:rounded-ui md:bg-muted md:p-5' : undefined}>
                        <SlotCard
                            slot={trustedContext.bookedSlot}
                            presentation={presentation}
                            onOpenContext={trustedContext.openContext}
                            locale={locale.id}
                            labels={{
                                delivery: t('fulfillment.delivery'),
                                pickup: t('fulfillment.pickup'),
                                change: t('fulfillment.change'),
                                rebook: t('fulfillment.rebook'),
                                expired: t('fulfillment.expired'),
                                held: (minutes, seconds) => {
                                    const totalMinutes = minutes + (seconds > 0 ? 1 : 0);
                                    return totalMinutes >= 60
                                        ? t('fulfillment.heldHours', {
                                              hours: Math.floor(totalMinutes / 60),
                                              minutes: totalMinutes % 60,
                                              count: totalMinutes % 60,
                                          })
                                        : t('fulfillment.heldMinutes', { minutes: totalMinutes, count: totalMinutes });
                                },
                            }}
                        />
                    </div>
                </Suspense>
            )}
            {showProgress && offer?.kind === 'applied' && (
                <Suspense
                    fallback={
                        <div
                            data-slot="cart-delivery-progress-skeleton"
                            aria-hidden="true"
                            className="h-14 animate-pulse rounded-ui bg-muted motion-reduce:animate-none"
                        />
                    }>
                    <DeliveryProgress
                        presentation={presentation}
                        applied
                        currency={basket.currency ?? ''}
                        locale={locale.id}
                        labels={{
                            remaining: (amount) =>
                                t(compact ? 'deliveryProgress.compactRemaining' : 'deliveryProgress.remaining', {
                                    amount,
                                }),
                            threshold: (amount) =>
                                t(compact ? 'deliveryProgress.compactThreshold' : 'deliveryProgress.threshold', {
                                    amount,
                                }),
                            success: t(compact ? 'deliveryProgress.compactSuccess' : 'deliveryProgress.success'),
                            progress: t('deliveryProgress.progress'),
                        }}
                    />
                </Suspense>
            )}
            {showProgress && offer?.kind === 'approaching' && (
                <Suspense
                    fallback={
                        <div
                            data-slot="cart-delivery-progress-skeleton"
                            aria-hidden="true"
                            className="h-14 animate-pulse rounded-ui bg-muted motion-reduce:animate-none"
                        />
                    }>
                    <DeliveryProgress
                        presentation={presentation}
                        amount={offer.amount}
                        threshold={offer.threshold}
                        currency={basket.currency ?? ''}
                        locale={locale.id}
                        labels={{
                            remaining: (amount) =>
                                t(compact ? 'deliveryProgress.compactRemaining' : 'deliveryProgress.remaining', {
                                    amount,
                                }),
                            threshold: (amount) =>
                                t(compact ? 'deliveryProgress.compactThreshold' : 'deliveryProgress.threshold', {
                                    amount,
                                }),
                            success: t(compact ? 'deliveryProgress.compactSuccess' : 'deliveryProgress.success'),
                            progress: t('deliveryProgress.progress'),
                        }}
                    />
                </Suspense>
            )}
        </div>
    );
}
