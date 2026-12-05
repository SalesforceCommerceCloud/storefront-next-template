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
import type { Meta, StoryObj } from '@storybook/react-vite';
import { action } from 'storybook/actions';
import SchedulerDateSlotPicker, { type SchedulerSlot } from '../SchedulerDateSlotPicker';

// Generate a slot time string for a date at a given hour offset from midnight UTC
function slotAt(isoDate: string, startHour: number, endHour: number): SchedulerSlot {
    return {
        id: `${isoDate}T${String(startHour).padStart(2, '0')}:00:00Z`,
        startTime: `${isoDate}T${String(startHour).padStart(2, '0')}:00:00.000Z`,
        endTime: `${isoDate}T${String(endHour).padStart(2, '0')}:00:00.000Z`,
        priceSuffix: startHour < 12 ? 'Free' : '$9.99',
    };
}

// Use a fixed near-future date so stories render deterministically
const TODAY = new Date();
TODAY.setDate(TODAY.getDate() + 1);
const TOMORROW = TODAY.toISOString().slice(0, 10);
const DAY_AFTER = new Date(TODAY);
DAY_AFTER.setDate(DAY_AFTER.getDate() + 1);
const DAY_AFTER_ISO = DAY_AFTER.toISOString().slice(0, 10);

const MOCK_SLOTS: SchedulerSlot[] = [
    slotAt(TOMORROW, 9, 11),
    slotAt(TOMORROW, 13, 15),
    slotAt(TOMORROW, 17, 19),
    slotAt(DAY_AFTER_ISO, 10, 12),
    slotAt(DAY_AFTER_ISO, 14, 16),
];

const meta: Meta<typeof SchedulerDateSlotPicker> = {
    title: 'Checkout/Scheduler/Date Slot Picker',
    component: SchedulerDateSlotPicker,
    tags: ['autodocs'],
    parameters: {
        layout: 'padded',
        docs: {
            description: {
                component:
                    'Calendar + time-window picker used in delivery slot and boutique appointment booking flows. Pure display component: no route context required.',
            },
        },
    },
    args: {
        slots: MOCK_SLOTS,
        onConfirm: action('onConfirm'),
        timesLabel: 'Available windows',
        pickDateLabel: 'Select a date to see available windows.',
        noSlotsLabel: 'No windows available for this date.',
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithPreselectedSlot: Story = {
    args: {
        selectedSlot: MOCK_SLOTS[0],
        selectedDate: TOMORROW,
    },
};

export const WithBookingError: Story = {
    args: {
        bookingError: 'This slot is no longer available. Please choose another time.',
    },
};

export const Confirming: Story = {
    args: {
        isConfirming: true,
        selectedSlot: MOCK_SLOTS[1],
        selectedDate: TOMORROW,
    },
};
