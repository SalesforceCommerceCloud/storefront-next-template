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
    cancelServiceAppointment,
    verifyDeliverySlotOwner,
} from '@/lib/scheduler/scheduler.server';
import type { AppConfig } from '@/types/config';

/**
 * POST /resource/delivery-slot-cancel
 *
 * Cancels a delivery slot hold (transitions SA Status → 'Canceled').
 * Called by:
 * - cancelFetcher.submit (re-selection, timer expiry)
 * - navigator.sendBeacon (SPA navigation away / tab close)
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

    // Ownership check: verify the SA belongs to the requesting shopper before mutating.
    // Uses the same b2cCustomerId__c field written at reservation time.
    const ownerCheck = await verifyDeliverySlotOwner(core, serviceAppointmentId, session.customerId ?? '', opts);
    if (!ownerCheck.owned) {
        logger.warn('DeliverySlotCancel: ownership check failed', {
            serviceAppointmentId,
            customerId: session.customerId,
        });
        return data({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const result = await cancelServiceAppointment(core, serviceAppointmentId, opts);

    if (!result.success) {
        logger.warn('DeliverySlotCancel: cancel failed', {
            serviceAppointmentId,
            customerId: session.customerId,
        });
        return data({ success: false, error: 'Cancel failed' }, { status: 502 });
    }

    return data({ success: true });
}
