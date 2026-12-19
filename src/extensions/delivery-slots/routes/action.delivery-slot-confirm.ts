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
import { data, type ActionFunctionArgs, type ShouldRevalidateFunctionArgs } from 'react-router';
import { getAuth as getAuthServer } from '@/middlewares/auth.server';
import { isSameOrigin } from '@/lib/origin';
import { createApiClients } from '@/lib/api-clients.server';
import { resolveSchedulerCoreConfig, getSlotOwnerAndShippingMethod } from '@/lib/scheduler/scheduler.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import type { AppConfig } from '@/types/config';
import { correlationContext } from '@/lib/correlation';
import { getLogger } from '@/lib/logger.server';

/** Fire-and-forget via void fetch — revalidation is handled by the shipping options submit on Continue. */
export function shouldRevalidate(_args: ShouldRevalidateFunctionArgs): boolean {
    return false;
}

export interface DeliverySlotConfirmActionResult {
    success: boolean;
    error?: string;
    revalidateTags?: string[];
}

/**
 * POST /action/delivery-slot-confirm
 *
 * Sets the basket shipment's shipping method to the slot-specific method
 * (e.g. `home-delivery-morning`) and stores the delivery slot ID and window
 * as custom attributes. Called by DeliverySlotPickerCheckout after the user
 * confirms a delivery window in the calendar picker.
 *
 * React Router revalidates the basket after this action, so the
 * ShippingOptions row reflects the confirmed price (£9.95 / Free).
 */
export async function action({ request, context }: ActionFunctionArgs) {
    if (!isSameOrigin(request)) {
        return data<DeliverySlotConfirmActionResult>({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const session = getAuthServer(context);
    if (!session.customerId) {
        return data<DeliverySlotConfirmActionResult>(
            { success: false, error: 'Shopper session required' },
            { status: 401 }
        );
    }

    let basketId: string;
    let shipmentId: string;
    let deliverySlotId: string | undefined;
    let deliveryWindow: string | undefined;
    let shippingMethodId: string | undefined;
    let storeName: string | undefined;
    let deliveryMode: string | undefined;
    let deliveryTimezone: string | undefined;

    try {
        const body = (await request.json()) as Record<string, unknown>;
        basketId = String(body.basketId ?? '');
        shipmentId = String(body.shipmentId ?? 'me');
        deliverySlotId = typeof body.deliverySlotId === 'string' ? body.deliverySlotId : undefined;
        deliveryWindow = typeof body.deliveryWindow === 'string' ? body.deliveryWindow : undefined;
        // shippingMethodId is NOT read from the client body — it is resolved server-side from
        // Core's WorkType.SN_ShippingMethodId__c below to prevent method substitution.
        storeName = typeof body.storeName === 'string' && body.storeName ? body.storeName : undefined;
        deliveryMode = typeof body.deliveryMode === 'string' && body.deliveryMode ? body.deliveryMode : undefined;
        deliveryTimezone =
            typeof body.deliveryTimezone === 'string' && body.deliveryTimezone ? body.deliveryTimezone : undefined;
    } catch {
        return data<DeliverySlotConfirmActionResult>(
            { success: false, error: 'Invalid request body' },
            { status: 400 }
        );
    }

    if (!basketId) {
        return data<DeliverySlotConfirmActionResult>(
            { success: false, error: 'basketId is required' },
            { status: 400 }
        );
    }

    // Resolve the shipping method server-side from Core's WorkType.SN_ShippingMethodId__c.
    // Read-only — no status change here (booking stays with resource.delivery-slot-lock at place-order).
    if (deliverySlotId) {
        const appConfig = getConfig(context) as AppConfig;
        const core = resolveSchedulerCoreConfig(appConfig);
        if (!core) {
            return data<DeliverySlotConfirmActionResult>(
                { success: false, error: 'Scheduler not configured' },
                { status: 503 }
            );
        }
        const logger = getLogger(context);
        const correlationId = context.get(correlationContext);
        const { owned, shippingMethodId: coreMethodId } = await getSlotOwnerAndShippingMethod(
            core,
            deliverySlotId,
            session.customerId,
            { logger, correlationId: correlationId ?? undefined }
        );
        if (!owned) {
            return data<DeliverySlotConfirmActionResult>(
                { success: false, error: 'Slot not found or not owned by this shopper' },
                { status: 403 }
            );
        }
        if (!coreMethodId) {
            return data<DeliverySlotConfirmActionResult>(
                { success: false, error: 'Shipping method could not be resolved from slot' },
                { status: 503 }
            );
        }
        shippingMethodId = coreMethodId;
    }

    try {
        const clients = createApiClients(context);
        // Apply the tier shipping method resolved from Core's WorkType; falls back to the
        // client-supplied value if Core is unavailable.
        await clients.shopperBasketsV2.updateShipmentForBasket({
            params: { path: { basketId, shipmentId } },
            body: {
                shipmentId,
                ...(shippingMethodId ? { shippingMethod: { id: shippingMethodId } } : {}),
                ...(deliverySlotId ? { c_deliverySlotId: deliverySlotId } : {}),
                ...(deliveryWindow ? { c_deliveryWindow: deliveryWindow } : {}),
                ...(storeName ? { c_deliveryStoreName: storeName } : {}),
                ...(deliveryMode ? { c_deliveryMode: deliveryMode } : {}),
                ...(deliveryTimezone ? { c_deliveryTimezone: deliveryTimezone } : {}),
            },
        });
        return data<DeliverySlotConfirmActionResult>({ success: true });
    } catch {
        return data<DeliverySlotConfirmActionResult>(
            { success: false, error: 'Failed to update shipment' },
            { status: 502 }
        );
    }
}
