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
import { data, type LoaderFunctionArgs } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { AUTH_CONTEXT_QUERY } from '@/lib/auth/context-binding';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import { readCartSubstitutes, CartSubstituteError } from '@/lib/cart/substitutes.server';
// Intent-scoped discovery is refreshed explicitly on open/retry. Basket and store changes
// invalidate the launcher's scoped request rather than re-running it after unrelated actions.
export const shouldRevalidate = () => false;
/** Read-only category discovery for a server-owned active cart line. No switch capability required. */
export async function loader({ request, context }: LoaderFunctionArgs) {
    const headers = { 'Cache-Control': 'private, no-store' };
    const fail = (code: string, status: number) => data({ success: false as const, code }, { status, headers });
    if (!isSameOrigin(request)) {
        getLogger(context).warn('Cart substitution request rejected', {
            action: 'cart.substitution.resource',
            outcome: 'denied',
            reason: 'cross-origin',
            method: request.method,
        });
        return fail('FORBIDDEN_ORIGIN', 403);
    }
    if (getConfig(context).pages.cart.enableSubstitutions !== true) return fail('CART_SUBSTITUTIONS_DISABLED', 404);
    const query = new URL(request.url).searchParams;
    const routingKeys = [...new URLSearchParams(getConfig(context).url?.search).keys()];
    if (
        [...query.keys()].some(
            (key) => !['itemId', AUTH_CONTEXT_QUERY, ...routingKeys].includes(key) || query.getAll(key).length !== 1
        )
    )
        return fail('INVALID_REQUEST', 400);
    const itemId = query.get('itemId');
    if (!itemId || itemId.length > 256 || /[\r\n]/.test(itemId)) return fail('INVALID_REQUEST', 400);
    try {
        return data(
            { success: true as const, choices: await readCartSubstitutes(context, itemId, request.signal) },
            { headers }
        );
    } catch (error) {
        if (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
            throw error;
        return fail(
            error instanceof CartSubstituteError ? error.code : 'CART_SUBSTITUTES_UNAVAILABLE',
            error instanceof CartSubstituteError ? error.status : 503
        );
    }
}
export function action() {
    return data(
        { success: false as const, code: 'METHOD_NOT_ALLOWED' },
        { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'private, no-store' } }
    );
}
