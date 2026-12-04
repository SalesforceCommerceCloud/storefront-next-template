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
/** Coupon extension: applyCoupon, removeCoupon and Basket.couponItems, composed with the cart extension. */
import { asApiClients, createRouterContext } from '@/graphql/__fixtures__/harness';
import { describe, expect, test, vi } from 'vitest';
import { ApiError } from '@/scapi';
import { fakeSession, type FakeSessionOptions } from '@/graphql/__fixtures__/session';
import { createGraphqlServer } from '@/graphql/graphql.server';

const COUPON_ITEM = { couponItemId: 'c1', code: 'SAVE10', statusCode: 'applied', valid: true };
const BASKET = { basketId: 'b1', currency: 'USD', couponItems: [COUPON_ITEM] };

function stub(sessionOptions: FakeSessionOptions = { basketId: 'b1' }) {
    const clients = {
        shopperBasketsV2: {
            addCouponToBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'applied' } as Record<string, unknown> | undefined })
            ),
            removeCouponFromBasket: vi.fn((_: unknown) =>
                Promise.resolve({
                    data: { basketId: 'removed', couponItems: [] } as Record<string, unknown> | undefined,
                })
            ),
            getBasket: vi.fn((_: unknown) => Promise.resolve({ data: BASKET as Record<string, unknown> })),
        },
    };
    const session = fakeSession(sessionOptions);
    const yoga = createGraphqlServer({
        createClients: () => asApiClients(clients),
        createSession: () => session,
    });
    return { clients, session, yoga };
}

async function run(yoga: ReturnType<typeof createGraphqlServer>, query: string, headers: Record<string, string> = {}) {
    const response = await yoga.fetch(
        'http://localhost/en-US/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
            body: JSON.stringify({ query }),
        },
        { routerContext: createRouterContext() }
    );
    return {
        status: response.status,
        body: JSON.parse((await response.text()) || '{}') as {
            data?: Record<string, any> | null;
            errors?: { message: string; extensions?: { code?: string } }[];
        },
    };
}

function apiError(status: number, detail: string) {
    return new ApiError({
        status,
        statusText: 'Error',
        headers: new Headers(),
        body: { title: '', type: '', detail },
        rawBody: '',
        url: 'https://scapi.example/baskets/b1/coupons',
        method: 'POST',
    });
}

const SAME_ORIGIN = { origin: 'http://localhost' };
const apply = (code = 'SAVE10', extra = '') =>
    `mutation { applyCoupon(input: { code: "${code}" ${extra} }) { basketId couponItems { couponItemId code statusCode valid } } }`;
const remove = (couponItemId = 'c1') =>
    `mutation { removeCoupon(input: { couponItemId: "${couponItemId}" }) { basketId couponItems { code } } }`;

describe('Basket.couponItems', () => {
    test('exposes the coupon lines of the session basket, and an empty list when there are none', async () => {
        const { clients, yoga } = stub();
        const { body } = await run(yoga, '{ basket { couponItems { couponItemId code statusCode valid } } }');
        expect(body.data?.basket.couponItems).toEqual([COUPON_ITEM]);
        clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: { basketId: 'b2' } });
        expect((await run(yoga, '{ basket { couponItems { code } } }')).body.data?.basket.couponItems).toEqual([]);
    });
});

describe('Mutation.applyCoupon', () => {
    test('applies the trimmed code to the session basket and publishes the result', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, apply('  SAVE10 '), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.applyCoupon).toEqual({ basketId: 'applied', couponItems: [COUPON_ITEM] });
        expect(clients.shopperBasketsV2.addCouponToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: { code: 'SAVE10' },
        });
        expect(session.setBasket).toHaveBeenCalledWith(expect.objectContaining({ basketId: 'applied' }));
    });

    test('ignores a client basketId', async () => {
        const { clients, yoga } = stub();
        await run(yoga, apply('SAVE10', 'basketId: "someone-elses"'), SAME_ORIGIN);
        expect(clients.shopperBasketsV2.addCouponToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b1' } } })
        );
    });

    test('returns a parked coupon line with its status', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.addCouponToBasket.mockResolvedValueOnce({
            data: {
                basketId: 'b1',
                couponItems: [{ couponItemId: 'c2', code: 'NOPE', statusCode: 'no_applicable_promotion', valid: true }],
            },
        });
        const { body } = await run(yoga, apply('NOPE'), SAME_ORIGIN);
        expect(body.data?.applyCoupon.couponItems[0]).toMatchObject({
            code: 'NOPE',
            statusCode: 'no_applicable_promotion',
        });
    });

    test('rejects a blank code without calling SCAPI', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, apply('   '), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('Coupon code must not be blank');
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.addCouponToBasket).not.toHaveBeenCalled();
        expect(session.setBasket).not.toHaveBeenCalled();
    });

    test('rejects a session without a basket', async () => {
        const { clients, yoga } = stub({ basketId: null });
        const { body } = await run(yoga, apply(), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('There is no basket to apply a coupon to');
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.addCouponToBasket).not.toHaveBeenCalled();
    });

    test.each([
        [400, "Coupon code 'X' is invalid."],
        [400, 'Coupon has expired.'],
        [409, 'Coupon already in basket.'],
        [422, 'No applicable promotion.'],
    ])('answers a SCAPI %i with one uniform message and publishes nothing (%s)', async (status, detail) => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.addCouponToBasket.mockRejectedValueOnce(apiError(status, detail));
        const { body } = await run(yoga, apply('X'), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('Coupon code is not valid.');
        expect(body.errors?.[0]?.extensions?.code).toBe('COUPON_NOT_VALID');
        expect(JSON.stringify(body)).not.toContain(detail);
        expect(session.setBasket).not.toHaveBeenCalled();
    });

    test('maps a SCAPI 404 to NOT_FOUND and a 403 to the same NOT_FOUND', async () => {
        for (const status of [404, 403]) {
            const { clients, yoga } = stub();
            clients.shopperBasketsV2.addCouponToBasket.mockRejectedValueOnce(apiError(status, 'upstream detail'));
            const { body } = await run(yoga, apply('X'), SAME_ORIGIN);
            expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
        }
    });

    test('fails without publishing when SCAPI answers without a basket', async () => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.addCouponToBasket.mockResolvedValueOnce({ data: undefined });
        const { body } = await run(yoga, apply(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.setBasket).not.toHaveBeenCalled();
    });

    test('masks other SCAPI failures', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.addCouponToBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, apply(), SAME_ORIGIN);
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });

    test('is rejected without a same-origin Origin and never reaches SCAPI', async () => {
        const { clients, yoga } = stub();
        expect((await run(yoga, apply())).status).toBe(403);
        expect(clients.shopperBasketsV2.addCouponToBasket).not.toHaveBeenCalled();
    });

    test('runs the coupon calls of one request one after another', async () => {
        const { clients, yoga } = stub();
        const events: string[] = [];
        clients.shopperBasketsV2.addCouponToBasket.mockImplementationOnce(async () => {
            events.push('apply:start');
            await Promise.resolve();
            await Promise.resolve();
            events.push('apply:end');
            return { data: { basketId: 'applied' } };
        });
        clients.shopperBasketsV2.removeCouponFromBasket.mockImplementationOnce(() => {
            events.push('remove');
            return Promise.resolve({ data: { basketId: 'removed' } });
        });
        const { body } = await run(
            yoga,
            'mutation { a: applyCoupon(input: { code: "A" }) { basketId } b: removeCoupon(input: { couponItemId: "c1" }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(events).toEqual(['apply:start', 'apply:end', 'remove']);
    });
});

describe('Mutation.removeCoupon', () => {
    test('removes the coupon line from the session basket and publishes the result', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, remove(' c1 '), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.removeCoupon).toEqual({ basketId: 'removed', couponItems: [] });
        expect(clients.shopperBasketsV2.removeCouponFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', couponItemId: 'c1' } },
        });
        expect(session.setBasket).toHaveBeenCalledWith(expect.objectContaining({ basketId: 'removed' }));
    });

    test('rejects a blank coupon item id and a session without a basket, without calling SCAPI', async () => {
        const { clients, yoga } = stub();
        const blank = await run(yoga, remove('  '), SAME_ORIGIN);
        expect(blank.body.errors?.[0]?.message).toBe('Coupon item id must not be blank');
        const noBasket = await run(stub({ basketId: null }).yoga, remove(), SAME_ORIGIN);
        expect(noBasket.body.errors?.[0]?.message).toBe('There is no basket to remove a coupon from');
        expect(noBasket.body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.removeCouponFromBasket).not.toHaveBeenCalled();
    });

    test('maps a SCAPI 404 to a coded error and publishes nothing', async () => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.removeCouponFromBasket.mockRejectedValueOnce(apiError(404, 'Coupon item not found'));
        const { body } = await run(yoga, remove('zzz'), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
        expect(session.setBasket).not.toHaveBeenCalled();
    });

    test('fails without publishing when SCAPI answers without a basket', async () => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.removeCouponFromBasket.mockResolvedValueOnce({ data: undefined });
        const { body } = await run(yoga, remove(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.setBasket).not.toHaveBeenCalled();
    });

    test('is rejected without a same-origin Origin and never reaches SCAPI', async () => {
        const { clients, yoga } = stub();
        expect((await run(yoga, remove())).status).toBe(403);
        expect(clients.shopperBasketsV2.removeCouponFromBasket).not.toHaveBeenCalled();
    });
});

describe('bearer sessions', () => {
    test('applyCoupon uses the named basket and does not track the result', async () => {
        const { clients, session, yoga } = stub({ mode: 'bearer' });
        const { body } = await run(yoga, apply('SAVE10', 'basketId: " client-1 "'), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.addCouponToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'client-1' } },
            body: { code: 'SAVE10' },
        });
        expect(session.basketId()).toBeNull();
    });

    test('removeCoupon uses the named basket', async () => {
        const { clients, yoga } = stub({ mode: 'bearer' });
        const { body } = await run(
            yoga,
            'mutation { removeCoupon(input: { couponItemId: "c1", basketId: "client-1" }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.removeCouponFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'client-1', couponItemId: 'c1' } },
        });
    });

    test.each([
        ['applyCoupon', apply('SAVE10')],
        ['removeCoupon', remove()],
    ])('%s without a basketId fails as bad input', async (_name, mutation) => {
        const { clients, yoga } = stub({ mode: 'bearer' });
        const { body } = await run(yoga, mutation, SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.addCouponToBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.removeCouponFromBasket).not.toHaveBeenCalled();
    });

    test('removeCoupon in cookie mode ignores a client basketId', async () => {
        const { clients, yoga } = stub();
        await run(
            yoga,
            'mutation { removeCoupon(input: { couponItemId: "c1", basketId: "other" }) { basketId } }',
            SAME_ORIGIN
        );
        expect(clients.shopperBasketsV2.removeCouponFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', couponItemId: 'c1' } },
        });
    });
});
