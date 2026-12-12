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
import { data, type LoaderFunctionArgs, type ShouldRevalidateFunctionArgs } from 'react-router';
import { getAuth as getAuthServer } from '@/middlewares/auth.server';
import { basketResourceContext } from '@/middlewares/basket.server';
import { isSameOrigin } from '@/lib/origin';
import { createApiClients } from '@/lib/api-clients.server';

export function shouldRevalidate(_args: ShouldRevalidateFunctionArgs): boolean {
    return false;
}

export interface DeliverySlotPricingResult {
    success: boolean;
    /** methodId → price (0 = free) */
    prices?: Record<string, number>;
    error?: string;
}

/**
 * GET /resource/delivery-slot-pricing?basketId=...&shipmentId=...
 *
 * Returns the current price for each shipping method applicable to the basket.
 * Used by DeliverySlotPicker to show per-slot prices fetched from SFCC.
 */
export async function loader({ request, context }: LoaderFunctionArgs) {
    if (!isSameOrigin(request)) {
        return data<DeliverySlotPricingResult>({ success: false, error: 'Forbidden' }, { status: 403 });
    }
    const session = getAuthServer(context);
    if (!session.customerId) {
        return data<DeliverySlotPricingResult>({ success: false, error: 'Shopper session required' }, { status: 401 });
    }

    const url = new URL(request.url);
    // Explicit basketId wins (quick-buy ad-hoc basket). Session basket is the automatic fallback
    // so pricing works even when the slot picker is opened from the header pill with an empty cart.
    const basketId = url.searchParams.get('basketId') ?? context.get(basketResourceContext)?.snapshot?.basketId;
    const shipmentId = url.searchParams.get('shipmentId') ?? 'me';

    if (!basketId) {
        return data<DeliverySlotPricingResult>({ success: false, error: 'basketId required' }, { status: 400 });
    }

    try {
        const clients = createApiClients(context);
        const { data: result } = await clients.shopperBasketsV2.getShippingMethodsForShipment({
            params: { path: { basketId, shipmentId } },
        });
        const methods = result?.applicableShippingMethods ?? [];
        const prices: Record<string, number> = {};
        for (const m of methods) {
            if (m.id) prices[m.id] = m.price ?? 0;
        }
        return data<DeliverySlotPricingResult>({ success: true, prices });
    } catch {
        // Fail open — return empty prices so picker shows without crashing
        return data<DeliverySlotPricingResult>({ success: true, prices: {} });
    }
}
