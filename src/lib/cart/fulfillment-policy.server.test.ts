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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import type { Middleware, ShopperBasketsV2 } from '@/scapi';
import { assertBasketFulfillmentPolicy, createFulfillmentPolicyGuard } from '@/lib/cart/fulfillment-policy.server';

const policy = vi.hoisted(() => ({ allowMixedFulfillment: undefined as boolean | undefined }));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: () => ({ pages: { cart: policy } }) }));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({ getTranslation: () => ({ t: (key: string) => key }) }));
const context = new RouterContextProvider();
const pickup: ShopperBasketsV2.schemas['Basket'] = {
    basketId: 'basket',
    shipments: [{ shipmentId: 'me' }, { shipmentId: 'collect', c_fromStoreId: 'A' }],
    productItems: [{ itemId: 'one', shipmentId: 'collect', productId: 'sku', quantity: 2 }],
};
const mixed: ShopperBasketsV2.schemas['Basket'] = {
    ...pickup,
    productItems: [...(pickup.productItems ?? []), { itemId: 'two', shipmentId: 'me', productId: 'sku2' }],
};
const read = vi.fn();
async function run(method: string, path: string, body?: unknown, client = 'shopperBasketsV2') {
    const middleware = createFulfillmentPolicyGuard(context, client, read);
    return middleware.onRequest?.({
        request: new Request(`https://example.com${path}`, {
            method,
            ...(body === undefined
                ? {}
                : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
        }),
    } as Parameters<NonNullable<Middleware['onRequest']>>[0]);
}

beforeEach(() => {
    vi.clearAllMocks();
    policy.allowMixedFulfillment = false;
    read.mockResolvedValue(pickup);
});
describe('fulfillment policy at native write boundaries', () => {
    it.each([undefined, true])('does not read or restrict anything when setting=%s', async (setting) => {
        policy.allowMixedFulfillment = setting;
        expect(await run('POST', '/baskets/basket/items', [{ productId: 'new' }])).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });
    it('rejects a delivery add to a pickup basket before the write', async () => {
        const result = await run('POST', '/baskets/basket/items', [{ productId: 'new', shipmentId: 'me' }]);
        expect(result).toBeInstanceOf(Response);
        expect((result as Response).status).toBe(409);
        expect(await (result as Response).json()).toMatchObject({ code: 'MIXED_FULFILLMENT_RESTRICTED' });
        expect(pickup.productItems).toHaveLength(1);
    });
    it('supports pickup additions and default-shipment pickup without a shipmentId', async () => {
        expect(await run('POST', '/baskets/basket/items', [{ shipmentId: 'collect' }])).toBeUndefined();
        read.mockResolvedValue({
            ...pickup,
            shipments: [{ shipmentId: 'me', c_fromStoreId: 'A' }],
            productItems: [{ shipmentId: 'me' }],
        });
        expect(await run('POST', '/baskets/basket/items', [{ productId: 'new' }])).toBeUndefined();
    });
    it('rejects pickup additions to a delivery basket and batches introducing both modes', async () => {
        read.mockResolvedValue({ ...pickup, productItems: [{ itemId: 'one', shipmentId: 'me' }] });
        expect(((await run('POST', '/baskets/basket/items', [{ shipmentId: 'collect' }])) as Response).status).toBe(
            409
        );
        read.mockResolvedValue({ ...pickup, productItems: [] });
        expect(
            (
                (await run('POST', '/baskets/basket/items', [
                    { shipmentId: 'collect' },
                    { shipmentId: 'me' },
                ])) as Response
            ).status
        ).toBe(409);
    });
    it('rejects per-line and bulk moves that would introduce a mix', async () => {
        read.mockResolvedValue({
            ...pickup,
            productItems: [...(pickup.productItems ?? []), { itemId: 'two', shipmentId: 'collect' }],
        });
        expect(((await run('PATCH', '/baskets/basket/items/one', { shipmentId: 'me' })) as Response).status).toBe(409);
        expect(
            ((await run('PATCH', '/baskets/basket/items', [{ itemId: 'one', shipmentId: 'me' }])) as Response).status
        ).toBe(409);
        expect(
            await run('PATCH', '/baskets/basket/items', [
                { itemId: 'one', shipmentId: 'me' },
                { itemId: 'two', shipmentId: 'me' },
            ])
        ).toBeUndefined();
    });
    it('allows a complete purchased batch before native gift reconciliation, keeping checkout guarded', async () => {
        const gifted = {
            ...pickup,
            productItems: [
                ...(pickup.productItems ?? []),
                { itemId: 'paid-two', shipmentId: 'collect', productId: 'sku2', quantity: 1 },
                {
                    itemId: 'gift',
                    shipmentId: 'collect',
                    productId: 'gift-sku',
                    quantity: 1,
                    bonusProductLineItem: true,
                },
            ],
        };
        read.mockResolvedValue(gifted);
        const complete = [
            { itemId: 'one', shipmentId: 'me' },
            { itemId: 'paid-two', shipmentId: 'me' },
        ];
        expect(await run('PATCH', '/baskets/basket/items', complete)).toBeUndefined();
        expect(((await run('PATCH', '/baskets/basket/items', complete.slice(0, 1))) as Response).status).toBe(409);
        expect(((await run('PATCH', '/baskets/basket/items/one', { shipmentId: 'me' })) as Response).status).toBe(409);
        read.mockResolvedValue({
            ...gifted,
            productItems: gifted.productItems.map((item) =>
                item.bonusProductLineItem ? item : { ...item, shipmentId: 'me' }
            ),
        });
        expect(((await run('POST', '/orders', { basketId: 'basket' }, 'shopperOrders')) as Response).status).toBe(409);
        expect(((await run('POST', '/baskets/basket/payment-instruments', {})) as Response).status).toBe(409);
    });
    it('allows changing the only line and repairing an already mixed basket', async () => {
        expect(await run('PATCH', '/baskets/basket/items/one', { shipmentId: 'me' })).toBeUndefined();
        read.mockResolvedValue(mixed);
        expect(await run('PATCH', '/baskets/basket/items/two', { shipmentId: 'collect' })).toBeUndefined();
        expect(await run('DELETE', '/baskets/basket/items/two')).toBeUndefined();
        expect(await run('PATCH', '/baskets/basket/items/one', { quantity: 1 })).toBeUndefined();
    });
    it.each([
        ['POST', '/baskets/basket/payment-instruments', {}, 'shopperBasketsV2'],
        ['PATCH', '/baskets/basket/payment-instruments/payment', {}, 'shopperBasketsV2'],
        ['POST', '/orders', { basketId: 'basket' }, 'shopperOrders'],
    ])('blocks legacy/merged mixed basket before %s %s', async (method, path, body, client) => {
        read.mockResolvedValue(mixed);
        const result = await run(method as string, path as string, body, client as string);
        expect((result as Response).status).toBe(409);
        expect(read).toHaveBeenCalledWith('basket', expect.any(AbortSignal));
    });
    it('does not write when the preflight read fails', async () => {
        read.mockRejectedValue(new Error('offline'));
        await expect(run('POST', '/orders', { basketId: 'basket' }, 'shopperOrders')).rejects.toThrow('offline');
    });
    it('blocks checkout for an existing mixed basket while allowing pickup-only checkout', () => {
        expect(() => assertBasketFulfillmentPolicy(context, pickup)).not.toThrow();
        let response: unknown;
        try {
            assertBasketFulfillmentPolicy(context, mixed);
        } catch (error) {
            response = error;
        }
        expect((response as Response).status).toBe(409);
    });
    it('does not interfere with sequential whole-basket shipment changes or payment removal', async () => {
        expect(await run('PATCH', '/baskets/basket/shipments/me', { c_fromStoreId: 'A' })).toBeUndefined();
        expect(await run('DELETE', '/baskets/basket/payment-instruments/pay')).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });
});
