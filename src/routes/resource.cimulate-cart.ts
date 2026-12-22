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

import { createHash } from 'node:crypto';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { Route } from './+types/resource.cimulate-cart';
import {
    isCimulateEnabled,
    isDirectCartTransport,
    resolveShopperAgentConfig,
} from '@/components/cimulate/cimulate.utils';
import { createApiClients } from '@/lib/api-clients.server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { isCouponApplied } from '@/lib/cart/coupon-status';
import {
    CART_CHECK_REQUIRED,
    CART_SESSION_CHANGED,
    CART_UNAVAILABLE,
    CART_TIMEOUT_MS,
    parseCartAction,
    normalizeCouponCode,
    mapBasketToWidgetCart,
    type CartAction,
    type CartResourceResult,
} from '@/lib/cimulate/cart';
import { getScapiMiddlewareRegistry } from '@/lib/scapi-middleware';
import { getLogger } from '@/lib/logger.server';
import { isSameOrigin } from '@/lib/origin';
import { buildUrlFromContext } from '@/lib/url.server';
import { getAuth } from '@/middlewares/auth.server';
import { uncertainBasketHandoffContext } from '@/middlewares/auth.utils';
import {
    deferBasketCookieContext,
    destroyBasket,
    getBasketSnapshot,
    updateBasketResource,
} from '@/middlewares/basket.server';
import { routes } from '@/route-paths';
import { action as addItem } from '@/routes/action.cart-item-add';
import { action as updateItem } from '@/routes/action.cart-item-update';
import { action as removeItem } from '@/routes/action.cart-item-remove';
import { action as addCoupon } from '@/routes/action.promo-code-add';

const response = (body: CartResourceResult, status = 200): Response =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

const failure = (error: string, status: number): Response => response({ ok: false, error }, status);

export function loader(): Response {
    const result = failure('Method not allowed.', 405);
    result.headers.set('Allow', 'POST');
    return result;
}

function mutationInput(operation: Exclude<CartAction, { action: 'get' }>) {
    switch (operation.action) {
        case 'add':
            return {
                run: addItem,
                method: 'POST',
                fields: {
                    productItem: JSON.stringify({ productId: operation.productId, quantity: operation.quantity }),
                },
            };
        case 'quantity':
            return {
                run: updateItem,
                method: 'PATCH',
                fields: { itemId: operation.itemId, quantity: String(operation.quantity) },
            };
        case 'remove':
            return { run: removeItem, method: 'POST', fields: { itemId: operation.itemId } };
        case 'coupon':
            return { run: addCoupon, method: 'POST', fields: { promoCode: operation.code } };
    }
}

/**
 * Direct Shopper Agent button actions use the same cart rules as storefront forms.
 * Resolve basket ownership and the current session from the server before invoking an action.
 */
export async function action(args: Route.ActionArgs): Promise<Response> {
    const startedAt = performance.now();
    const { request, context } = args;
    if (request.method !== 'POST') return loader();
    if (!isSameOrigin(request)) {
        getLogger(context).warn('Auth audit', {
            category: 'auth-audit',
            actor: 'unverified-requester',
            action: 'shopper-agent-direct-cart',
            target: 'shopper-basket',
            timestamp: new Date().toISOString(),
            outcome: 'denied',
            reason: 'cross-origin',
        });
        return failure('Invalid cart request origin.', 403);
    }
    const config = resolveShopperAgentConfig(getConfig(context));
    if (!isCimulateEnabled(config?.enabled)) {
        return failure('Direct cart is disabled.', 404);
    }
    if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return failure('Invalid cart request.', 400);
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const cartAction = parseCartAction(body);
    if (!body || !cartAction) return failure('Invalid cart action.', 400);

    if (cartAction.action !== 'get' && !isDirectCartTransport(config?.cc_cartTransport)) {
        return failure('Direct cart is disabled.', 404);
    }

    const site = context.get(siteContext);
    const auth = getAuth(context);
    if (!site || !auth.customerId || !auth.accessToken || context.get(uncertainBasketHandoffContext)) {
        return failure(CART_SESSION_CHANGED, 409);
    }
    const scope = JSON.stringify([site.site.id, site.locale.id, site.currency]);
    if (body.scope !== scope) return failure(CART_SESSION_CHANGED, 409);
    const shopperKey = (scopeKey: string) =>
        createHash('sha256')
            .update(JSON.stringify([scopeKey, auth.userType, auth.customerId, auth.usid, auth.authGeneration]))
            .digest('hex');
    const session = shopperKey(scope);
    if (cartAction.action !== 'get' && body.session !== session) return failure(CART_SESSION_CHANGED, 409);
    context.set(deferBasketCookieContext, true);

    const remainingMs = typeof body.remainingMs === 'number' ? body.remainingMs : CART_TIMEOUT_MS;
    const deadline = startedAt + Math.min(remainingMs, CART_TIMEOUT_MS);
    const expired = () => request.signal.aborted || performance.now() >= deadline;
    let expiredBeforeWrite = false;
    let sentWrite = false;
    if (cartAction.action !== 'get') {
        // Storefront actions can await stock or session checks between the basket read and their SCAPI write.
        getScapiMiddlewareRegistry(context).register('shopper-agent-cart-deadline', {
            clients: ['shopperBasketsV2'],
            factory: () => ({
                onRequest({ request: apiRequest }) {
                    if (apiRequest.method === 'GET' || apiRequest.method === 'HEAD') return;
                    if (expired()) {
                        expiredBeforeWrite = !sentWrite;
                        throw new Error(CART_UNAVAILABLE);
                    }
                    sentWrite = true;
                },
            }),
        });
    }

    let mutationStarted = false;
    let status = 200;
    let errorMessage: string | undefined;
    try {
        const clients = createApiClients(context);
        const read = async (basketId: string) => {
            const { data: basket } = await clients.shopperBasketsV2.getBasket({
                params: { path: { basketId }, query: { expand: ['approaching_discounts'] } },
            });
            if (basket.basketId !== basketId || basket.temporaryBasket) throw new Error('Active basket unavailable');
            return basket;
        };

        const snapshotId = getBasketSnapshot(context)?.basketId;
        const { data } = await clients.shopperCustomers.getCustomerBaskets({
            params: { path: { customerId: auth.customerId } },
        });
        const baskets = (data.baskets ?? []).filter((entry) => entry.basketId && !entry.temporaryBasket);
        const basketId = (baskets.find((entry) => entry.basketId === snapshotId) ?? baskets[0])?.basketId;
        let basket = basketId ? await read(basketId) : null;

        const code = cartAction.action === 'coupon' ? normalizeCouponCode(cartAction.code) : undefined;
        const priorCouponIds = code ? new Set(basket?.couponItems?.map((item) => item.couponItemId)) : undefined;
        const priorCoupon = code && basket?.couponItems?.find((item) => normalizeCouponCode(item.code) === code);
        if (priorCoupon && cartAction.action === 'coupon') {
            const applied = isCouponApplied(priorCoupon);
            status = applied ? 409 : 400;
            errorMessage = getTranslation(context).t(
                applied ? 'cart:promoCode.errors.alreadyApplied' : 'cart:promoCode.errors.invalidCode',
                { code: cartAction.code }
            );
        } else if (cartAction.action !== 'get') {
            if (cartAction.action !== 'add' && !basket?.basketId) return failure('Your basket is empty.', 409);
            if (
                (cartAction.action === 'quantity' || cartAction.action === 'remove') &&
                !basket?.productItems?.some(
                    (item) => item.itemId === cartAction.itemId && item.productId === cartAction.productId
                )
            ) {
                return failure('This item changed. Open View Cart to refresh it.', 409);
            }

            if (expired()) return failure(CART_UNAVAILABLE, 408);
            mutationStarted = true;
            if (!basket) {
                basket = await clients.basket.getOrCreateBasket({ params: {}, body: { currency: site.currency } });
                if (!basket.basketId || basket.temporaryBasket) throw new Error('Active basket unavailable');
            } else if (basket.basketId && site.currency && basket.currency !== site.currency) {
                // The regular cart action hydrator normally brings the basket into the selected currency.
                // Do it here before seeding the verified basket, and only as part of an edit.
                ({ data: basket } = await clients.shopperBasketsV2.updateBasket({
                    params: { path: { basketId: basket.basketId } },
                    body: { currency: site.currency },
                }));
            }
            // Seed the action with the verified basket so it uses the same line and fulfillment rules
            // as a storefront submission without letting a missing basket create during a read.
            updateBasketResource(context, basket);
            const { run, method, fields } = mutationInput(cartAction);
            const formData = new FormData();
            for (const [key, value] of Object.entries(fields)) {
                if (value !== undefined) formData.set(key, value);
            }
            const result = await run({ ...args, request: new Request(request.url, { method, body: formData }) });
            if (expiredBeforeWrite) return failure(CART_UNAVAILABLE, 408);
            if (!result.data.success) {
                status = result.init?.status ?? 500;
                if (status >= 500 || status === 408 || status === 429) {
                    return failure(CART_CHECK_REQUIRED, 503);
                }
                errorMessage = result.data.error?.message ?? 'The cart change could not be applied.';
            }
            const updatedId = result.data.basket?.basketId ?? basket.basketId;
            if (!updatedId) throw new Error('Cart action returned no basket');
            basket = await read(updatedId);
            if (!errorMessage && cartAction.action === 'coupon') {
                const added = basket.couponItems?.find(
                    (item) => normalizeCouponCode(item.code) === code && !priorCouponIds?.has(item.couponItemId)
                );
                if (!added || !isCouponApplied(added)) {
                    status = 400;
                    errorMessage = getTranslation(context).t('cart:promoCode.errors.invalidCode', {
                        code: cartAction.code,
                    });
                }
            }
        }

        if (basket) updateBasketResource(context, basket);
        else if (snapshotId) destroyBasket(context);

        const cart = mapBasketToWidgetCart(basket, buildUrlFromContext(routes.checkout, context));
        // Writes are bound to the full scope. The same shopper can still own this cart in another locale or currency.
        const state = { session, recoveryKey: shopperKey(site.site.id), basket, cart };
        return errorMessage
            ? response({ ok: false, error: errorMessage, state }, status)
            : response({ ok: true, state });
    } catch (error) {
        getLogger(context).warn('Shopper Agent direct cart request failed', { action: cartAction.action, error });
        if (expiredBeforeWrite) return failure(CART_UNAVAILABLE, 408);
        if (errorMessage) return failure(errorMessage, status);
        return mutationStarted
            ? failure(CART_CHECK_REQUIRED, 503)
            : response({ ok: false, error: CART_UNAVAILABLE, writeNotStarted: true }, 503);
    }
}
