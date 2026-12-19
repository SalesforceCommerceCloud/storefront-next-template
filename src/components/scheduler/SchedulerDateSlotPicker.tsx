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
'use client';

import { type ReactElement, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface SchedulerSlot {
    startTime: string;
    endTime: string;
    /** Optional label suffix shown after the time (e.g. price). */
    priceSuffix?: string;
    /** Opaque provider id (e.g. "startTime:endTime:workTypeId") preserved for the parent. */
    id?: string;
    /** Remaining capacity (0 = sold out). Undefined = unknown, treated as available. */
    availableCapacity?: number;
}

export interface SchedulerDateSlotPickerProps {
    slots: SchedulerSlot[];
    /** Timezone for display (e.g. 'Europe/London'). Defaults to browser timezone. */
    timezone?: string;
    selectedSlot?: SchedulerSlot | null;
    onConfirm: (slot: SchedulerSlot) => void;
    /** Error shown below the confirm button (e.g. slot taken). */
    bookingError?: string | null;
    isConfirming?: boolean;
    /** Max days shown in the calendar. Defaults to 14. */
    horizonDays?: number;
    /** Label for the available times heading. Defaults to "Available windows". */
    timesLabel?: string;
    /** Text shown when no date selected. */
    pickDateLabel?: string;
    /** Text shown when selected date has no slots. */
    noSlotsLabel?: string;
    /** Controlled selected date (ISO yyyy-mm-dd). When provided, lifts date state to the parent. */
    selectedDate?: string;
    /** Called when the user picks a date. Required when selectedDate is provided. */
    onDateSelect?: (iso: string) => void;
    /** Delivery mode — passed through from DeliverySlotSheet for vertical overlays that need it. */
    mode?: 'deliver' | 'collect';
    /** Pre-selected slot from a prior booking — forwarded to vertical overlays that pre-highlight it. */
    initialSlot?: { startTime: string; endTime: string } | null;
}

// ─── Calendar helpers (extracted from AppointmentWizard.tsx, unchanged) ───────

function isoFromParts(year: number, monthIndex: number, day: number): string {
    return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function localIsoToday(): string {
    const now = new Date();
    return isoFromParts(now.getFullYear(), now.getMonth(), now.getDate());
}

function addDaysIso(iso: string, days: number): string {
    const [year, month, day] = iso.split('-').map(Number);
    const next = new Date(year, month - 1, day + days);
    return isoFromParts(next.getFullYear(), next.getMonth(), next.getDate());
}

function slotRangeLabel(startTimeIso: string, endTimeIso: string, locale: string, timezone?: string): string {
    const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true };
    if (timezone) opts.timeZone = timezone;
    const fmt = new Intl.DateTimeFormat(locale, opts);
    return `${fmt.format(new Date(startTimeIso))} – ${fmt.format(new Date(endTimeIso))}`;
}

function slotDateKey(startTimeIso: string, timezone?: string): string {
    if (!timezone) {
        const d = new Date(startTimeIso);
        return isoFromParts(d.getFullYear(), d.getMonth(), d.getDate());
    }
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date(startTimeIso));
    const year = parts.find((p) => p.type === 'year')?.value ?? '';
    const month = parts.find((p) => p.type === 'month')?.value ?? '';
    const day = parts.find((p) => p.type === 'day')?.value ?? '';
    return `${year}-${month}-${day}`;
}

function monthKey(year: number, monthIndex: number): string {
    return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

function shiftMonth(year: number, monthIndex: number, delta: number): { year: number; month: number } {
    const next = new Date(year, monthIndex + delta, 1);
    return { year: next.getFullYear(), month: next.getMonth() };
}

function monthTitle(year: number, monthIndex: number, locale: string): string {
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(year, monthIndex, 1));
}

function weekdayLabels(locale: string, start: 0 | 1): string[] {
    const sunday = new Date(2026, 8, 6);
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });
    return Array.from({ length: 7 }, (_, index) => {
        const day = new Date(sunday);
        day.setDate(sunday.getDate() + ((start + index) % 7));
        return fmt.format(day);
    });
}

function dayAriaLabel(iso: string, locale: string): string {
    const [year, month, day] = iso.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
    }).format(new Date(year, month - 1, day));
}

function weekStartsOn(locale: string): 0 | 1 {
    return locale.toLowerCase().startsWith('en-us') ? 0 : 1;
}

// ─── MonthCalendar (identical to AppointmentWizard's) ─────────────────────────

function MonthCalendar({
    locale,
    minDate,
    selected,
    hasSlots,
    onSelect,
}: {
    locale: string;
    minDate: string;
    selected: string;
    hasSlots: (iso: string) => boolean;
    onSelect: (iso: string) => void;
}): ReactElement {
    const maxDate = addDaysIso(minDate, 60); // show 2 months ahead
    const start = weekStartsOn(locale);
    const [cursor, setCursor] = useState(() => {
        const iso = selected || minDate;
        const [year, month] = iso.split('-').map(Number);
        return { year, month: month - 1 };
    });

    useEffect(() => {
        if (!selected) return;
        const [year, month] = selected.split('-').map(Number);
        setCursor((current) =>
            current.year === year && current.month === month - 1 ? current : { year, month: month - 1 }
        );
    }, [selected]);

    const title = monthTitle(cursor.year, cursor.month, locale);
    const cursorMonth = monthKey(cursor.year, cursor.month);
    const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
    const pad = (new Date(cursor.year, cursor.month, 1).getDay() - start + 7) % 7;
    const leadingPads = Array.from({ length: pad }, (_, slot) => `${cursorMonth}-lead-${slot}`);
    const monthDays = Array.from({ length: daysInMonth }, (_, day) => isoFromParts(cursor.year, cursor.month, day + 1));
    const canPrev = cursorMonth > minDate.slice(0, 7);
    const canNext = cursorMonth < maxDate.slice(0, 7);

    return (
        <div role="group" aria-label={title} className="overflow-x-hidden">
            <div className="flex items-center justify-between gap-3">
                <p className="font-serif text-3xl">{title}</p>
                <div className="flex gap-1">
                    <button
                        type="button"
                        className="inline-flex size-10 items-center justify-center disabled:text-muted-foreground/40"
                        aria-label="Previous month"
                        disabled={!canPrev}
                        onClick={() => setCursor((current) => shiftMonth(current.year, current.month, -1))}>
                        <ChevronLeft className="size-5" aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="inline-flex size-10 items-center justify-center disabled:text-muted-foreground/40"
                        aria-label="Next month"
                        disabled={!canNext}
                        onClick={() => setCursor((current) => shiftMonth(current.year, current.month, 1))}>
                        <ChevronRight className="size-5" aria-hidden="true" />
                    </button>
                </div>
            </div>
            <div className="mt-5" role="group" aria-label={title}>
                <div className="grid grid-cols-7 border-b border-border pb-2.5 text-center text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    {weekdayLabels(locale, start).map((label) => (
                        <span key={label}>{label}</span>
                    ))}
                </div>
                <div className="mt-2 grid grid-cols-7 gap-1">
                    {leadingPads.map((padKey) => (
                        <span key={padKey} />
                    ))}
                    {monthDays.map((iso) => {
                        const available = iso >= minDate && iso <= maxDate && hasSlots(iso);
                        const isSelected = selected === iso;
                        const isToday = iso === minDate;
                        return (
                            <button
                                key={iso}
                                type="button"
                                data-date={iso}
                                disabled={!available}
                                aria-pressed={isSelected}
                                aria-label={dayAriaLabel(iso, locale)}
                                onClick={() => onSelect(iso)}
                                className={cn(
                                    'h-12 text-base tabular-nums',
                                    isSelected && 'bg-foreground text-primary-foreground',
                                    !available && 'text-muted-foreground/35',
                                    available && !isSelected && 'hover:bg-muted',
                                    isToday && !isSelected && 'underline decoration-foreground/40 underline-offset-4'
                                )}>
                                {Number(iso.slice(-2))}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

// ─── Main exported component ──────────────────────────────────────────────────

/**
 * Shared calendar + time-slot picker used by both appointment scheduling and
 * delivery slot selection. Identical look and feel to AppointmentWizard's
 * date/time step.
 */
export default function SchedulerDateSlotPicker({
    slots,
    timezone,
    selectedSlot,
    onConfirm,
    bookingError,
    isConfirming = false,
    horizonDays = 14,
    timesLabel = 'Available windows',
    pickDateLabel = 'Select a date to see available windows.',
    noSlotsLabel = 'No windows available for this date.',
    selectedDate: controlledDate,
    onDateSelect,
}: SchedulerDateSlotPickerProps): ReactElement | null {
    const { i18n } = useTranslation();
    const minDate = localIsoToday();
    const maxDate = addDaysIso(minDate, horizonDays);
    const [internalDate, setInternalDate] = useState('');

    // Use controlled date when provided, else internal state.
    const date = controlledDate ?? internalDate;
    const setDate = (iso: string) => {
        if (onDateSelect) onDateSelect(iso);
        else setInternalDate(iso);
    };

    // Build a map of dateKey → slots for that date
    const slotsByDate = new Map<string, SchedulerSlot[]>();
    for (const slot of slots) {
        const key = slotDateKey(slot.startTime, timezone);
        if (!slotsByDate.has(key)) slotsByDate.set(key, []);
        slotsByDate.get(key)?.push(slot);
    }

    // Auto-select first available date when none is selected yet.
    useEffect(() => {
        if (date || slotsByDate.size === 0) return;
        const firstDate = [...slotsByDate.keys()].sort()[0];
        if (firstDate) setDate(firstDate);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [slots.length]);

    const daySlots = (slotsByDate.get(date) ?? []).map((s) => ({
        ...s,
        label: slotRangeLabel(s.startTime, s.endTime, i18n.language, timezone),
    }));

    if (slots.length === 0) return null;

    return (
        <fieldset className="mt-4 flex min-w-0 flex-col gap-5 p-0">
            <legend className="sr-only">{timesLabel}</legend>
            <div className="grid gap-8 lg:grid-cols-[minmax(26rem,36rem)_minmax(10rem,14rem)] lg:items-start">
                <MonthCalendar
                    locale={i18n.language}
                    minDate={minDate}
                    selected={date}
                    hasSlots={(iso) => (slotsByDate.get(iso)?.length ?? 0) > 0 && iso <= maxDate}
                    onSelect={(iso) => setDate(iso)}
                />
                <div className="lg:border-l lg:border-border lg:pl-6">
                    <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
                        {timesLabel}
                    </p>
                    {!date ? (
                        <p className="mt-4 text-sm text-muted-foreground">{pickDateLabel}</p>
                    ) : daySlots.length === 0 ? (
                        <p className="mt-4 text-sm text-muted-foreground">{noSlotsLabel}</p>
                    ) : (
                        <ul className="mt-4 flex flex-col gap-2">
                            {daySlots.map((s) => {
                                const isSelected =
                                    selectedSlot?.startTime === s.startTime && selectedSlot?.endTime === s.endTime;
                                return (
                                    <li key={s.startTime}>
                                        <Button
                                            type="button"
                                            variant={isSelected ? 'default' : 'outline'}
                                            className="h-auto w-full py-3"
                                            onClick={() => onConfirm(s)}
                                            aria-pressed={isSelected}>
                                            <span className="flex w-full items-center justify-between gap-3">
                                                <span>{s.label}</span>
                                                {s.priceSuffix && (
                                                    <span className="text-sm font-normal">{s.priceSuffix}</span>
                                                )}
                                            </span>
                                        </Button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {selectedSlot && (
                        <div className="mt-4 flex flex-col gap-2">
                            {bookingError && (
                                <p className="text-sm text-destructive" role="alert">
                                    {bookingError}
                                </p>
                            )}
                        </div>
                    )}
                </div>
            </div>
            {isConfirming && (
                <p className="text-sm text-muted-foreground" aria-live="polite">
                    Confirming your delivery window…
                </p>
            )}
        </fieldset>
    );
}
