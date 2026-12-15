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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { createContext, data, type RouterContextProvider } from 'react-router';
import { isResourceLoaderRequest } from '@/lib/auth/recovery-routes.server';
import { getLogger } from '@/lib/logger.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { resourceRoutes } from '@/route-paths';
import { AUTH_CONTEXT_QUERY } from '@/lib/auth/context-binding';
import { isSameOrigin } from '@/lib/origin';
import { StoreSelectionError } from '@/extensions/store-locator/lib/store-selection-error';
import { assessCurrentStoreCart } from '@/extensions/store-locator/lib/store-cart-review/service.server';
import { suggestStoreCartReplacements } from '@/extensions/store-locator/lib/store-cart-review/suggestions.server';

/** Set only by the read-only middleware before the framework invokes this resource's loader. */
export const storeCartReviewPreparation = createContext<(() => Promise<void>) | null>(null);

/** Read-only, same-origin current-store resource. No browser basket IDs, inventories, prices or plans. */
export async function readStoreCartReview(
    request: Request,
    context: Readonly<RouterContextProvider>,
    prepare?: () => Promise<void>
) {
    const headers = { 'Cache-Control': 'private, no-store' };
    const failure = (code: string, status: number) => data({ success: false as const, code }, { status, headers });
    if (request.method !== 'GET')
        return data(
            { success: false as const, code: 'METHOD_NOT_ALLOWED' },
            { status: 405, headers: { ...headers, Allow: 'GET' } }
        );
    if (!isSameOrigin(request)) {
        getLogger(context).warn('Auth audit', {
            category: 'auth-audit',
            actor: 'anonymous',
            action: 'store-cart-review',
            target: resourceRoutes.storeCartReview,
            timestamp: new Date().toISOString(),
            outcome: 'denied',
            reason: 'forbidden-origin',
        });
        return failure('FORBIDDEN_ORIGIN', 403);
    }
    const query = new URL(request.url).searchParams;
    // Site/locale routing parameters are resolved and validated by site middleware, never used as cart selectors.
    const routingKeys = [...new URLSearchParams(getConfig(context).url?.search).keys()];
    const transportKeys = isResourceLoaderRequest(request) ? ['_routes'] : [];
    if (
        [...query.keys()].some(
            (key) =>
                !['itemId', AUTH_CONTEXT_QUERY, ...routingKeys, ...transportKeys].includes(key) ||
                query.getAll(key).length !== 1
        )
    )
        return failure('INVALID_REQUEST', 400);
    const itemId = query.get('itemId');
    if (itemId !== null && (!itemId || itemId.length > 256 || /[\r\n]/.test(itemId)))
        return failure('INVALID_REQUEST', 400);
    try {
        await (prepare ?? context.get(storeCartReviewPreparation))?.();
        const assessment = await assessCurrentStoreCart(context, request.signal);
        if (itemId) {
            const suggestions = await suggestStoreCartReplacements(context, request, assessment, itemId);
            return data({ success: true as const, suggestions }, { headers });
        }
        return data({ success: true as const, assessment }, { headers });
    } catch (error) {
        if (error instanceof Response || (error instanceof Error && error.name === 'AuthTokenInvalidError'))
            throw error;
        if (error instanceof StoreCartError || error instanceof StoreSelectionError)
            return failure(error.code, error.status);
        return failure('STORE_CART_UNVERIFIED', 503);
    }
}
/** Terminal response also used by middleware, so a forged data-route selector cannot run ordinary loaders. */
export async function getStoreCartReviewResponse(
    request: Request,
    context: Readonly<RouterContextProvider>,
    prepare: () => Promise<void>
): Promise<Response> {
    const result = await readStoreCartReview(request, context, prepare);
    return Response.json(result.data, result.init ?? undefined);
}
