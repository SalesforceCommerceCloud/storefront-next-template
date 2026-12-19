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
import {
    data,
    type LoaderFunctionArgs,
    type ActionFunctionArgs,
    type ShouldRevalidateFunctionArgs,
} from 'react-router';

/** Suppress loader revalidation — slot reservation is a background write, not a navigation. */
export function shouldRevalidate(_args: ShouldRevalidateFunctionArgs): boolean {
    return false;
}
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getDeliverySlotProvider } from '@/lib/delivery-slots/get-provider.server';
import { getAuth as getAuthServer } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import type { AppConfig } from '@/types/config';
import type { DeliverySlot } from '@/lib/delivery-slots/types';
import { getCurrentCustomer } from '@/lib/api/customer.server';

export interface DeliverySlotAvailabilityResult {
    success: boolean;
    slots?: DeliverySlot[];
    timezone?: string;
    territoryId?: string;
    error?: string;
}

export interface DeliverySlotReserveResult {
    success: boolean;
    serviceAppointmentId?: string;
    holdExpiresAt?: string;
    deliveryFee?: number;
    deliveryMode?: string;
    error?: string;
}

/**
 * GET /resource/delivery-slots?startTime=...&endTime=...&territoryId=...&postalCode=...
 * Returns available delivery windows for the given zone and time horizon.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
    const logger = getLogger(context);

    if (!isSameOrigin(request)) {
        logger.warn('DeliverySlots: cross-origin request denied');
        return data<DeliverySlotAvailabilityResult>({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const session = getAuthServer(context);
    if (!session.customerId) {
        return data<DeliverySlotAvailabilityResult>(
            { success: false, error: 'An active shopper session is required' },
            { status: 401 }
        );
    }

    const appConfig = getConfig(context) as AppConfig;
    if (!appConfig.deliverySlots?.enabled) {
        return data<DeliverySlotAvailabilityResult>(
            { success: false, error: 'Delivery slots not enabled' },
            { status: 404 }
        );
    }

    const url = new URL(request.url);
    const territoryId = url.searchParams.get('territoryId') ?? undefined;
    const workTypeGroupId = url.searchParams.get('workTypeGroupId') ?? undefined;
    const postalCode = url.searchParams.get('postalCode') ?? undefined;

    if (!territoryId && !postalCode) {
        return data<DeliverySlotAvailabilityResult>(
            { success: false, error: 'territoryId or postalCode is required' },
            { status: 400 }
        );
    }

    try {
        const provider = getDeliverySlotProvider(appConfig, context);
        const result = await provider.getAvailability({
            territoryId,
            workTypeGroupId,
            postalCode,
            includeFullSlots: appConfig.deliverySlots?.includeFullSlots,
        });

        if (result.success) {
            return data<DeliverySlotAvailabilityResult>({
                success: true,
                slots: result.slots,
                ...(result.timezone ? { timezone: result.timezone } : {}),
                ...(result.territoryId ? { territoryId: result.territoryId } : {}),
            });
        }

        const status =
            result.error.status && result.error.status >= 400 && result.error.status <= 599 ? result.error.status : 502;
        return data<DeliverySlotAvailabilityResult>(
            { success: false, error: result.error.message ?? 'Delivery slot availability unavailable' },
            { status }
        );
    } catch (error) {
        logger.error('DeliverySlots: availability fetch failed', { error });
        return data<DeliverySlotAvailabilityResult>(
            { success: false, error: 'Delivery slot availability is currently unavailable' },
            { status: 502 }
        );
    }
}

/**
 * POST /resource/delivery-slots
 * Reserves a delivery slot and returns a slot hold with TTL.
 *
 * Body: { schedStartTime, schedEndTime, territoryId?, workTypeId?, subject? }
 */
export async function action({ request, context }: ActionFunctionArgs) {
    const logger = getLogger(context);

    if (!isSameOrigin(request)) {
        logger.warn('DeliverySlots: cross-origin action denied');
        return data<DeliverySlotReserveResult>({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    if (request.method !== 'POST') {
        return data<DeliverySlotReserveResult>({ success: false, error: 'Method not allowed' }, { status: 405 });
    }

    // Delivery slot reservation requires a registered session — same requirement as appointment booking.
    // A durable registered identity is needed so the ServiceAppointment can be correlated in Core.
    const session = getAuthServer(context);
    if (session.userType !== 'registered' || !session.customerId) {
        logger.warn('DeliverySlots: guest session denied', {
            userType: session.userType,
            endpoint: 'delivery-slots',
            outcome: 'denied',
        });
        return data<DeliverySlotReserveResult>(
            { success: false, error: 'A registered shopper session is required to reserve a delivery slot' },
            { status: 401 }
        );
    }

    const appConfig = getConfig(context) as AppConfig;
    if (!appConfig.deliverySlots?.enabled) {
        return data<DeliverySlotReserveResult>(
            { success: false, error: 'Delivery slots not enabled' },
            { status: 404 }
        );
    }

    // Fetch the registered customer's profile to get their email server-side.
    // Email is preferred from the SCAPI profile — never trusted from client input.
    const customer = await getCurrentCustomer(context).catch(() => null);

    let schedStartTime: string;
    let schedEndTime: string;
    let email: string;
    let subject: string | undefined;
    let territoryId: string | undefined;
    let workTypeId: string | undefined;
    let previousServiceAppointmentId: string | undefined;
    try {
        const body = (await request.json()) as Record<string, unknown>;
        schedStartTime = String(body.schedStartTime ?? '');
        schedEndTime = String(body.schedEndTime ?? '');
        // Prefer server-side customer email — same pattern as appointment booking.
        const bodyEmail = typeof body.email === 'string' ? body.email.trim() : '';
        email = (customer?.email ?? customer?.login ?? bodyEmail).trim();
        subject =
            typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim().slice(0, 255) : undefined;
        territoryId =
            typeof body.territoryId === 'string' && body.territoryId.trim() ? body.territoryId.trim() : undefined;
        workTypeId = typeof body.workTypeId === 'string' && body.workTypeId.trim() ? body.workTypeId.trim() : undefined;
        previousServiceAppointmentId =
            typeof body.previousServiceAppointmentId === 'string' && body.previousServiceAppointmentId.trim()
                ? body.previousServiceAppointmentId.trim()
                : undefined;
    } catch {
        return data<DeliverySlotReserveResult>({ success: false, error: 'Invalid request body' }, { status: 400 });
    }

    const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
    if (!ISO_DATETIME.test(schedStartTime) || !ISO_DATETIME.test(schedEndTime)) {
        return data<DeliverySlotReserveResult>(
            { success: false, error: 'schedStartTime/schedEndTime must be ISO 8601' },
            { status: 400 }
        );
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        return data<DeliverySlotReserveResult>({ success: false, error: 'A valid email is required' }, { status: 400 });
    }

    try {
        const provider = getDeliverySlotProvider(appConfig, context);
        const result = await provider.reserveSlot({
            schedStartTime,
            schedEndTime,
            email,
            shopperExternalId: session.customerId,
            territoryId,
            workTypeId,
            subject,
            previousServiceAppointmentId,
        });

        if (result.success) {
            return data<DeliverySlotReserveResult>({
                success: true,
                serviceAppointmentId: result.serviceAppointmentId,
                ...(result.holdExpiresAt ? { holdExpiresAt: result.holdExpiresAt } : {}),
                ...(typeof result.deliveryFee === 'number' ? { deliveryFee: result.deliveryFee } : {}),
                ...(result.deliveryMode ? { deliveryMode: result.deliveryMode } : {}),
            });
        }

        const errorCode = result.error.code;
        const status = errorCode === 'SLOT_TAKEN' ? 409 : (result.error.status ?? 502);
        return data<DeliverySlotReserveResult>(
            {
                success: false,
                error: errorCode === 'SLOT_TAKEN' ? 'SLOT_TAKEN' : (result.error.message ?? 'Reservation failed'),
            },
            { status }
        );
    } catch (error) {
        logger.error('DeliverySlots: reserve failed', { error });
        return data<DeliverySlotReserveResult>(
            { success: false, error: 'Delivery slot reservation is currently unavailable' },
            { status: 502 }
        );
    }
}
