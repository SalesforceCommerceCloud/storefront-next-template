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
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { redirect, type RouterContextProvider } from 'react-router';
import { AuthTokenInvalidError, type Middleware } from '@/scapi';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { createActionError } from '@/lib/action-error-helpers.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { isStoreCartReviewEnabled } from '@/extensions/store-locator/lib/store-cart-review/config';
import { assessCurrentStoreCart } from '@/extensions/store-locator/lib/store-cart-review/service.server';
import { LocalInventoryError } from '@/lib/product/local-inventory-error';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { buildUrlFromContext } from '@/lib/url.server';
import { routes } from '@/route-paths';

type Context = Readonly<RouterContextProvider>;
type CheckoutCheckStep = 'checkout' | 'payment' | 'placeOrder';

const failure = (context: Context, code: string, status: number, step: CheckoutCheckStep) => {
    const { t } = getTranslation(context);
    const message = t(
        code === 'STORE_CART_REVIEW_REQUIRED'
            ? 'extStoreLocator:storeLocator.cartReview.checkoutBlocked'
            : code === 'STORE_CART_STALE'
              ? 'extStoreLocator:storeLocator.cartReview.stale'
              : 'extStoreLocator:storeLocator.cartReview.unverified'
    );
    return Response.json(
        {
            success: false,
            code,
            error: createActionError({ code, message }),
            step: step === 'checkout' ? 'placeOrder' : step,
            detail: message,
        },
        {
            status,
            headers: { 'Cache-Control': 'private, no-store' },
        }
    );
};
function enabled(context: Context) {
    return isStoreCartReviewEnabled(getConfig(context), context.get(siteContext)?.currency);
}

/** Inventory/context preflight, never a write fence or financial/payment authorization.
 * Use fresh current-store reads even when the surrounding request already loaded the basket.
 */
export async function assertStoreCartCheckout(
    context: Context,
    basketId?: string,
    signal?: AbortSignal,
    step: CheckoutCheckStep = 'placeOrder'
) {
    if (!enabled(context)) return;
    try {
        const assessment = await assessCurrentStoreCart(context, signal);
        if (basketId !== undefined && assessment.basketId !== basketId)
            // oxlint-disable-next-line typescript/only-throw-error -- React Router consumes HTTP responses from this shared route helper.
            throw failure(context, 'STORE_CART_STALE', 409, step);
        if (
            step === 'checkout' &&
            assessment.status === 'needs-attention' &&
            assessment.lines.some((line) => line.status === 'unavailable' || line.status === 'insufficient-quantity')
        ) {
            // oxlint-disable-next-line typescript/only-throw-error -- React Router handles loader redirects as responses.
            throw redirect(buildUrlFromContext(routes.cart, context), {
                headers: { 'Cache-Control': 'private, no-store' },
            });
        }
        if (
            !assessment.inventoryReady ||
            assessment.status !== 'ready' ||
            assessment.lines.some((line) => line.status !== 'available')
        )
            // oxlint-disable-next-line typescript/only-throw-error -- Preserve the localized checkout response and its HTTP status.
            throw failure(context, 'STORE_CART_REVIEW_REQUIRED', 409, step);
    } catch (error) {
        if (error instanceof LocalInventoryError || error instanceof CommerceContextError)
            // oxlint-disable-next-line typescript/only-throw-error -- Preserve localized checkout failures at every native write boundary.
            throw failure(
                context,
                error.status === 409 || error.code === 'LOCAL_STOCK_UNAVAILABLE'
                    ? 'STORE_CART_REVIEW_REQUIRED'
                    : 'STORE_CART_UNVERIFIED',
                error.status === 409 || error.code === 'LOCAL_STOCK_UNAVAILABLE' ? 409 : 503,
                step
            );
        if (error instanceof StoreCartError)
            // oxlint-disable-next-line typescript/only-throw-error -- Route helpers return the same machine-readable failure on native uncertainty.
            throw failure(context, error.code, error.status, step);
        if (error instanceof AuthTokenInvalidError || error instanceof Response || signal?.aborted) throw error;
        // oxlint-disable-next-line typescript/only-throw-error -- Unknown inventory failures block commerce with localized, redacted feedback.
        throw failure(context, 'STORE_CART_UNVERIFIED', 503, step);
    }
}

/** Run first, before request middleware acquires response cleanup state. Reads cannot recurse into this guard.
 * Covers built-in payment-instrument writes and order creation, including callers outside the default checkout.
 * Custom external payment integrations must also call assertStoreCartCheckout before authorization.
 */
export function createStoreCartCommerceGuard(context: Context, client: string): Middleware {
    return {
        async onRequest({ request }) {
            const method = request.method.toUpperCase();
            const pathname = new URL(request.url).pathname;
            const payment =
                client === 'shopperBasketsV2' && ['POST', 'PATCH', 'PUT'].includes(method)
                    ? /\/baskets\/([^/]+)\/payment-instruments(?:\/[^/]+)?$/.exec(pathname)
                    : null;
            const order = client === 'shopperOrders' && method === 'POST' && pathname.endsWith('/orders');
            if ((!payment && !order) || !enabled(context)) return;
            try {
                let basketId: unknown = payment ? decodeURIComponent(payment[1]) : undefined;
                if (order) {
                    try {
                        basketId = ((await request.clone().json()) as { basketId?: unknown }).basketId;
                    } catch {
                        return failure(context, 'INVALID_REQUEST', 400, payment ? 'payment' : 'placeOrder');
                    }
                }
                if (typeof basketId !== 'string' || !basketId)
                    return failure(context, 'INVALID_REQUEST', 400, payment ? 'payment' : 'placeOrder');
                await assertStoreCartCheckout(context, basketId, request.signal, payment ? 'payment' : 'placeOrder');
            } catch (error) {
                if (error instanceof Response) return error;
                throw error;
            }
        },
    };
}
