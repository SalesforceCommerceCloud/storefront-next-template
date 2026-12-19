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
/** @sfdc-extension-file SFDC_EXT_DELIVERY_SLOTS */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RouterContextProvider } from 'react-router';
import { createBffDeliverySlotProvider } from './bff-provider.server';

vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: vi.fn(() => ({
        scheduler: {
            enabled: true,
            myDomain: 'test.my.salesforce.com',
            clientId: 'test-client-id',
            apiVersion: 'v64.0',
            parentRecordId: 'test-parent',
        },
        deliverySlots: {
            enabled: true,
            provider: 'bff',
            standardWorkTypeGroupName: 'Standard Home Delivery',
            premiumWorkTypeGroupName: 'Premium Home Delivery',
            horizonDays: 14,
            holdDurationMinutes: 30,
            maxBookingsPerCustomer: 2,
        },
    })),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() })),
}));

vi.mock('@/lib/correlation', () => ({
    correlationContext: Symbol('correlation'),
}));

vi.mock('@/lib/scheduler/scheduler.server');

import {
    resolveSchedulerCoreConfig,
    getServiceTerritories,
    getDeliverySlotAvailability,
    reserveDeliverySlot,
    confirmDeliverySlot,
    cancelServiceAppointment,
    countFutureServiceAppointments,
    checkDeliverySlotCapacity,
    resolveWorkTypeGroupIdByName,
    verifyDeliverySlotOwner,
} from '@/lib/scheduler/scheduler.server';

const MOCK_CORE_CONFIG = {
    enabled: true,
    myDomain: 'test.my.salesforce.com',
    clientId: 'test-client-id',
    clientSecret: 'test-secret',
    apiVersion: 'v64.0',
    parentRecordId: 'test-parent',
    allowedHost: undefined,
};

const mockContext = {
    get: vi.fn(() => 'test-correlation-id'),
} as unknown as RouterContextProvider;

describe('createBffDeliverySlotProvider', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(resolveSchedulerCoreConfig).mockReturnValue(MOCK_CORE_CONFIG as never);
        vi.mocked(resolveWorkTypeGroupIdByName).mockResolvedValue('wt-group-std-001');
        vi.mocked(countFutureServiceAppointments).mockResolvedValue(0);
        vi.mocked(checkDeliverySlotCapacity).mockResolvedValue(true);
        // Default: previous SA is owned by the requesting shopper (allows cancel).
        vi.mocked(verifyDeliverySlotOwner).mockResolvedValue({ owned: true });
    });

    describe('getAvailability', () => {
        it('returns NOT_CONFIGURED when scheduler is not enabled', async () => {
            vi.mocked(resolveSchedulerCoreConfig).mockReturnValue(null);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.getAvailability({ territoryId: '0HhSB000004test' });
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('NOT_CONFIGURED');
        });

        it('returns NOT_COVERED when no territory and no postal code', async () => {
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.getAvailability({});
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('NOT_COVERED');
        });

        it('resolves territory from postal code when no territoryId provided', async () => {
            vi.mocked(getServiceTerritories).mockResolvedValue({
                success: true,
                territories: [{ id: '0HhSB000004resolved', name: 'Test Store', coveragePostalCodes: '10001' }],
            } as never);
            vi.mocked(getDeliverySlotAvailability).mockResolvedValue({
                success: true,
                data: { deliverySlots: [], timezone: 'America/New_York' },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.getAvailability({ postalCode: '10001', workTypeGroupId: '0VSSB000mock' });
            expect(result.success).toBe(true);
            expect(getServiceTerritories).toHaveBeenCalled();
        });

        it('returns slots with timezone when Core call succeeds', async () => {
            vi.mocked(getDeliverySlotAvailability).mockResolvedValue({
                success: true,
                data: {
                    deliverySlots: [
                        {
                            startTime: '2026-12-01T10:00:00Z',
                            endTime: '2026-12-01T13:00:00Z',
                            workTypeId: 'wt-001',
                            availableCapacity: 5,
                        },
                    ],
                    timezone: 'Europe/London',
                },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.getAvailability({
                territoryId: '0HhSB000004test',
                workTypeGroupId: 'wt-group-001',
            });
            expect(result.success).toBe(true);
            if (result.success) {
                expect(result.slots).toHaveLength(1);
                expect(result.timezone).toBe('Europe/London');
            }
        });
    });

    describe('reserveSlot', () => {
        const VALID_INPUT = {
            schedStartTime: '2026-12-01T10:00:00.000Z',
            schedEndTime: '2026-12-01T13:00:00.000Z',
            email: 'shopper@example.com',
            shopperExternalId: 'cust-abc',
            territoryId: '0HhSB000004test',
            workTypeId: 'wt-001',
        };

        it('returns NOT_CONFIGURED when scheduler is disabled', async () => {
            vi.mocked(resolveSchedulerCoreConfig).mockReturnValue(null);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.reserveSlot(VALID_INPUT);
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('NOT_CONFIGURED');
        });

        it('returns CUSTOMER_BOOKING_LIMIT_REACHED when at max bookings', async () => {
            vi.mocked(countFutureServiceAppointments).mockResolvedValue(2);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.reserveSlot(VALID_INPUT);
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('CUSTOMER_BOOKING_LIMIT_REACHED');
        });

        it('returns SLOT_TAKEN when capacity check fails', async () => {
            vi.mocked(checkDeliverySlotCapacity).mockResolvedValue(false);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.reserveSlot(VALID_INPUT);
            expect(result.success).toBe(false);
            if (!result.success) expect(result.error.code).toBe('SLOT_TAKEN');
        });

        it('cancels previous SA before creating new one', async () => {
            vi.mocked(cancelServiceAppointment).mockResolvedValue({
                success: true,
                data: { serviceAppointmentId: 'SA-prev' },
            } as never);
            vi.mocked(reserveDeliverySlot).mockResolvedValue({
                success: true,
                data: { serviceAppointmentId: 'SA-new-001' },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.reserveSlot({ ...VALID_INPUT, previousServiceAppointmentId: 'SA-prev' });
            expect(cancelServiceAppointment).toHaveBeenCalledWith(expect.anything(), 'SA-prev', expect.anything());
            expect(result.success).toBe(true);
        });

        it('skips cancel when previous SA is not owned by the shopper', async () => {
            vi.mocked(verifyDeliverySlotOwner).mockResolvedValue({ owned: false });
            vi.mocked(reserveDeliverySlot).mockResolvedValue({
                success: true,
                data: { serviceAppointmentId: 'SA-new-001' },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            await provider.reserveSlot({ ...VALID_INPUT, previousServiceAppointmentId: 'SA-other' });
            expect(cancelServiceAppointment).not.toHaveBeenCalled();
        });

        it('returns SA id and holdExpiresAt on success', async () => {
            vi.mocked(reserveDeliverySlot).mockResolvedValue({
                success: true,
                data: { serviceAppointmentId: 'SA-new-001' },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.reserveSlot(VALID_INPUT);
            expect(result.success).toBe(true);
            if (result.success) {
                expect(result.serviceAppointmentId).toBe('SA-new-001');
                expect(result.holdExpiresAt).toBeDefined();
            }
        });
    });

    describe('confirmSlot', () => {
        it('transitions SA to Scheduled', async () => {
            vi.mocked(confirmDeliverySlot).mockResolvedValue({
                success: true,
                data: { serviceAppointmentId: 'SA-001' },
            } as never);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.confirmSlot({ slotId: 'SA-001', orderId: 'ORD-001' });
            expect(result.success).toBe(true);
            expect(confirmDeliverySlot).toHaveBeenCalledWith(expect.anything(), 'SA-001', expect.anything());
        });

        it('returns NOT_CONFIGURED when scheduler is disabled', async () => {
            vi.mocked(resolveSchedulerCoreConfig).mockReturnValue(null);
            const provider = createBffDeliverySlotProvider(mockContext);
            const result = await provider.confirmSlot({ slotId: 'SA-001', orderId: 'ORD-001' });
            expect(result.success).toBe(false);
        });
    });
});
