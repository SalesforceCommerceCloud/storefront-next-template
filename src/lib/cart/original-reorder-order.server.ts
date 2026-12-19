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
import type { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import { createCookie, getCookieConfig } from '@/lib/cookie-utils.server';
import { getSite } from '@/lib/utils.server';
import { verifyOrderState, hashOrderNumber, ACCESS_CODE_TTL_SECONDS } from '@/lib/order/session.server';
import { guestOrderLookup } from '@/lib/order/scapi.server';
import { hasGuestReorderFields } from '@/lib/cart/original-order-items';
import { authContext } from '@/middlewares/auth.utils';
import { getLogger } from '@/lib/logger.server';

/** A denied native order capability; status is preserved without returning order data. */
export class OriginalOrderAccessError extends Error {
    constructor(readonly status: number) {
        super('The order is unavailable');
    }
}

/** Native order access only; signed guest verification is rechecked on every reorder. */
export async function fetchOriginalReorderOrder(
    request: Request,
    context: Readonly<RouterContextProvider>,
    orderNo: string
) {
    const config = getConfig(context);
    const logger = getLogger(context);
    const target = hashOrderNumber(orderNo);
    const { siteId } = getSite(context);
    const auth = await context.get(authContext).ref;
    const actorKind = auth?.userType === 'registered' ? 'customer' : 'session';
    const nativeActor = auth?.userType === 'registered' ? auth.customerId : (auth?.usid ?? auth?.customerId);
    // Reuse an existing opaque authenticated identifier; never create/store a new shopper identity.
    const actorId = nativeActor ? hashOrderNumber(JSON.stringify([siteId, actorKind, nativeActor])) : undefined;
    const audit = (outcome: string, actor: string) =>
        logger.warn('Order access audit', {
            category: 'order-audit',
            action: 'reorder-read',
            outcome,
            actor,
            ...(actorId ? { actorId } : {}),
            target,
            timestamp: new Date().toISOString(),
        });
    try {
        if (config.guestOrderLookup?.enabled) {
            const cookie = createCookie<string>(
                `glo_order_${target}`,
                getCookieConfig({ httpOnly: true, path: '/' }, context),
                context
            );
            const cookieHeader = request.headers.get('cookie');
            const value = await cookie.parse(cookieHeader);
            const hasProof = cookieHeader?.split(';').some((part) => part.trim().startsWith(`glo_order_${target}=`));
            if (hasProof && !value) throw new OriginalOrderAccessError(401);
            if (value) {
                const state = verifyOrderState(value, siteId, ACCESS_CODE_TTL_SECONDS);
                if (!state?.verified || state.orderNumberHash !== target || !state.verifiedCode || !state.email)
                    throw new OriginalOrderAccessError(401);
                if (!hasGuestReorderFields(config.guestOrderLookup.allowedFields ?? []))
                    throw new OriginalOrderAccessError(403);
                const result = await guestOrderLookup({
                    orderNo,
                    email: state.email,
                    accessCode: state.verifiedCode,
                    context,
                    includeOms: false,
                });
                if (!result.ok) throw new OriginalOrderAccessError(result.status);
                audit('allowed', 'verified-guest');
                return result.order;
            }
        }
        // Native getOrder authorizes registered shoppers and guests retaining the original session.
        // A lookup access code is the alternative grant after that session is lost, not a prerequisite.
        // Never retry a rejected proof or session read with a different authorization source.
        const { data: order } = await createApiClients(context).shopperOrders.getOrder({
            params: { path: { orderNo } },
        });
        audit('allowed', 'shopper-session');
        return order;
    } catch (error) {
        audit('denied', 'shopper-session-or-guest');
        throw error;
    }
}
