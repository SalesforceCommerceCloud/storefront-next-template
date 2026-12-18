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
import { Check } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { cn } from '@/lib/utils';

export interface DeliveryProgressLabels {
    remaining: (amount: string) => string;
    threshold: (amount: string) => string;
    success: string;
    progress: string;
}

export interface DeliveryProgressProps {
    /** Native qualifying merchandise amount in the promotion currency. */
    amount?: number;
    /** Threshold supplied by the native approaching promotion. */
    threshold?: number;
    currency: string;
    locale: string;
    labels: DeliveryProgressLabels;
    className?: string;
    /** The caller has verified an applied free-shipping adjustment. */
    applied?: boolean;
    presentation?: 'standard' | 'compact';
}

/** Display native promotion progress or a verified applied state. */
export default function DeliveryProgress({
    amount,
    threshold,
    currency,
    locale,
    labels,
    className,
    applied = false,
    presentation = 'standard',
}: DeliveryProgressProps) {
    const compact = presentation === 'compact';
    if (applied) {
        return (
            <div
                data-slot="cart-delivery-progress"
                data-state="success"
                className={cn(compact ? 'flex flex-col gap-1.5' : 'space-y-2', className)}>
                <span
                    className={cn(
                        'inline-flex items-center gap-1 text-sm',
                        compact ? 'font-extrabold text-tertiary' : 'font-semibold'
                    )}
                    role="status">
                    <Check className="size-4 shrink-0" aria-hidden="true" />
                    {labels.success}
                </span>
                <progress
                    value={1}
                    max={1}
                    aria-label={labels.progress}
                    aria-valuetext={labels.success}
                    className={
                        compact
                            ? 'h-1.5 w-full overflow-hidden rounded-ui bg-muted [--ui-radius:9999px] [&::-moz-progress-bar]:bg-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-ui [&::-webkit-progress-value]:bg-foreground'
                            : 'h-2 w-full overflow-hidden rounded-ui bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary'
                    }
                />
            </div>
        );
    }
    if (
        typeof threshold !== 'number' ||
        !Number.isFinite(threshold) ||
        threshold < 0 ||
        typeof amount !== 'number' ||
        !Number.isFinite(amount) ||
        amount < 0 ||
        !/^[A-Z]{3}$/.test(currency)
    )
        return null;
    const success = amount >= threshold;
    const percentage = threshold === 0 ? 100 : Math.min(100, (amount / threshold) * 100);
    let remainingAmount: string | undefined;
    let formattedThreshold: string;
    try {
        remainingAmount = success ? undefined : formatCurrency(threshold - amount, locale, currency);
        formattedThreshold = formatCurrency(threshold, locale, currency);
    } catch (error) {
        // An invalid Intl locale cannot display trustworthy money; omit the optional progress indicator.
        // Other errors, including errors in supplied labels, must remain visible to error handling.
        if (!(error instanceof RangeError)) throw error;
        return null;
    }
    const sentence = remainingAmount === undefined ? labels.success : labels.remaining(remainingAmount);
    const thresholdLabel = labels.threshold(formattedThreshold);
    return (
        <div
            data-slot="cart-delivery-progress"
            data-state={success ? 'success' : 'remaining'}
            className={cn(compact ? 'flex flex-col gap-1.5' : 'space-y-2', className)}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
                <span
                    className={cn('inline-flex items-center gap-1', compact ? 'font-extrabold' : 'font-semibold')}
                    role="status">
                    {success && <Check className="size-4 shrink-0" aria-hidden="true" />}
                    {sentence}
                </span>
                <span className="text-muted-foreground">{thresholdLabel}</span>
            </div>
            <progress
                value={percentage}
                max={100}
                aria-label={labels.progress}
                aria-valuetext={sentence}
                className={
                    compact
                        ? 'h-1.5 w-full overflow-hidden rounded-ui bg-muted [--ui-radius:9999px] [&::-moz-progress-bar]:bg-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-ui [&::-webkit-progress-value]:bg-foreground'
                        : 'h-2 w-full overflow-hidden rounded-ui bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary'
                }
            />
        </div>
    );
}
