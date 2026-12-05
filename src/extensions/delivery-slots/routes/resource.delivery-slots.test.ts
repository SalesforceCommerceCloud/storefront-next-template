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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth } from '@/middlewares/auth.server';
import { createActionArgs, expectStatus, ROUTE_PATTERN } from '@/lib/test-utils';
import type { DeliverySlotReserveResult } from '@/lib/delivery-slots/types';
import { action } from './resource.delivery-slots';

const mockReserveSlot = vi.hoisted(() =>
    vi.fn(() =>
        Promise.resolve({
            success: true,
            serviceAppointmentId: 'SA-delivery-001',
            holdExpiresAt: '2026-12-01T10:30:00.000Z',
        } as DeliverySlotReserveResult)
    )
);

vi.mock('@salesforce/storefront-next-runtime/config');
vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    siteContext: Symbol('siteContext'),
}));
vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ customerId: 'test-customer-id', userType: 'registered' })),
}));
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));
vi.mock('@/lib/api/customer.server', () => ({
    // Return null by default — route falls back to body email (which VALID_BODY provides).
    getCurrentCustomer: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@/lib/delivery-slots/get-provider.server', () => ({
    getDeliverySlotProvider: vi.fn(() => ({
        getAvailability: vi.fn(),
        reserveSlot: mockReserveSlot,
        confirmSlot: vi.fn(),
        cancelSlot: vi.fn(),
    })),
}));
vi.mock('@/lib/origin', () => ({ isSameOrigin: vi.fn(() => true) }));

const ACTION_URL = 'http://localhost/resource/delivery-slots';

const VALID_BODY = {
    schedStartTime: '2026-12-01T10:00:00.000Z',
    schedEndTime: '2026-12-01T13:00:00.000Z',
    territoryId: '0HhSB000004JBGn0AO',
    workTypeId: '08qSB000000IJKLYA4',
    email: 'shopper@example.com',
};

const DEFAULT_CONTEXT = { get: () => undefined } as never;

const createJsonRequest = (body: object, method = 'POST') =>
    new Request(ACTION_URL, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify(body),
    });

describe('resource.delivery-slots action', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-123', userType: 'registered' } as never);
        vi.mocked(getConfig).mockReturnValue({
            deliverySlots: { enabled: true, provider: 'bff', maxBookingsPerCustomer: 2 },
        } as never);
        mockReserveSlot.mockResolvedValue({
            success: true,
            serviceAppointmentId: 'SA-delivery-001',
            holdExpiresAt: '2026-12-01T10:30:00.000Z',
        });
    });

    test('returns 404 when delivery slots feature is disabled', async () => {
        vi.mocked(getConfig).mockReturnValue({ deliverySlots: { enabled: false } } as never);
        const request = createJsonRequest(VALID_BODY);
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 404);
        expect(result.data.success).toBe(false);
    });

    test('returns 405 for non-POST methods', async () => {
        const request = createJsonRequest(VALID_BODY, 'PUT');
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 405);
    });

    test('returns 401 when session is not registered', async () => {
        vi.mocked(getAuth).mockReturnValue({ customerId: 'guest-123', userType: 'guest' } as never);
        const request = createJsonRequest(VALID_BODY);
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 401);
        expect(result.data.success).toBe(false);
        expect(result.data.error).toContain('registered');
    });

    test('returns 400 when schedStartTime is not ISO 8601', async () => {
        const request = createJsonRequest({ ...VALID_BODY, schedStartTime: 'not-a-date' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 400);
        expect(result.data.error).toMatch(/ISO 8601/);
    });

    test('returns 400 when email field is not a valid address', async () => {
        // Body email overrides customer; invalid format triggers email validation
        const request = createJsonRequest({ ...VALID_BODY, email: 'not-an-email' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 400);
        expect(result.data.error).toContain('email');
    });

    test('returns 200 with serviceAppointmentId and holdExpiresAt on success', async () => {
        const request = createJsonRequest(VALID_BODY);
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 200);
        expect(result.data.success).toBe(true);
        expect(result.data.serviceAppointmentId).toBe('SA-delivery-001');
        expect(result.data.holdExpiresAt).toBe('2026-12-01T10:30:00.000Z');
    });

    test('returns 409 when slot is taken', async () => {
        mockReserveSlot.mockResolvedValue({
            success: false,
            error: { code: 'SLOT_TAKEN', status: 409, message: 'Slot no longer available' },
        });
        const request = createJsonRequest(VALID_BODY);
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 409);
        expect(result.data.error).toBe('SLOT_TAKEN');
    });

    test('passes previousServiceAppointmentId from body to provider', async () => {
        const bodyWithPrev = { ...VALID_BODY, previousServiceAppointmentId: 'SA-prev-001' };
        const request = createJsonRequest(bodyWithPrev);
        await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expect(mockReserveSlot).toHaveBeenCalledWith(
            expect.objectContaining({ previousServiceAppointmentId: 'SA-prev-001' })
        );
    });
});
