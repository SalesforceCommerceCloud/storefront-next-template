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
import { data, type ActionFunctionArgs } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { getAuth as getAuthServer } from '@/middlewares/auth.server';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import { correlationContext } from '@/lib/correlation';
import {
    resolveSchedulerCoreConfig,
    confirmDeliverySlot,
    verifyDeliverySlotOwner,
} from '@/lib/scheduler/scheduler.server';
import type { AppConfig } from '@/types/config';

/**
 * POST /resource/delivery-slot-lock
 *
 * Transitions the held delivery slot (Status:'None') to confirmed (Status:'Scheduled').
 * Called by checkout-form-page.tsx between placeOrderPrepare and onPlaceOrder().
 *
 * Returns 409 if the SA is no longer in 'None' state (expired or taken by another shopper).
 * On 409, the caller redirects the shopper back to the shipping step to re-select.
 */
export async function action({ request, context }: ActionFunctionArgs) {
    const logger = getLogger(context);

    if (!isSameOrigin(request)) {
        return data({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const session = getAuthServer(context);

    if (!session.customerId) {
        return data({ success: false, error: 'Shopper session required' }, { status: 401 });
    }

    const appConfig = getConfig(context) as AppConfig;
    if (!appConfig.deliverySlots?.enabled) {
        return data({ success: false, error: 'Delivery slots not enabled' }, { status: 404 });
    }
    const core = resolveSchedulerCoreConfig(appConfig);
    if (!core?.enabled) {
        return data({ success: false, error: 'Scheduler not configured' }, { status: 503 });
    }

    let serviceAppointmentId: string;
    try {
        const body = (await request.json()) as Record<string, unknown>;
        serviceAppointmentId = typeof body.serviceAppointmentId === 'string' ? body.serviceAppointmentId.trim() : '';
    } catch {
        return data({ success: false, error: 'Invalid request body' }, { status: 400 });
    }

    if (!serviceAppointmentId) {
        return data({ success: false, error: 'serviceAppointmentId required' }, { status: 400 });
    }

    const opts = { logger, correlationId: context.get(correlationContext) };

    // Ownership check before confirming.
    const ownerCheck = await verifyDeliverySlotOwner(core, serviceAppointmentId, session.customerId ?? '', opts);
    if (!ownerCheck.owned) {
        logger.warn('DeliverySlotLock: ownership check failed', {
            serviceAppointmentId,
            customerId: session.customerId,
        });
        return data({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const result = await confirmDeliverySlot(core, serviceAppointmentId, opts);

    if (!result.success) {
        const { code, retryable } = result.error;
        logger.warn('DeliverySlotLock: confirm failed', {
            serviceAppointmentId,
            customerId: session.customerId,
            code,
        });
        // Map: real slot conflict (SA not in None state) → check if it is already Scheduled
        // and owned by this shopper (payment retry path) → treat as success in that case.
        if (code === 'SCHEDULER_UNAVAILABLE' && !retryable) {
            const ownerRecheck = await verifyDeliverySlotOwner(
                core,
                serviceAppointmentId,
                session.customerId ?? '',
                opts
            ).catch(() => ({ owned: false }));
            if (ownerRecheck.owned) {
                return data({ success: true });
            }
            return data({ success: false, error: 'Slot no longer available' }, { status: 409 });
        }
        const upstreamStatus = code === 'SCHEDULER_NOT_CONFIGURED' ? 503 : 502;
        return data({ success: false, error: 'Upstream error — please retry' }, { status: upstreamStatus });
    }

    return data({ success: true });
}
