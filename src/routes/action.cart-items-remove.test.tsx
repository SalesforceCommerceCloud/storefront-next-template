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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { action } from './action.cart-items-remove';
import { getBasket, updateBasketResource } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import { createActionArgs, expectStatus } from '@/lib/test-utils';
import { CommerceContextError } from '@/lib/auth/commerce-context.server';
import { ErrorCode } from '@/lib/error-codes';
import { resourceRoutes } from '@/route-paths';
import { stableHash } from '@/lib/stable-hash.server';

vi.mock('@/middlewares/basket.server');
vi.mock('@/lib/api-clients.server');
const logs = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => logs),
}));

const basket = {
    basketId: 'owned-basket',
    customerInfo: { customerId: 'shopper-private' },
    productItems: [
        { itemId: 'weight', productId: 'apples', quantity: 0.75 },
        {
            itemId: 'gift',
            productId: 'milk',
            quantity: 2,
            gift: true,
            giftMessage: 'Keep this message',
        },
        { itemId: 'bundle', bundledProductItems: [{ itemId: 'child' }] },
    ],
};
const updatedBasket = { ...basket, productItems: [basket.productItems[2]] };
const audit = {
    action: 'basket.bulk-remove',
    actor: stableHash('shopper-private'),
    target: stableHash('owned-basket'),
    timestamp: expect.any(String),
};
const clients = { shopperBasketsV2: { updateItemsInBasket: vi.fn() } };

function remove(ids: string[], method = 'POST', extra: Record<string, string> = {}) {
    const fields = new URLSearchParams(extra);
    for (const id of ids) fields.append('itemId', id);
    const request = new Request(`http://localhost${resourceRoutes.cartItemsRemove}`, {
        method,
        body: fields.toString(),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    return action(
        createActionArgs(request, {} as never, {
            pattern: resourceRoutes.cartItemsRemove,
        })
    );
}

describe('bulk removal action', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getBasket).mockResolvedValue({
            current: basket,
            snapshot: null,
        } as never);
        vi.mocked(createApiClients).mockReturnValue(clients as never);
        clients.shopperBasketsV2.updateItemsInBasket.mockResolvedValue({
            data: updatedBasket,
        });
    });

    test('logs rejected selection metadata without basket or line identifiers', async () => {
        const result = await remove(['foreign-private-line']);
        expectStatus(result, 400);
        expect(logs.warn).toHaveBeenCalledWith('CartItemsRemove: selection rejected', {
            ...audit,
            selectedCount: 1,
            outcome: 'rejected',
            code: ErrorCode.INVALID_INPUT,
        });
        const recorded = JSON.stringify(logs.warn.mock.calls);
        expect(recorded).not.toContain('foreign-private-line');
        expect(recorded).not.toContain('owned-basket');
        expect(clients.shopperBasketsV2.updateItemsInBasket).not.toHaveBeenCalled();
    });

    test('logs confirmed removal count without basket contents', async () => {
        const result = await remove(['weight', 'gift']);
        expect(result.data.success).toBe(true);
        expect(logs.info).toHaveBeenCalledWith('CartItemsRemove: selected lines removed', {
            ...audit,
            selectedCount: 2,
            outcome: 'succeeded',
        });
        const recorded = JSON.stringify(logs.info.mock.calls);
        for (const value of ['owned-basket', 'shopper-private', 'weight', 'gift', 'Keep this message']) {
            expect(recorded).not.toContain(value);
        }
    });

    test('does not invent an actor when basket customer information is missing', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: { ...basket, customerInfo: undefined },
            snapshot: null,
        } as never);
        const result = await remove(['weight', 'gift']);
        expect(result.data.success).toBe(true);
        expect(logs.info).toHaveBeenCalledWith('CartItemsRemove: selected lines removed', {
            ...audit,
            actor: null,
            selectedCount: 2,
            outcome: 'succeeded',
        });
    });

    test('logs unconfirmed removal without the unexpected basket identifier', async () => {
        clients.shopperBasketsV2.updateItemsInBasket.mockResolvedValue({
            data: { ...updatedBasket, basketId: 'unexpected-private-basket' },
        });
        const result = await remove(['weight', 'gift']);
        expectStatus(result, 409);
        expect(logs.warn).toHaveBeenCalledWith('CartItemsRemove: removal not confirmed', {
            ...audit,
            selectedCount: 2,
            outcome: 'unconfirmed',
            code: ErrorCode.CONFLICT,
        });
        expect(JSON.stringify(logs.warn.mock.calls)).not.toContain('unexpected-private-basket');
        expect(updateBasketResource).not.toHaveBeenCalled();
    });

    test('makes one multi-item quantity-zero PATCH using only the owned basket', async () => {
        const result = await remove(['weight', 'gift'], 'POST', {
            basketId: 'foreign-basket',
        });
        expect(result.data).toEqual({ success: true, basket: updatedBasket });
        expect(clients.shopperBasketsV2.updateItemsInBasket).toHaveBeenCalledExactlyOnceWith({
            params: { path: { basketId: 'owned-basket' } },
            body: [
                { itemId: 'weight', quantity: 0 },
                { itemId: 'gift', quantity: 0 },
            ],
        });
        expect(updateBasketResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), updatedBasket);
    });

    test.each([
        ['unchanged', basket],
        [
            'partially removed',
            {
                ...basket,
                productItems: [basket.productItems[0], basket.productItems[2]],
            },
        ],
        ['different basket', { ...updatedBasket, basketId: 'another-basket' }],
        ['missing basket identity', { productItems: [] }],
    ])('rejects a successful native response with %s result without publishing or retrying', async (_, resultBasket) => {
        clients.shopperBasketsV2.updateItemsInBasket.mockResolvedValue({
            data: resultBasket,
        });
        const result = await remove(['weight', 'gift']);
        expectStatus(result, 409);
        expect(result.data).toMatchObject({
            success: false,
            error: { code: 'CONFLICT' },
        });
        expect(clients.shopperBasketsV2.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).not.toHaveBeenCalled();
    });

    test('accepts native repricing and unselected line changes after confirming the removals', async () => {
        const repriced = {
            ...basket,
            productItems: [{ ...basket.productItems[2], price: 8 }],
            productTotal: 8,
            orderTotal: 12,
            shippingTotal: 4,
        };
        clients.shopperBasketsV2.updateItemsInBasket.mockResolvedValue({
            data: repriced,
        });
        const result = await remove(['weight', 'gift']);
        expect(result.data).toEqual({ success: true, basket: repriced });
        expect(updateBasketResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), repriced);
        expect(clients.shopperBasketsV2.updateItemsInBasket).toHaveBeenCalledTimes(1);
    });

    test('accepts the native empty basket when all selected lines were removed', async () => {
        const emptyBasket = { basketId: basket.basketId, orderTotal: 0 };
        clients.shopperBasketsV2.updateItemsInBasket.mockResolvedValue({
            data: emptyBasket,
        });
        const result = await remove(['weight', 'gift', 'bundle']);
        expect(result.data).toEqual({ success: true, basket: emptyBasket });
        expect(updateBasketResource).toHaveBeenCalledExactlyOnceWith(expect.anything(), emptyBasket);
    });

    test.each(
        [[], ['foreign'], ['weight', 'stale'], ['child'], ['weight', 'weight'], [' ']].map((ids) => ({ ids }))
    )('rejects invalid selections before writing $ids', async ({ ids }) => {
        const result = await remove(ids);
        expectStatus(result, 400);
        expect(result.data.success).toBe(false);
        expect(clients.shopperBasketsV2.updateItemsInBasket).not.toHaveBeenCalled();
        expect(updateBasketResource).not.toHaveBeenCalled();
    });

    test('rejects a different HTTP method before basket hydration', async () => {
        expectStatus(await remove(['weight'], 'PATCH'), 405);
        expect(getBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.updateItemsInBasket).not.toHaveBeenCalled();
    });

    test('rejects a missing basket', async () => {
        vi.mocked(getBasket).mockResolvedValue({
            current: null,
            snapshot: null,
        } as never);
        expectStatus(await remove(['weight']), 404);
        expect(clients.shopperBasketsV2.updateItemsInBasket).not.toHaveBeenCalled();
    });

    test('rejects an unreadable form body before any basket write', async () => {
        const request = new Request(`http://localhost${resourceRoutes.cartItemsRemove}`, {
            method: 'POST',
            body: 'not-form-data',
            headers: { 'Content-Type': 'application/json' },
        });
        const result = await action(
            createActionArgs(request, {} as never, {
                pattern: resourceRoutes.cartItemsRemove,
            })
        );
        expectStatus(result, 400);
        expect(result.data.success).toBe(false);
        expect(clients.shopperBasketsV2.updateItemsInBasket).not.toHaveBeenCalled();
    });

    test('returns the native context rejection without publishing or retrying a write', async () => {
        clients.shopperBasketsV2.updateItemsInBasket.mockRejectedValue(
            new CommerceContextError('STORE_CHANGE_CONFIRMATION_REQUIRED', 409)
        );
        const result = await remove(['weight']);
        expectStatus(result, 409);
        expect(result.data.success).toBe(false);
        expect(clients.shopperBasketsV2.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).not.toHaveBeenCalled();
    });

    test('does not invent a successful basket or retry after a failed response', async () => {
        clients.shopperBasketsV2.updateItemsInBasket.mockRejectedValue(new Error('Connection lost'));
        const result = await remove(['weight']);
        expectStatus(result, 500);
        expect(result.data.success).toBe(false);
        expect(logs.warn).toHaveBeenCalledWith('CartItemsRemove: removal outcome unconfirmed', {
            ...audit,
            selectedCount: 1,
            outcome: 'unconfirmed',
        });
        const recorded = JSON.stringify(logs.warn.mock.calls);
        expect(recorded).not.toContain('owned-basket');
        expect(recorded).not.toContain('weight');
        expect(clients.shopperBasketsV2.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(updateBasketResource).not.toHaveBeenCalled();
    });
});
