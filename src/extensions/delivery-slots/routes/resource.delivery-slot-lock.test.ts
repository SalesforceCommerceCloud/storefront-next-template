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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth } from '@/middlewares/auth.server';
import { createActionArgs, expectStatus, ROUTE_PATTERN } from '@/lib/test-utils';
import { action } from './resource.delivery-slot-lock';

const mockVerifyDeliverySlotOwner = vi.hoisted(() => vi.fn(() => Promise.resolve({ owned: true })));
const mockConfirmDeliverySlot = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })));
const mockIsSameOrigin = vi.hoisted(() => vi.fn(() => true));

vi.mock('@salesforce/storefront-next-runtime/config');
vi.mock('@salesforce/storefront-next-runtime/site-context', () => ({
    siteContext: Symbol('siteContext'),
}));
vi.mock('@/middlewares/auth.server', () => ({
    getAuth: vi.fn(() => ({ customerId: 'cust-123', userType: 'registered' })),
}));
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));
vi.mock('@/lib/scheduler/scheduler.server', () => ({
    resolveSchedulerCoreConfig: vi.fn(() => ({ enabled: true, myDomain: 'https://example.my.salesforce.com' })),
    confirmDeliverySlot: mockConfirmDeliverySlot,
    verifyDeliverySlotOwner: mockVerifyDeliverySlotOwner,
}));
vi.mock('@/lib/origin', () => ({ isSameOrigin: mockIsSameOrigin }));
vi.mock('@/lib/correlation', () => ({ correlationContext: Symbol('correlationContext') }));

const ACTION_URL = 'http://localhost/resource/delivery-slot-lock';
const DEFAULT_CONTEXT = { get: () => undefined } as never;

const createJsonRequest = (body: object) =>
    new Request(ACTION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify(body),
    });

describe('resource.delivery-slot-lock action', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockIsSameOrigin.mockReturnValue(true);
        vi.mocked(getAuth).mockReturnValue({ customerId: 'cust-123', userType: 'registered' } as never);
        vi.mocked(getConfig).mockReturnValue({
            deliverySlots: { enabled: true },
            scheduler: { enabled: true },
        } as never);
        mockVerifyDeliverySlotOwner.mockResolvedValue({ owned: true });
        mockConfirmDeliverySlot.mockResolvedValue({ success: true });
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    test('returns 403 when verifyDeliverySlotOwner returns { owned: false }', async () => {
        mockVerifyDeliverySlotOwner.mockResolvedValue({ owned: false });
        const request = createJsonRequest({ serviceAppointmentId: 'SA-lock-001' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 403);
        expect(result.data.success).toBe(false);
        expect((result.data as { success: boolean; error?: string }).error)?.toBe('Forbidden');
    });

    test('returns 200 when ownership is verified and confirmDeliverySlot succeeds', async () => {
        const request = createJsonRequest({ serviceAppointmentId: 'SA-lock-001' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 200);
        expect(result.data.success).toBe(true);
    });

    test('returns conflict for an owned appointment that is no longer available', async () => {
        mockConfirmDeliverySlot.mockResolvedValue({
            success: false,
            error: { code: 'SCHEDULER_UNAVAILABLE', retryable: false },
        } as never);
        const request = createJsonRequest({ serviceAppointmentId: 'SA-lock-001' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 409);
        expect(result.data.success).toBe(false);
    });

    test('returns 401 when session.customerId is null', async () => {
        vi.mocked(getAuth).mockReturnValue({ customerId: null, userType: 'guest' } as never);
        const request = createJsonRequest({ serviceAppointmentId: 'SA-lock-001' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 401);
        expect(result.data.success).toBe(false);
    });

    test('returns 403 when isSameOrigin check fails', async () => {
        mockIsSameOrigin.mockReturnValue(false);
        const request = createJsonRequest({ serviceAppointmentId: 'SA-lock-001' });
        const result = await action(createActionArgs(request, DEFAULT_CONTEXT, { pattern: ROUTE_PATTERN }));
        expectStatus(result, 403);
        expect(result.data.success).toBe(false);
        expect((result.data as { success: boolean; error?: string }).error)?.toBe('Forbidden');
    });
});
