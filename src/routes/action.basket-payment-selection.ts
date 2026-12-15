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

import { data, type ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { isTrustedSameOrigin } from '@/lib/origin';
import { updateBasketResource } from '@/middlewares/basket.server';
import { BasketPaymentSelectionError, removeBasketPaymentSelection } from '@/lib/payment/remove-basket-payment.server';

const schema = z.union([
    z.object({ intent: z.literal('review') }).strict(),
    z
        .object({
            intent: z.literal('remove'),
            reviewedVersion: z.string().regex(/^[a-f0-9]{64}$/),
            acknowledge: z.literal('true'),
        })
        .strict(),
]);

/** Explicit basket-selection removal only; never accepts a basket, payment ID, price or mutation plan. */
export async function action({ request, context }: ActionFunctionArgs) {
    const headers = { 'Cache-Control': 'private, no-store' };
    const fail = (code: string, status: number) => data({ success: false as const, code }, { status, headers });
    if (!isTrustedSameOrigin(request)) return fail('FORBIDDEN_ORIGIN', 403);
    if (request.method !== 'POST') return fail('METHOD_NOT_ALLOWED', 405);
    let intent: z.infer<typeof schema>;
    try {
        const form = await request.formData();
        if ([...form.keys()].some((key) => form.getAll(key).length !== 1)) return fail('INVALID_REQUEST', 400);
        const parsed = schema.safeParse(Object.fromEntries(form));
        if (!parsed.success) return fail('INVALID_REQUEST', 400);
        intent = parsed.data;
    } catch {
        return fail('INVALID_REQUEST', 400);
    }
    try {
        const result = await removeBasketPaymentSelection(context, { ...intent, signal: request.signal });
        if (result.basket) updateBasketResource(context, result.basket);
        return data({ success: true as const, version: result.version, removed: result.removed }, { headers });
    } catch (error) {
        if (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
            throw error;
        return fail(
            error instanceof BasketPaymentSelectionError ? error.code : 'PAYMENT_SELECTION_UNVERIFIED',
            error instanceof BasketPaymentSelectionError ? error.status : 503
        );
    }
}
