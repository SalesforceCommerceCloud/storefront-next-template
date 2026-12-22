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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { hydrateRoot, type Root } from 'react-dom/client';
import SlotCard, { type CartBookedSlot, type SlotCardLabels } from './slot-card';

const slot: CartBookedSlot = {
    id: 'booked-slot',
    mode: 'delivery',
    startTime: '2030-06-05T10:00:00Z',
    endTime: '2030-06-05T12:00:00Z',
    timeZone: 'UTC',
};
const labels: SlotCardLabels = {
    delivery: 'Delivery',
    pickup: 'Collection',
    change: 'Change',
    rebook: 'Rebook',
    expired: 'Your hold has expired',
    held: (minutes, seconds) => `Held for ${minutes} min ${seconds} sec`,
};
const props = { slot, labels, locale: 'en-GB', onOpenContext: vi.fn() };

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe('SlotCard', () => {
    it('shows a localized short date in compact mode while retaining the full accessible date', () => {
        render(<SlotCard {...props} presentation="compact" />);
        const button = screen.getByRole('button', { name: /Delivery.*Wednesday.*5 June.*Change/ });
        expect(button).toHaveTextContent('Wed 5 Jun');
    });

    it('is absent without a booked slot', () => {
        const { container } = render(<SlotCard {...props} slot={undefined} />);
        expect(container).toBeEmptyDOMElement();
    });

    it.each([
        { ...slot, startTime: 'not-a-date' },
        { ...slot, endTime: slot.startTime },
        { ...slot, timeZone: 'not-a-zone' },
        { ...slot, id: '' },
    ])('does not display an invalid booking in a guessed timezone', (invalid) => {
        const { container } = render(<SlotCard {...props} slot={invalid} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('shows the mode, day/date and window and opens the supplied dialog by click and keyboard', async () => {
        const user = userEvent.setup();
        render(<SlotCard {...props} />);
        const button = screen.getByRole('button', { name: /Delivery.*Wednesday.*5 June.*10:00.*12:00.*Change/ });
        expect(button).toHaveAttribute('aria-haspopup', 'dialog');
        await user.click(button);
        await user.keyboard('{Enter}');
        expect(props.onOpenContext).toHaveBeenCalledTimes(2);
        expect(screen.queryByText(/Held for/)).not.toBeInTheDocument();
    });

    it('formats collection windows in their actual timezone across daylight-saving time', () => {
        render(
            <SlotCard
                {...props}
                slot={{
                    ...slot,
                    mode: 'pickup',
                    startTime: '2026-03-29T00:30:00Z',
                    endTime: '2026-03-29T02:30:00Z',
                    timeZone: 'Europe/London',
                }}
            />
        );
        expect(screen.getByRole('button', { name: /Collection.*Sunday.*29 March.*0:30.*3:30/ })).toBeInTheDocument();
    });

    it('uses the booking owner UTC display default when no timezone was supplied', () => {
        render(<SlotCard {...props} slot={{ ...slot, timeZone: undefined }} />);
        expect(screen.getByRole('button', { name: /Wednesday.*5 June.*10:00.*12:00/ })).toBeInTheDocument();
    });

    it('preserves an initially expired hold and opens the real rebook callback', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-06-05T09:00:00Z'));
        render(<SlotCard {...props} slot={{ ...slot, holdExpiresAt: '2030-06-05T08:59:00Z' }} />);
        const button = screen.getByRole('button', { name: /Rebook/ });
        expect(button).toHaveAttribute('data-state', 'expired');
        act(() => button.click());
        expect(props.onOpenContext).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('ticks a supplied hold and changes to an expired rebook action at the boundary', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-06-05T09:00:00Z'));
        render(<SlotCard {...props} slot={{ ...slot, holdExpiresAt: '2030-06-05T09:01:01Z' }} />);
        expect(screen.getByText('Held for 1 min 1 sec')).toBeInTheDocument();
        const button = screen.getByRole('button', { name: /Change/ });
        const accessibleName = button.getAttribute('aria-label');
        await act(() => vi.advanceTimersByTime(1000));
        expect(screen.getByText('Held for 1 min 0 sec')).toBeInTheDocument();
        expect(button).toHaveAttribute('aria-label', accessibleName);
        await act(() => vi.advanceTimersByTime(60_000));
        expect(screen.getByRole('button', { name: /Rebook/ })).toHaveAttribute('data-state', 'expired');
        expect(screen.getByRole('status')).toHaveTextContent(labels.expired);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not fabricate a countdown or expiry from an invalid expiry value', () => {
        vi.useFakeTimers();
        render(<SlotCard {...props} slot={{ ...slot, holdExpiresAt: 'invalid' }} />);
        expect(screen.getByRole('button', { name: /Change/ })).toHaveAttribute('data-state', 'booked');
        expect(screen.queryByText(/Held for|expired/)).not.toBeInTheDocument();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('cleans up a live timer on unmount', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-06-05T09:00:00Z'));
        const { unmount } = render(<SlotCard {...props} slot={{ ...slot, holdExpiresAt: '2030-06-05T09:10:00Z' }} />);
        expect(vi.getTimerCount()).toBe(1);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('hydrates the same initial markup before displaying clock-derived countdown content', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-06-05T09:00:00Z'));
        const ui = <SlotCard {...props} slot={{ ...slot, holdExpiresAt: '2030-06-05T09:02:00Z' }} />;
        const html = renderToString(ui);
        expect(html).not.toContain('Held for');
        const container = document.createElement('div');
        container.innerHTML = html;
        document.body.appendChild(container);
        const onRecoverableError = vi.fn();
        let root: Root | undefined;
        try {
            await act(async () => {
                root = hydrateRoot(container, ui, { onRecoverableError });
                await Promise.resolve();
            });
            expect(onRecoverableError).not.toHaveBeenCalled();
            expect(container).toHaveTextContent('Held for 2 min 0 sec');
        } finally {
            act(() => root?.unmount());
            container.remove();
        }
    });
});
