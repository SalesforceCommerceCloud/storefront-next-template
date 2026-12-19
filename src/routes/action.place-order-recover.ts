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

import type { ActionFunctionArgs } from 'react-router';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { getLogger } from '@/lib/logger.server';
import { createActionError } from '@/lib/action-error-helpers.server';
import { ErrorCode } from '@/lib/error-codes';
import { removePrimaryPaymentInstruments } from '@/lib/checkout/remove-primary-payment-instruments.server';

type RecoverBody = {
    clearPrimaryPaymentInstrument?: boolean;
    paymentMethodId?: string;
};

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function invalidInputResponse(message: string): Response {
    return Response.json(
        {
            success: false,
            error: createActionError({ code: ErrorCode.INVALID_INPUT, message }),
            step: 'placeOrder',
        },
        { status: 400, headers: NO_STORE }
    );
}

function noActiveBasketResponse(): Response {
    return Response.json(
        {
            success: false,
            error: createActionError({ code: ErrorCode.NOT_FOUND, message: 'No active basket' }),
            step: 'placeOrder',
        },
        { status: 400, headers: NO_STORE }
    );
}

/**
 * Accept only a plain object with optional boolean/string fields. Rejects
 * `null`, arrays, and mistyped clear flags so we never clear on coerced truthiness.
 */
function parseRecoverBody(raw: string): RecoverBody | null {
    if (!raw.trim()) {
        return {};
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }

    const record = parsed as Record<string, unknown>;
    const clearPrimary = record.clearPrimaryPaymentInstrument;
    if (clearPrimary !== undefined && typeof clearPrimary !== 'boolean') {
        return null;
    }

    const paymentMethodId = record.paymentMethodId;
    if (paymentMethodId !== undefined && typeof paymentMethodId !== 'string') {
        return null;
    }

    return {
        ...(clearPrimary !== undefined ? { clearPrimaryPaymentInstrument: clearPrimary } : {}),
        ...(paymentMethodId !== undefined ? { paymentMethodId } : {}),
    };
}

/**
 * Error / recovery step after an extension `onPlaceOrder` failure.
 * Reloads the current basket from Commerce Cloud and optionally clears
 * failed exact Salesforce Payments instruments (all other methods are kept).
 *
 * POST { clearPrimaryPaymentInstrument?: boolean, paymentMethodId?: string }
 *   -> 200 { success: true, basket }
 *   -> 400 { success: false } when getBasket has no basket to return
 */
export async function action({ request, context }: ActionFunctionArgs): Promise<Response> {
    const logger = getLogger(context);

    if (request.method !== 'POST') {
        return new Response(null, { status: 405 });
    }

    const body = parseRecoverBody(await request.text());
    if (!body) {
        return invalidInputResponse('Invalid JSON body');
    }

    try {
        // Fail-order has already rebound the cookie to the reopened basket when that
        // succeeded. getBasket loads it, and mints a replacement when the id is gone.
        let basket = (await getBasket(context)).current;
        if (!basket?.basketId) {
            logger.info('[Checkout] place-order-recover: no active basket');
            return noActiveBasketResponse();
        }

        const paymentMethodId = body.paymentMethodId?.trim() ? body.paymentMethodId.trim() : undefined;
        const clearPrimary = body.clearPrimaryPaymentInstrument === true;

        if (clearPrimary) {
            basket = await removePrimaryPaymentInstruments(context, basket, { paymentMethodId });
        }

        updateBasketResource(context, basket);
        logger.info('[Checkout] place-order-recover: basket reloaded', {
            basketId: basket.basketId,
            clearedPrimary: clearPrimary,
        });
        return Response.json({ success: true, basket }, { headers: NO_STORE });
    } catch (error) {
        logger.error('[Checkout] place-order-recover: unexpected error', { error });
        return Response.json(
            {
                success: false,
                error: createActionError({ error, code: ErrorCode.OPERATION_FAILED }),
                step: 'placeOrder',
            },
            { status: 500, headers: NO_STORE }
        );
    }
}
