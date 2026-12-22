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
import { useEffect, useState } from 'react';
import { Clock, Store, Truck } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A booking projected by the fulfillment owner, not a client-created reservation. */
export interface CartBookedSlot {
    /** Present for a held slot; confirmed checkout display data does not retain an appointment ID. */
    id?: string;
    mode: 'delivery' | 'pickup';
    startTime: string;
    endTime: string;
    /** The booking owner's optional zone; its existing display default is UTC. */
    timeZone?: string;
    holdExpiresAt?: string;
}

export interface SlotCardLabels {
    delivery: string;
    pickup: string;
    change: string;
    rebook: string;
    expired: string;
    held: (minutes: number, seconds: number) => string;
}

export interface SlotCardProps {
    slot?: CartBookedSlot | null;
    locale: string;
    labels: SlotCardLabels;
    onOpenContext: () => void;
    className?: string;
    presentation?: 'standard' | 'compact';
}

function formatSlot(slot: CartBookedSlot | null | undefined, locale: string) {
    if (!slot || slot.id === '') return undefined;
    const timeZone = slot.timeZone ?? 'UTC';
    const start = new Date(slot.startTime);
    const end = new Date(slot.endTime);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return undefined;
    try {
        const day = new Intl.DateTimeFormat(locale, {
            timeZone,
            weekday: 'long',
            day: 'numeric',
            month: 'long',
        });
        const shortDay = new Intl.DateTimeFormat(locale, {
            timeZone,
            weekday: 'short',
            day: 'numeric',
            month: 'short',
        });
        const time = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' });
        return { date: day.format(start), shortDate: shortDay.format(start), window: time.formatRange(start, end) };
    } catch {
        // Never display a booking in a guessed timezone when its projection is invalid.
        return undefined;
    }
}

/** Booked fulfillment context; the owner supplies its real store/slot dialog opener. */
export default function SlotCard({
    slot,
    locale,
    labels,
    onOpenContext,
    className,
    presentation = 'standard',
}: SlotCardProps) {
    const compact = presentation === 'compact';
    const formatted = formatSlot(slot, locale);
    const hasValidSlot = Boolean(formatted);
    const rawExpiry = slot?.holdExpiresAt ? Date.parse(slot.holdExpiresAt) : NaN;
    const expiry = Number.isFinite(rawExpiry) ? rawExpiry : undefined;
    // Leave clock-derived content out of both SSR and the first client render.
    const [now, setNow] = useState<number>();
    useEffect(() => {
        if (expiry === undefined || !hasValidSlot) {
            setNow(undefined);
            return;
        }
        const current = Date.now();
        setNow(current);
        if (current >= expiry) return;
        const timer = window.setInterval(() => {
            const updated = Date.now();
            setNow(updated);
            if (updated >= expiry) window.clearInterval(timer);
        }, 1000);
        return () => window.clearInterval(timer);
    }, [expiry, hasValidSlot]);

    if (!slot || !formatted || typeof onOpenContext !== 'function') return null;
    const remaining =
        expiry !== undefined && now !== undefined ? Math.max(0, Math.ceil((expiry - now) / 1000)) : undefined;
    const expired = remaining === 0;
    const ModeIcon = compact ? Clock : slot.mode === 'pickup' ? Store : Truck;
    return (
        <div className={className}>
            <button
                type="button"
                data-slot="cart-slot-card"
                data-state={expired ? 'expired' : 'booked'}
                aria-haspopup="dialog"
                aria-label={`${slot.mode === 'pickup' ? labels.pickup : labels.delivery}, ${formatted.date} ${formatted.window}. ${expired ? labels.rebook : labels.change}`}
                onClick={onOpenContext}
                className={cn(
                    compact
                        ? 'flex w-full items-center gap-3 rounded-ui bg-muted p-4 text-left [--ui-radius:1rem] hover:bg-muted-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:bg-background md:hover:bg-background'
                        : 'flex w-full items-center gap-3 rounded-ui border border-border bg-muted p-4 text-left hover:bg-muted-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    !compact && expired && 'border-destructive text-destructive'
                )}>
                <ModeIcon
                    className={cn('size-6 shrink-0', compact && (expired ? 'text-destructive' : 'text-tertiary'))}
                    aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                    {compact ? (
                        <span className="block text-base font-extrabold text-foreground">
                            {`${slot.mode === 'pickup' ? labels.pickup : labels.delivery}: ${formatted.shortDate}, ${formatted.window}`}
                        </span>
                    ) : (
                        <>
                            <span className="block font-semibold">
                                {slot.mode === 'pickup' ? labels.pickup : labels.delivery}
                            </span>
                            <span className="block">{formatted.date}</span>
                            <span className="block text-sm">{formatted.window}</span>
                        </>
                    )}
                    {remaining !== undefined && (
                        <span
                            className={cn(
                                compact ? 'block text-sm' : 'mt-1 flex items-center gap-1 text-sm',
                                compact && (expired ? 'font-bold text-destructive' : 'text-muted-foreground')
                            )}>
                            {!compact && <Clock className="size-4 shrink-0" aria-hidden="true" />}
                            {expired ? labels.expired : labels.held(Math.floor(remaining / 60), remaining % 60)}
                        </span>
                    )}
                </span>
                <span
                    className={
                        compact
                            ? 'shrink-0 rounded-ui bg-background px-3.5 py-2 text-sm font-bold text-foreground [--ui-radius:var(--control-radius)]'
                            : 'shrink-0 text-sm font-semibold'
                    }>
                    {expired ? labels.rebook : labels.change}
                </span>
            </button>
            <span role="status" className="sr-only">
                {expired ? labels.expired : ''}
            </span>
        </div>
    );
}
