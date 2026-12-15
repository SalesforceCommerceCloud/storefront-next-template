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
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { data, type ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import { updateBasketResource } from '@/middlewares/basket.server';
import { keepRetainedCartItem } from '@/lib/cart/keep-retained-item.server';
import { applyCartSubstitution, CartSubstitutionError } from '@/lib/cart/substitution.server';
import { CartSubstituteError } from '@/lib/cart/substitutes.server';

// The mutation has no loader data to revalidate; cart consumers reconcile its result explicitly.
export const shouldRevalidate = () => false;

const identifier = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\r\n]+$/);
const keepSchema = z.object({ intent: z.literal('keep'), itemId: identifier }).strict();
const intentSchema = z
    .object({
        itemId: identifier,
        productId: identifier,
        sourceProductId: identifier,
        basketLastModified: identifier,
        storeId: z.string().max(256),
    })
    .strict();
/**
 * Existing-cart edit only. Validate before any hydration: getBasket's default and 'read' modes
 * may create a missing basket or reconcile currency. The service uses ensureBasket:false and
 * bypass native GETs instead. Browser inputs never supply quantity, prices or write plans.
 */
export async function action({ request, context }: ActionFunctionArgs) {
    const headers = { 'Cache-Control': 'private, no-store' };
    const fail = (code: string, status: number) => data({ success: false as const, code }, { status, headers });
    if (!isSameOrigin(request)) {
        getLogger(context).warn('Cart substitution request rejected', {
            action: 'cart.substitution.action',
            outcome: 'denied',
            reason: 'cross-origin',
            method: request.method,
        });
        return fail('FORBIDDEN_ORIGIN', 403);
    }
    if (request.method !== 'POST') return fail('METHOD_NOT_ALLOWED', 405);
    let intent: z.infer<typeof intentSchema> | z.infer<typeof keepSchema>;
    try {
        const form = await request.formData();
        if ([...form.keys()].some((key) => form.getAll(key).length !== 1)) return fail('INVALID_REQUEST', 400);
        const parsed = z.union([intentSchema, keepSchema]).safeParse(Object.fromEntries(form));
        if (!parsed.success) return fail('INVALID_REQUEST', 400);
        intent = parsed.data;
    } catch {
        return fail('INVALID_REQUEST', 400);
    }
    if (!('intent' in intent) && getConfig(context).pages.cart.enableSubstitutions !== true)
        return fail('CART_SUBSTITUTIONS_DISABLED', 404);
    try {
        const basket =
            'intent' in intent
                ? await keepRetainedCartItem(context, intent.itemId, request.signal)
                : await applyCartSubstitution(context, intent, request.signal);
        updateBasketResource(context, basket);
        return data({ success: true as const, basket }, { headers });
    } catch (error) {
        if (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
            throw error;
        const known = error instanceof CartSubstitutionError || error instanceof CartSubstituteError;
        return fail(known ? error.code : 'CART_SUBSTITUTION_UNKNOWN', known ? error.status : 502);
    }
}
