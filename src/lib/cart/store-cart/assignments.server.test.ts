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
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { stableHash } from '@/lib/stable-hash.server';
import { type ShopperBasketsV2, type Clients } from '@/scapi';
import { applyBasketAssignments, reconcileBasketBonusAssignments } from '@/lib/cart/store-cart/assignments.server';
function requireValue<T>(value: T | undefined | null): T {
    if (value === undefined || value === null) throw new Error('Required native fixture or plan value missing');
    return value;
}
type Basket = ShopperBasketsV2.schemas['Basket'];
function fixture(count = 1) {
    let basket: Basket = {
        basketId: 'owned',
        currency: 'GBP',
        customerInfo: { customerId: 'shopper', email: 'fixture@example.test' },
        billingAddress: { address1: 'Separate billing' },
        couponItems: [{ couponItemId: 'coupon', code: 'SAVE', valid: true }],
        shipments: [
            { shipmentId: 'me' },
            {
                shipmentId: 'pickup',
                c_fromStoreId: 'A',
                shippingAddress: { address1: 'Store A' },
                shippingMethod: { id: 'pickup' },
            },
        ],
        productItems: Array.from({ length: count }, (_, i) => ({
            itemId: `item-${i}`,
            productId: `sku-${i % 2}`,
            quantity: 1,
            shipmentId: 'pickup',
            inventoryId: 'stock-A',
            optionItems: [{ optionId: 'pack', optionValueId: String(i) }],
        })),
    };
    const before = structuredClone(basket);
    const api = {
        createShipmentForBasket: vi.fn(({ body }) =>
            Promise.resolve().then(() => {
                requireValue(basket.shipments).push(structuredClone(body));
                return { data: structuredClone(basket) };
            })
        ),
        updateShipmentForBasket: vi.fn(({ params, body }) =>
            Promise.resolve().then(() => {
                Object.assign(
                    requireValue(requireValue(basket.shipments).find((s) => s.shipmentId === params.path.shipmentId)),
                    body
                );
                return { data: structuredClone(basket) };
            })
        ),
        updateShippingAddressForShipment: vi.fn(({ params, body }) =>
            Promise.resolve().then(() => {
                requireValue(
                    requireValue(basket.shipments).find((s) => s.shipmentId === params.path.shipmentId)
                ).shippingAddress = structuredClone(body);
                return { data: structuredClone(basket) };
            })
        ),
        getShippingMethodsForShipment: vi.fn(() =>
            Promise.resolve().then(() => ({
                data: { applicableShippingMethods: [{ id: 'delivery' }, { id: 'pickup' }] },
            }))
        ),
        updateShippingMethodForShipment: vi.fn(({ params, body }) =>
            Promise.resolve().then(() => {
                requireValue(
                    requireValue(basket.shipments).find((s) => s.shipmentId === params.path.shipmentId)
                ).shippingMethod = structuredClone(body);
                return { data: structuredClone(basket) };
            })
        ),
        updateItemsInBasket: vi.fn(({ body }) =>
            Promise.resolve().then(() => {
                for (const change of body)
                    Object.assign(
                        requireValue(requireValue(basket.productItems).find((p) => p.itemId === change.itemId)),
                        change
                    );
                return { data: structuredClone(basket) };
            })
        ),
        removeShipmentFromBasket: vi.fn(({ params }) =>
            Promise.resolve().then(() => {
                basket.shipments = requireValue(basket.shipments).filter(
                    (s) => s.shipmentId !== params.path.shipmentId
                );
                return { data: structuredClone(basket) };
            })
        ),
        updateBasket: vi.fn(() =>
            Promise.resolve().then(() => {
                basket.orderTotal = 23;
                return { data: structuredClone(basket) };
            })
        ),
    };
    const readBasket = vi.fn(() => Promise.resolve().then(() => structuredClone(basket)));
    return {
        before,
        api,
        readBasket,
        get: () => basket,
        set: (b: Basket) => {
            basket = b;
        },
        run: (extra = {}) =>
            applyBasketAssignments({
                clients: { shopperBasketsV2: api } as unknown as Pick<Clients, 'shopperBasketsV2'>,
                basket: before,
                readBasket,
                destinations: [{ shipmentId: 'me', shippingMethodId: 'delivery' }],
                assignments: requireValue(before.productItems).map((p) => ({
                    itemId: requireValue(p.itemId),
                    productId: requireValue(p.productId),
                    quantity: requireValue(p.quantity),
                    shipmentId: 'me',
                })),
                ...extra,
            }),
    };
}
describe('native batch fulfillment assignments', () => {
    it('moves native bundle roots while preserving nested child identities and inherited assignment fields', async () => {
        const f = fixture();
        requireValue(f.before.productItems)[0].bundledProductItems = [
            {
                itemId: 'child',
                productId: 'child-sku',
                quantity: 2,
                shipmentId: 'pickup',
                inventoryId: 'stock-A',
                optionItems: [{ optionId: 'size', optionValueId: 'large' }],
                bundledProductItems: [{ itemId: 'grandchild', productId: 'child-sku', quantity: 3, c_pack: 'case' }],
            },
        ];
        f.set(structuredClone(f.before));
        f.api.updateItemsInBasket.mockImplementationOnce(({ body }) =>
            Promise.resolve().then(() => {
                Object.assign(requireValue(f.get().productItems)[0], body[0]);
                const child = requireValue(requireValue(f.get().productItems)[0].bundledProductItems)[0];
                child.shipmentId = 'me';
                child.inventoryId = 'stock-B';
                child.price = 2.5;
                return { data: structuredClone(f.get()) };
            })
        );
        const result = await f.run({
            assignments: [
                { itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'me', inventoryId: 'stock-B' },
            ],
        });
        expect(f.api.updateItemsInBasket).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                body: [{ itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'me', inventoryId: 'stock-B' }],
            })
        );
        expect(result.basket.productItems?.[0].bundledProductItems?.[0]).toMatchObject({
            itemId: 'child',
            productId: 'child-sku',
            quantity: 2,
            shipmentId: 'me',
            inventoryId: 'stock-B',
            optionItems: [{ optionId: 'size', optionValueId: 'large' }],
            bundledProductItems: [{ itemId: 'grandchild', productId: 'child-sku', quantity: 3, c_pack: 'case' }],
        });
    });
    it.each(['quantity', 'options', 'inventory', 'unmoved'])('rejects a bundle child %s conflict', async (conflict) => {
        const f = fixture();
        requireValue(f.before.productItems)[0].bundledProductItems = [
            {
                itemId: 'child',
                productId: 'child-sku',
                quantity: 2,
                inventoryId: 'stock-A',
                shipmentId: 'pickup',
            },
        ];
        f.set(structuredClone(f.before));
        f.api.updateItemsInBasket.mockImplementationOnce(({ body }) =>
            Promise.resolve().then(() => {
                Object.assign(requireValue(f.get().productItems)[0], body[0]);
                const child = requireValue(requireValue(f.get().productItems)[0].bundledProductItems)[0];
                child.shipmentId = conflict === 'unmoved' ? 'pickup' : 'me';
                child.inventoryId = conflict === 'inventory' ? 'unexpected-stock' : 'stock-B';
                if (conflict === 'quantity') child.quantity = 4;
                if (conflict === 'options') child.optionItems = [{ optionId: 'pack', optionValueId: 'another' }];
                return { data: structuredClone(f.get()) };
            })
        );
        await expect(
            f.run({
                assignments: [
                    { itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'me', inventoryId: 'stock-B' },
                ],
            })
        ).rejects.toHaveProperty('code', conflict === 'unmoved' ? 'STORE_CART_UNVERIFIED' : 'STORE_CART_STALE');
        expect(f.api.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(f.api.updateBasket).not.toHaveBeenCalled();
    });
    it('allows native materialization of a bundle child inherited inventory without changing its pool', async () => {
        const f = fixture();
        requireValue(f.before.productItems)[0].bundledProductItems = [
            { itemId: 'child', productId: 'child-sku', quantity: 2 },
        ];
        f.set(structuredClone(f.before));
        f.api.updateItemsInBasket.mockImplementationOnce(({ body }) =>
            Promise.resolve().then(() => {
                Object.assign(requireValue(f.get().productItems)[0], body[0]);
                const child = requireValue(requireValue(f.get().productItems)[0].bundledProductItems)[0];
                child.shipmentId = 'me';
                child.inventoryId = 'stock-A';
                throw Error('lost committed native response');
            })
        );
        const result = await f.run();
        expect(result.calculation).toBe('verified');
        expect(f.api.updateItemsInBasket).toHaveBeenCalledTimes(1);
    });
    it.each([
        1, 30, 80,
    ])('moves %i existing lines with one native batch and no source-address copying', async (count) => {
        const f = fixture(count);
        const result = await f.run();
        expect(result.calculation).toBe('verified');
        expect(f.api.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(result.basket.productItems).toEqual(
            requireValue(f.before.productItems).map((p) => ({ ...p, shipmentId: 'me' }))
        );
        expect(
            requireValue(requireValue(result.basket.shipments).find((s) => s.shipmentId === 'me')).shippingAddress
        ).toBeUndefined();
        expect(result.basket.billingAddress).toEqual(f.before.billingAddress);
        expect(result.basket.couponItems).toEqual(f.before.couponItems);
    });
    it('preserves identity through A pickup to delivery to B pickup without address inheritance', async () => {
        const f = fixture();
        const delivered = await f.run();
        const result = await applyBasketAssignments({
            clients: { shopperBasketsV2: f.api } as unknown as Pick<Clients, 'shopperBasketsV2'>,
            basket: delivered.basket,
            readBasket: f.readBasket,
            destinations: [
                {
                    shipmentId: 'pickup',
                    attributes: { c_fromStoreId: 'B' },
                    shippingAddress: { address1: 'Store B' },
                    shippingMethodId: 'pickup',
                },
            ],
            assignments: [
                { itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'pickup', inventoryId: 'stock-B' },
            ],
        });
        expect(result.basket.productItems?.[0]).toEqual({
            ...f.before.productItems?.[0],
            shipmentId: 'pickup',
            inventoryId: 'stock-B',
        });
        expect(result.basket.shipments?.find((s) => s.shipmentId === 'pickup')).toMatchObject({
            c_fromStoreId: 'B',
            shippingAddress: { address1: 'Store B' },
            shippingMethod: { id: 'pickup' },
        });
        expect(result.basket.shipments?.find((s) => s.shipmentId === 'me')?.shippingAddress).toBeUndefined();
    });
    it('keeps a source group containing a gift certificate', async () => {
        const f = fixture();
        f.before.giftCertificateItems = [
            { giftCertificateItemId: 'gift', amount: 10, shipmentId: 'pickup', recipientEmail: 'gift@example.test' },
        ];
        f.set(structuredClone(f.before));
        await f.run({ removeEmptyShipmentIds: ['pickup'] });
        expect(f.api.removeShipmentFromBasket).not.toHaveBeenCalled();
    });
    it('rejects cancellation before any native reads or writes', async () => {
        const f = fixture(),
            controller = new AbortController();
        controller.abort();
        await expect(f.run({ signal: controller.signal })).rejects.toThrow();
        expect(f.readBasket).not.toHaveBeenCalled();
        expect(f.api.updateItemsInBasket).not.toHaveBeenCalled();
    });
    it('does not repeat a rejected batch when readback shows no commit', async () => {
        const f = fixture();
        f.api.updateItemsInBasket.mockRejectedValueOnce(Error('native rejected'));
        await expect(f.run()).rejects.toThrow('native rejected');
        expect(f.api.updateItemsInBasket).toHaveBeenCalledTimes(1);
        expect(f.api.updateBasket).not.toHaveBeenCalled();
    });
    it('creates an addressless destination and inspects a lost create response without replay', async () => {
        const f = fixture();
        const create = requireValue(f.api.createShipmentForBasket.getMockImplementation());
        f.api.createShipmentForBasket.mockImplementationOnce(async (args) => {
            await create(args);
            throw Error('lost response');
        });
        const result = await f.run({
            destinations: [{ shipmentId: 'new-delivery', create: true }],
            assignments: [{ itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'new-delivery' }],
        });
        expect(result.basket.shipments).toContainEqual({ shipmentId: 'new-delivery' });
        expect(f.api.createShipmentForBasket).toHaveBeenCalledTimes(1);
    });
    it('inspects a committed batch after a lost response', async () => {
        const f = fixture();
        const update = requireValue(f.api.updateItemsInBasket.getMockImplementation());
        f.api.updateItemsInBasket.mockImplementationOnce(async (args) => {
            await update(args);
            throw Error('lost response');
        });
        await expect(f.run()).resolves.toHaveProperty('calculation', 'verified');
        expect(f.api.updateItemsInBasket).toHaveBeenCalledTimes(1);
    });
    it('does not attest calculation from GET after losing its response', async () => {
        const f = fixture();
        f.api.updateBasket.mockImplementationOnce(() =>
            Promise.resolve().then(() => {
                f.get().orderTotal = 23;
                throw Error('calculation response lost');
            })
        );
        await expect(f.run()).rejects.toThrow('calculation response lost');
        expect(f.readBasket.mock.calls.length).toBeGreaterThan(2);
    });
    it('rejects a planned destination reverting to its original attributes during calculation', async () => {
        const f = fixture();
        f.api.updateBasket.mockImplementationOnce(() =>
            Promise.resolve().then(() => {
                requireValue(requireValue(f.get().shipments).find((s) => s.shipmentId === 'pickup')).c_fromStoreId =
                    'A';
                return { data: structuredClone(f.get()) };
            })
        );
        await expect(
            f.run({
                destinations: [{ shipmentId: 'pickup', attributes: { c_fromStoreId: 'B' } }],
                assignments: [{ itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'pickup' }],
            })
        ).rejects.toHaveProperty('code', 'STORE_CART_STALE');
    });
    it('rejects conflicting quantity/option edits observed before writes', async () => {
        const f = fixture();
        requireValue(f.get().productItems)[0].quantity = 2;
        await expect(f.run()).rejects.toHaveProperty('code', 'STORE_CART_STALE');
        expect(f.api.updateItemsInBasket).not.toHaveBeenCalled();
        expect(f.api.updateShippingMethodForShipment).not.toHaveBeenCalled();
    });
    it('rejects unplanned shipment changes instead of masking all destination data', async () => {
        const f = fixture();
        requireValue(f.get().shipments)[0].shippingAddress = { address1: 'Another writer' };
        await expect(f.run()).rejects.toHaveProperty('code', 'STORE_CART_STALE');
        expect(f.api.updateItemsInBasket).not.toHaveBeenCalled();
    });
    it('rejects unplanned basket custom attribute changes before writing', async () => {
        const f = fixture();
        f.get().c_deliveryInstructions = 'Another writer';
        await expect(f.run()).rejects.toHaveProperty('code', 'STORE_CART_STALE');
        expect(f.api.updateItemsInBasket).not.toHaveBeenCalled();
    });
    it.each([
        'address1',
        'address2',
        'city',
        'companyName',
        'countryCode',
        'firstName',
        'jobTitle',
        'lastName',
        'phone',
        'postBox',
        'postalCode',
        'salutation',
        'secondName',
        'stateCode',
        'suffix',
        'suite',
        'title',
    ] as const)('replaces and explicitly clears native address %s', async (field) => {
        const f = fixture();
        requireValue(f.before.shipments)[0].shippingAddress = { [field]: 'OLD' };
        f.set(structuredClone(f.before));
        const plan = { destinations: [{ shipmentId: 'me', shippingAddress: { [field]: 'NEW' } }], assignments: [] };
        const updated = await f.run(plan);
        expect(f.api.updateShippingAddressForShipment).toHaveBeenCalledTimes(1);
        expect(updated.basket.shipments?.[0].shippingAddress?.[field]).toBe('NEW');

        await applyBasketAssignments({
            clients: { shopperBasketsV2: f.api } as unknown as Pick<Clients, 'shopperBasketsV2'>,
            basket: updated.basket,
            readBasket: f.readBasket,
            destinations: [{ shipmentId: 'me', shippingAddress: {} }],
            assignments: [],
        });
        expect(f.api.updateShippingAddressForShipment).toHaveBeenCalledTimes(2);
        expect(f.get().shipments?.[0].shippingAddress?.[field]).toBeUndefined();
    });

    it.each([
        'postBox',
        'jobTitle',
    ] as const)('rejects a native address write that does not apply %s', async (field) => {
        const f = fixture();
        requireValue(f.before.shipments)[0].shippingAddress = { [field]: 'OLD' };
        f.set(structuredClone(f.before));
        f.api.updateShippingAddressForShipment.mockImplementationOnce(() =>
            Promise.resolve({ data: structuredClone(f.get()) })
        );
        await expect(
            f.run({ destinations: [{ shipmentId: 'me', shippingAddress: { [field]: 'NEW' } }], assignments: [] })
        ).rejects.toHaveProperty('code', 'STORE_CART_UNVERIFIED');
        expect(f.api.updateShippingAddressForShipment).toHaveBeenCalledTimes(1);
    });

    it('ignores native address IDs and derived full names when comparing writable fields', async () => {
        const f = fixture();
        requireValue(f.before.shipments)[0].shippingAddress = {
            id: 'native-id',
            firstName: 'Ada',
            lastName: 'Lovelace',
            fullName: 'Ada Lovelace',
        };
        f.set(structuredClone(f.before));
        await f.run({
            destinations: [{ shipmentId: 'me', shippingAddress: { firstName: 'Ada', lastName: 'Lovelace' } }],
            assignments: [],
        });
        expect(f.api.updateShippingAddressForShipment).not.toHaveBeenCalled();
    });

    it('explicit empty address clears instead of matching the old address vacuously', async () => {
        const f = fixture();
        const result = await f.run({
            destinations: [
                {
                    shipmentId: 'pickup',
                    shippingAddress: {},
                    attributes: { c_fromStoreId: null },
                    shippingMethodId: 'delivery',
                },
            ],
            assignments: [
                { itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'pickup', inventoryId: 'stock-B' },
            ],
        });
        expect(f.api.updateShippingAddressForShipment).toHaveBeenCalledTimes(1);
        expect(
            requireValue(requireValue(result.basket.shipments).find((s) => s.shipmentId === 'pickup')).shippingAddress
        ).toEqual({});
        expect(f.api.updateShippingAddressForShipment.mock.calls[0][0].params.query).toEqual({ useAsBilling: false });
    });
    it('does not remove a source shipment containing a bonus or gift certificate', async () => {
        const f = fixture();
        requireValue(f.before.productItems).push({
            itemId: 'bonus',
            productId: 'gift',
            quantity: 1,
            shipmentId: 'pickup',
            bonusProductLineItem: true,
        });
        f.set(structuredClone(f.before));
        await f.run({
            assignments: [{ itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'me' }],
            removeEmptyShipmentIds: ['pickup'],
        });
        expect(f.api.removeShipmentFromBasket).not.toHaveBeenCalled();
    });
    it('cleans an empty non-default source only after all moves', async () => {
        const f = fixture();
        const result = await f.run({ removeEmptyShipmentIds: ['pickup'] });
        expect(requireValue(result.basket.shipments).some((s) => s.shipmentId === 'pickup')).toBe(false);
        expect(f.api.removeShipmentFromBasket).toHaveBeenCalledTimes(1);
    });
    it('rejects bad scope, quantity changes and default shipment removal before writes', async () => {
        for (const extra of [
            { assignments: [{ itemId: 'foreign', productId: 'sku-0', quantity: 1, shipmentId: 'me' }] },
            { assignments: [{ itemId: 'item-0', productId: 'sku-0', quantity: 2, shipmentId: 'me' }] },
            { removeEmptyShipmentIds: ['me'] },
        ]) {
            const f = fixture();
            await expect(f.run(extra)).rejects.toHaveProperty('code', 'STORE_CART_UNVERIFIED');
            expect(f.api.updateItemsInBasket).not.toHaveBeenCalled();
        }
    });
});

function bonusFixture(stockLevel = 20) {
    const f = fixture();
    f.get().productItems?.push({
        itemId: 'gift',
        productId: 'gift-sku',
        quantity: 1,
        bonusProductLineItem: true,
        bonusDiscountLineItemId: 'entitlement',
        inventoryId: 'stock-A',
        shipmentId: 'me',
    });
    f.get().bonusDiscountLineItems = [{ id: 'entitlement', promotionId: 'gift-promotion', maxBonusItems: 1 }];
    const update = vi.fn(
        ({
            params,
            body,
        }: {
            params: { path: { itemId: string } };
            body: Partial<NonNullable<Basket['productItems']>[number]>;
        }) => {
            Object.assign(requireValue(f.get().productItems?.find((line) => line.itemId === params.path.itemId)), body);
            return Promise.resolve({ data: structuredClone(f.get()) });
        }
    );
    const availability = vi.fn(({ params }: { params: { query: { productIds: string[] } } }) =>
        Promise.resolve({
            data: {
                data: params.query.productIds.map((id) => ({
                    id,
                    inventories: [
                        {
                            id: 'stock-B',
                            orderable: stockLevel > 0,
                            stockLevel: id === 'gift-sku' ? stockLevel : 100,
                            ats: id === 'gift-sku' ? stockLevel : 100,
                        },
                    ],
                })),
            },
        })
    );
    return {
        ...f,
        update,
        availability,
        runBonus: (extra = {}) =>
            reconcileBasketBonusAssignments({
                clients: {
                    shopperBasketsV2: { ...f.api, updateItemInBasket: update },
                    shopperAvailability: { getAvailability: availability },
                } as unknown as Pick<Clients, 'shopperBasketsV2' | 'shopperAvailability'>,
                basket: structuredClone(f.get()),
                readBasket: f.readBasket,
                destination: { shipmentId: 'pickup', inventoryId: 'stock-B' },
                ...extra,
            }),
    };
}
describe('native bonus assignment after Commerce calculation', () => {
    it('limits legacy reconciliation to source gifts and preserves another recipient and site inventory demand', async () => {
        const f = bonusFixture(2);
        const gift = requireValue(f.get().productItems?.find((line) => line.itemId === 'gift'));
        gift.shipmentId = 'pickup';
        Object.assign(requireValue(f.get().productItems)[0], { productId: 'gift-sku', inventoryId: 'stock-B' });
        const unrelated = [
            { itemId: 'site-item', productId: 'gift-sku', quantity: 100, shipmentId: 'me' },
            {
                itemId: 'other-gift',
                productId: 'gift-sku',
                quantity: 1,
                shipmentId: 'me',
                inventoryId: 'stock-C',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'other-entitlement',
            },
        ];
        f.get().productItems?.push(...structuredClone(unrelated));
        f.get().bonusDiscountLineItems?.push({ id: 'other-entitlement', maxBonusItems: 1 });
        const otherRecipient = structuredClone(f.get().shipments?.[0]);
        const result = await f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true });
        expect(f.update).toHaveBeenCalledTimes(1);
        expect(f.update.mock.calls[0][0].params.path.itemId).toBe('gift');
        expect(
            result.basket.productItems?.filter((line) => unrelated.some((item) => item.itemId === line.itemId))
        ).toEqual(unrelated);
        expect(result.basket.shipments?.[0]).toEqual(otherRecipient);
        expect(result.basket.productItems?.find((line) => line.itemId === 'gift')).toMatchObject({
            inventoryId: 'stock-B',
            shipmentId: 'pickup',
            bonusDiscountLineItemId: 'entitlement',
        });
    });

    it.each([
        'paid',
        'gift',
        'nested',
    ] as const)('budgets existing target %s demand before moving scoped gifts', async (kind) => {
        const f = bonusFixture(2);
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'pickup';
        f.get().productItems?.push(
            kind === 'nested'
                ? {
                      itemId: 'bundle',
                      productId: 'bundle-sku',
                      quantity: 1,
                      shipmentId: 'me',
                      inventoryId: 'stock-B',
                      bundledProductItems: [{ productId: 'gift-sku', quantity: 2 }],
                  }
                : {
                      itemId: 'other-demand',
                      productId: 'gift-sku',
                      quantity: 2,
                      shipmentId: 'me',
                      inventoryId: 'stock-B',
                      ...(kind === 'gift' ? { bonusProductLineItem: true } : {}),
                  }
        );
        await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
            code: 'STORE_CART_UNVERIFIED',
        });
        expect(f.update).not.toHaveBeenCalled();
    });

    it('fails closed before scoped gift writes when destination stock is unavailable', async () => {
        const f = bonusFixture(0);
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'pickup';
        await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
            code: 'STORE_CART_UNVERIFIED',
        });
        expect(f.update).not.toHaveBeenCalled();
    });

    it('rejects unrelated recipient gift edits during a scoped write', async () => {
        const f = bonusFixture();
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'pickup';
        f.get().productItems?.push({
            itemId: 'other-gift',
            productId: 'other',
            quantity: 1,
            shipmentId: 'me',
            inventoryId: 'stock-C',
            bonusProductLineItem: true,
        });
        const update = requireValue(f.update.getMockImplementation());
        f.update.mockImplementation(async (input) => {
            const result = await update(input);
            requireValue(f.get().productItems?.find((line) => line.itemId === 'other-gift')).quantity = 2;
            return result;
        });
        await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
            code: 'STORE_CART_STALE',
        });
    });

    it('reconciles an eligible gift recalculated into the source group on the fresh read', async () => {
        const f = bonusFixture();
        f.get().productItems = f.get().productItems?.filter((line) => !line.bonusProductLineItem);
        f.readBasket.mockImplementationOnce(async () => {
            await Promise.resolve();
            f.get().productItems?.push({
                itemId: 'new-gift',
                productId: 'gift-sku',
                quantity: 1,
                shipmentId: 'pickup',
                inventoryId: 'stock-A',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'entitlement',
            });
            return structuredClone(f.get());
        });
        const result = await f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true });
        expect(result.basket.productItems?.find((line) => line.itemId === 'new-gift')).toMatchObject({
            inventoryId: 'stock-B',
        });
        expect(f.update).toHaveBeenCalledTimes(1);
    });

    it('only removes the emptied source group during scoped cleanup', async () => {
        const f = bonusFixture();
        f.get().shipments?.push({ shipmentId: 'legacy' }, { shipmentId: 'unrelated-empty' });
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'legacy';
        const result = await f.runBonus({
            sourceShipmentId: 'legacy',
            requireAvailable: true,
            removeEmptyShipmentIds: ['legacy', 'unrelated-empty'],
        });
        expect(result.basket.shipments?.map((group) => group.shipmentId)).toEqual(['me', 'pickup', 'unrelated-empty']);
        expect(f.api.removeShipmentFromBasket).toHaveBeenCalledTimes(1);
    });

    describe.each(['scoped', 'unrelated'] as const)('%s gift shopper identity', (scope) => {
        function identityFixture() {
            const f = bonusFixture();
            const scoped = requireValue(f.get().productItems?.find((line) => line.itemId === 'gift'));
            scoped.shipmentId = 'pickup';
            const target = {
                ...structuredClone(scoped),
                itemId: scope === 'scoped' ? 'gift' : 'other-gift',
                shipmentId: scope === 'scoped' ? 'pickup' : 'me',
                inventoryId: scope === 'scoped' ? 'stock-A' : 'stock-C',
                bonusDiscountLineItemId: scope === 'scoped' ? 'entitlement' : 'other-entitlement',
                itemText: 'Chosen gift',
                productListItem: { id: 'saved-item' },
                optionItems: [
                    {
                        optionId: 'wrap',
                        optionValueId: 'red',
                        itemId: 'option-line',
                        quantity: 1,
                        c_message: 'Keep',
                        optionItems: [{ optionId: 'tag', optionValueId: 'handwritten', c_message: 'Keep nested' }],
                    },
                ],
            };
            if (scope === 'scoped') Object.assign(scoped, target);
            else {
                f.get().productItems?.push(target);
                f.get().bonusDiscountLineItems?.push({ id: 'other-entitlement', maxBonusItems: 1 });
            }
            return {
                ...f,
                target: () => requireValue(f.get().productItems?.find((line) => line.itemId === target.itemId)),
            };
        }

        it.each([
            'itemText',
            'productListItem',
            'option identity',
            'option quantity',
            'option custom',
            'nested option custom',
        ] as const)('rejects a changed %s during native reassignment', async (field) => {
            const f = identityFixture();
            const update = requireValue(f.update.getMockImplementation());
            f.update.mockImplementation(async (input) => {
                const result = await update(input);
                const target = f.target();
                const option = requireValue(target.optionItems)[0];
                if (field === 'itemText') target.itemText = 'Changed gift';
                else if (field === 'productListItem') target.productListItem = { id: 'other-saved-item' };
                else if (field === 'option identity') option.itemId = 'other-option-line';
                else if (field === 'option quantity') option.quantity = 2;
                else if (field === 'option custom') option.c_message = 'Changed';
                else requireValue(option.optionItems)[0].c_message = 'Changed nested';
                return result;
            });
            await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
                code: 'STORE_CART_STALE',
            });
        });

        it('allows native gift and option financial recalculation', async () => {
            const f = identityFixture();
            const update = requireValue(f.update.getMockImplementation());
            f.update.mockImplementation(async (input) => {
                const result = await update(input);
                const target = f.target();
                Object.assign(target, { price: 12, tax: 2 });
                Object.assign(requireValue(target.optionItems)[0], { price: 3, tax: 0.6 });
                Object.assign(requireValue(requireValue(target.optionItems)[0].optionItems)[0], { price: 1, tax: 0.2 });
                return result;
            });
            await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).resolves.toMatchObject({
                calculation: 'verified',
            });
        });
    });

    it('rejects shopper-owned scoped gift edits during native reassignment', async () => {
        const f = bonusFixture();
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'pickup';
        const update = requireValue(f.update.getMockImplementation());
        f.update.mockImplementation(async (input) => {
            const result = await update(input);
            requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).giftMessage = 'Changed';
            return result;
        });
        await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
            code: 'STORE_CART_STALE',
        });
    });

    it.each([
        'stock',
        'entitlement',
    ] as const)('verifies final native gifts against the scoped %s budget', async (failure) => {
        const f = bonusFixture(failure === 'stock' ? 1 : 20);
        requireValue(f.get().productItems?.find((line) => line.itemId === 'gift')).shipmentId = 'pickup';
        requireValue(f.get().bonusDiscountLineItems)[0].maxBonusItems = failure === 'stock' ? 2 : 1;
        f.api.updateBasket.mockImplementation(async () => {
            await Promise.resolve();
            f.get().productItems?.push({
                itemId: 'new-gift',
                productId: 'gift-sku',
                quantity: 1,
                shipmentId: 'pickup',
                inventoryId: 'stock-B',
                bonusProductLineItem: true,
                bonusDiscountLineItemId: 'entitlement',
            });
            return { data: structuredClone(f.get()) };
        });
        await expect(f.runBonus({ sourceShipmentId: 'pickup', requireAvailable: true })).rejects.toMatchObject({
            code: 'STORE_CART_UNVERIFIED',
        });
    });

    it('moves a still-earned selected gift without changing purchased identities or selecting another gift', async () => {
        const f = bonusFixture();
        const paid = structuredClone(f.get().productItems?.[0]);
        const result = await f.runBonus();
        expect(result.basket.productItems?.find((line) => line.itemId === 'gift')).toMatchObject({
            inventoryId: 'stock-B',
            shipmentId: 'pickup',
            bonusDiscountLineItemId: 'entitlement',
            quantity: 1,
        });
        expect(result.basket.productItems?.[0]).toEqual(paid);
        expect(f.update).toHaveBeenCalledTimes(1);
    });
    it('accepts native removal of a no-longer-earned gift without re-adding it', async () => {
        const f = bonusFixture();
        f.update.mockImplementation(async () => {
            await Promise.resolve();
            f.get().productItems = f.get().productItems?.filter((line) => !line.bonusProductLineItem);
            return { data: structuredClone(f.get()) };
        });
        const result = await f.runBonus();
        expect(result.basket.productItems).toHaveLength(1);
        expect(f.update).toHaveBeenCalledTimes(1);
    });
    it('keeps unavailable gifts on their old inventory but assigns the chosen destination group for review', async () => {
        const f = bonusFixture(0);
        const result = await f.runBonus();
        expect(result.basket.productItems?.find((line) => line.itemId === 'gift')).toMatchObject({
            inventoryId: 'stock-A',
            shipmentId: 'pickup',
        });
    });
    it('inspects a lost gift-write response without replaying creation or assignment', async () => {
        const f = bonusFixture(),
            original = f.update.getMockImplementation();
        f.update.mockImplementation(async (input) => {
            await original?.(input);
            throw new Error('response lost');
        });
        await expect(f.runBonus()).resolves.toMatchObject({ calculation: 'verified' });
        expect(f.update).toHaveBeenCalledTimes(1);
    });
    it('rejects observed purchased-item changes and does not move a gift', async () => {
        const f = bonusFixture();
        f.readBasket.mockImplementation(async () => {
            await Promise.resolve();
            const state = structuredClone(f.get());
            requireValue(state.productItems)[0].quantity = 2;
            return state;
        });
        await expect(f.runBonus()).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
        expect(f.update).not.toHaveBeenCalled();
    });
    it('rejects payment state appearing during a gift write', async () => {
        const f = bonusFixture(),
            original = f.update.getMockImplementation();
        f.update.mockImplementation(async (input) => {
            const result = await original?.(input);
            f.get().paymentInstruments = [{ paymentMethodId: 'provider' }];
            return requireValue(result);
        });
        await expect(f.runBonus()).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
    });
    it('does not publish a new unassigned gift generated by final native calculation', async () => {
        const f = bonusFixture();
        f.api.updateBasket.mockImplementation(async () => {
            await Promise.resolve();
            f.get().productItems?.push({
                itemId: 'new-gift',
                productId: 'other',
                quantity: 1,
                bonusProductLineItem: true,
                shipmentId: 'me',
            });
            return { data: structuredClone(f.get()) };
        });
        await expect(f.runBonus()).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    });
});

it('accepts a sparse calculation response while verifying the full native readback', async () => {
    const f = fixture();
    const calculate = f.api.updateBasket.getMockImplementation();
    if (!calculate) throw new Error('Missing calculation fixture');
    f.api.updateBasket.mockImplementation(async () => {
        const response = await calculate();
        delete response.data.customerInfo;
        delete response.data.paymentInstruments;
        return response;
    });
    await expect(f.run()).resolves.toMatchObject({
        calculation: 'verified',
        basket: { customerInfo: f.before.customerInfo, orderTotal: 23 },
    });
});
it('rejects a changed protected payment after a sparse successful calculation', async () => {
    const f = fixture();
    const calculate = f.api.updateBasket.getMockImplementation();
    if (!calculate) throw new Error('Missing calculation fixture');
    f.api.updateBasket.mockImplementation(async () => {
        const response = await calculate();
        delete response.data.customerInfo;
        delete response.data.paymentInstruments;
        f.get().paymentInstruments = [{ paymentInstrumentId: 'external', paymentMethodId: 'CREDIT_CARD', amount: 23 }];
        return response;
    });
    await expect(f.run()).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});
it('rejects a financial readback mismatch after a sparse successful calculation', async () => {
    const f = fixture();
    const calculate = f.api.updateBasket.getMockImplementation();
    if (!calculate) throw new Error('Missing calculation fixture');
    f.api.updateBasket.mockImplementation(async () => {
        const response = await calculate();
        delete response.data.customerInfo;
        f.get().orderTotal = 24;
        return response;
    });
    await expect(f.run()).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
});

it('records the native actor, root-line count and distinct removed-shipment target without native payloads', async () => {
    const f = fixture(3);
    for (const line of f.before.productItems ?? []) line.quantity = 2.5;
    f.set(structuredClone(f.before));
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    await f.run({ logger, removeEmptyShipmentIds: ['pickup'] });
    expect(logger.debug).toHaveBeenCalledWith(
        'Basket assignment write',
        expect.objectContaining({
            actor: stableHash('shopper'),
            target: stableHash('owned'),
            action: 'basket.assignment.update',
            attemptedItemCount: 3,
            affectedItemCount: 3,
            outcome: 'verified',
            timestamp: expect.any(String),
        })
    );
    expect(logger.debug).toHaveBeenCalledWith(
        'Basket assignment write',
        expect.objectContaining({
            actor: stableHash('shopper'),
            target: stableHash('owned'),
            action: 'basket.shipment.remove',
            shipmentTarget: stableHash('pickup'),
            attemptedItemCount: 0,
            affectedItemCount: 0,
            outcome: 'verified',
        })
    );
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        'Basket assignment completed',
        expect.objectContaining({
            actor: stableHash('shopper'),
            target: stableHash('owned'),
            affectedItemCount: 3,
            removedShipmentTargets: [stableHash('pickup')],
            outcome: 'verified',
            verifiedWrites: 3,
        })
    );
    const records = JSON.stringify([logger.info.mock.calls, logger.debug.mock.calls]);
    for (const privateValue of ['shopper', 'owned', 'pickup', 'fixture@example.test', 'Store A', 'productItems'])
        expect(records).not.toContain(privateValue);
});

it('does not count unchanged assignments or unit quantities as affected lines', async () => {
    const f = fixture();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    await f.run({ logger });
    logger.debug.mockClear();
    logger.info.mockClear();
    await applyBasketAssignments({
        clients: { shopperBasketsV2: f.api } as unknown as Pick<Clients, 'shopperBasketsV2'>,
        basket: structuredClone(f.get()),
        destinations: [{ shipmentId: 'me' }],
        assignments: [{ itemId: 'item-0', productId: 'sku-0', quantity: 1, shipmentId: 'me' }],
        readBasket: f.readBasket,
        logger,
    });
    expect(logger.debug).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
        'Basket assignment completed',
        expect.objectContaining({ affectedItemCount: 0, removedShipmentTargets: [], verifiedWrites: 0 })
    );
});

it('marks an unavailable native owner as unknown instead of inventing an actor', async () => {
    const f = fixture();
    delete f.before.customerInfo;
    f.set(structuredClone(f.before));
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    await f.run({ logger });
    expect(logger.info).toHaveBeenCalledWith('Basket assignment completed', expect.objectContaining({ actor: null }));
});

it('records attempted lines without claiming affected counts after an unverified write', async () => {
    const f = fixture(2);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    f.api.updateItemsInBasket.mockRejectedValue(new Error('private native payload'));
    await expect(f.run({ logger })).rejects.toThrow('private native payload');
    const record = logger.warn.mock.calls.at(-1)?.[1];
    expect(record).toMatchObject({
        actor: stableHash('shopper'),
        target: stableHash('owned'),
        action: 'basket.assignment.update',
        attemptedItemCount: 2,
        outcome: 'unverified',
    });
    expect(record).not.toHaveProperty('affectedItemCount');
    expect(logger.info).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private native payload');
});

it('identifies a failed shipment deletion without claiming it succeeded', async () => {
    const f = fixture();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    f.api.removeShipmentFromBasket.mockRejectedValue(new Error('private removal failure'));
    await expect(f.run({ logger, removeEmptyShipmentIds: ['pickup'] })).rejects.toThrow('private removal failure');
    expect(logger.warn).toHaveBeenCalledWith(
        'Basket assignment write',
        expect.objectContaining({
            actor: stableHash('shopper'),
            action: 'basket.shipment.remove',
            shipmentTarget: stableHash('pickup'),
            outcome: 'unverified',
        })
    );
    expect(logger.info).not.toHaveBeenCalled();
    const records = JSON.stringify(logger.warn.mock.calls);
    expect(records).not.toContain('private removal failure');
    expect(records).not.toContain('shopper');
    expect(records).not.toContain('pickup');
});
