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
/** Cart extension: basket, addToCart and updateCartItem. */
import { asApiClients, createRouterContext, serveEngine, type TestGraphql } from '@/graphql/__fixtures__/harness';
import { describe, expect, test, vi } from 'vitest';
import { parse } from 'graphql';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { ApiError } from '@/scapi';
import { createExecutor } from '@/graphql/execute/local.server';
import type { InProcessDocument } from '@/graphql/types';
import { scapiAuthenticationContext } from '@/middlewares/auth.utils';
import { fakeSession, type FakeSessionOptions } from '@/graphql/__fixtures__/session';
import { loggerContext } from '@/lib/logger.server';
import type { Logger } from '@/lib/logger';
import { requireBasket } from './cart.server';

const BASKET = {
    basketId: 'b1',
    currency: 'USD',
    productTotal: 10,
    orderTotal: 12,
    productItems: [{ itemId: 'i1', productId: 'p1', productName: 'Shirt', quantity: 2, price: 5 }],
};

function stub(sessionOptions: FakeSessionOptions = { basketId: 'b1' }) {
    const clients = {
        shopperCustomers: {
            getCustomerBaskets: vi.fn().mockResolvedValue({ data: { baskets: [{ basketId: 'b1' }] } }),
        },
        shopperBasketsV2: {
            getBasket: vi.fn((_: unknown) => Promise.resolve({ data: BASKET as Record<string, unknown> | undefined })),
            createBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { basketId: 'new1' } as Record<string, unknown> })
            ),
            addItemToBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'added' } as Record<string, unknown> })
            ),
            updateItemInBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'updated' } as Record<string, unknown> })
            ),
            removeItemFromBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'removed' } as Record<string, unknown> })
            ),
            transferBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'transferred' } as Record<string, unknown> | undefined })
            ),
            updateBasket: vi.fn((_: unknown) =>
                Promise.resolve({ data: { ...BASKET, basketId: 'repriced' } as Record<string, unknown> | undefined })
            ),
        },
    };
    const createClients = () => asApiClients(clients);
    const session = fakeSession(sessionOptions);
    return { clients, session, yoga: serveEngine({ createClients, createSession: () => session }) };
}

/** Runs a query; `currency` is the request's site-context currency, `logger` the request's logger. */
async function run(
    yoga: TestGraphql,
    query: string,
    headers: Record<string, string> = {},
    currency?: string,
    logger?: Logger
) {
    const routerContext = createRouterContext();
    if (headers.authorization) {
        routerContext.set(scapiAuthenticationContext, { type: 'bearer', token: headers.authorization.slice(7) });
    }
    if (logger) routerContext.set(loggerContext, logger);
    if (currency) routerContext.set(siteContext, { ...routerContext.get(siteContext), currency } as never);
    const response = await yoga.fetch(
        'http://localhost/en-US/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
            body: JSON.stringify({ query }),
        },
        { routerContext }
    );
    return {
        status: response.status,
        body: JSON.parse((await response.text()) || '{}') as {
            data?: Record<string, any> | null;
            errors?: { message: string; extensions?: { code?: string } }[];
        },
    };
}

function apiError(status: number, detail = '') {
    return new ApiError({
        status,
        statusText: 'Error',
        headers: new Headers(),
        body: { title: '', type: '', detail },
        rawBody: '',
        url: 'https://scapi.example/baskets/b1',
        method: 'GET',
    });
}

const SAME_ORIGIN = { origin: 'http://localhost' };

describe('Query.currentBasket', () => {
    test('resolves a bearer guest basket through authenticated customer lookup', async () => {
        const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ isb: 'uido:slas::gcid:guest-id' })).toString('base64url')}.sig`;
        const { clients, yoga } = stub({ mode: 'bearer' });
        const { body } = await run(yoga, '{ currentBasket { basketId } }', { authorization: `Bearer ${token}` });
        expect(body.errors).toBeUndefined();
        expect(body.data).toEqual({ currentBasket: { basketId: 'b1' } });
        expect(clients.shopperCustomers.getCustomerBaskets).toHaveBeenCalledWith({
            params: { path: { customerId: 'guest-id' } },
        });
    });
    test('uses cookie session basket without customer lookup', async () => {
        const { clients, yoga } = stub();
        const { body } = await run(yoga, '{ currentBasket { basketId } }');
        expect(body.data).toEqual({ currentBasket: { basketId: 'b1' } });
        expect(clients.shopperCustomers.getCustomerBaskets).not.toHaveBeenCalled();
    });
});

describe('Query.basket', () => {
    test('loads the session basket', async () => {
        const { clients, yoga } = stub();
        const { body } = await run(
            yoga,
            '{ basket { basketId currency orderTotal items { itemId productId quantity } } }'
        );
        expect(body.data?.basket).toEqual({
            basketId: 'b1',
            currency: 'USD',
            orderTotal: 12,
            items: [{ itemId: 'i1', productId: 'p1', quantity: 2 }],
        });
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } } });
    });

    test('ignores a client basketId', async () => {
        const { clients, yoga } = stub();
        const { body } = await run(yoga, '{ basket(basketId: "someone-elses") { items { itemId } } }');
        expect(body.data?.basket.items).toEqual([{ itemId: 'i1' }]);
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } } });
    });

    test('is null when the session has no basket, without calling SCAPI', async () => {
        const { clients, yoga } = stub({ basketId: null });
        expect((await run(yoga, '{ basket { basketId } }')).body.data).toEqual({ basket: null });
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
    });

    test('is null when the basket no longer exists, and empty when it has no items', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(404));
        expect((await run(yoga, '{ basket { basketId } }')).body.data).toEqual({ basket: null });
        clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: { basketId: 'b2' } });
        expect((await run(yoga, '{ basket { items { itemId } } }')).body.data).toEqual({
            basket: { items: [] },
        });
        clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: undefined });
        expect((await run(yoga, '{ basket { basketId } }')).body.data).toEqual({ basket: null });
    });

    test('is null when SCAPI refuses the basket with 403, like a missing one', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(403, 'not yours'));
        const { body } = await run(yoga, '{ basket { basketId } }');
        expect(body.errors).toBeUndefined();
        expect(body.data).toEqual({ basket: null });
    });

    test('maps other SCAPI client errors to coded errors with a fixed message', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(409, 'basket detail'));
        const { body } = await run(yoga, '{ basket { basketId } }');
        expect(body.errors?.[0]?.message).toBe('Conflict.');
        expect(body.errors?.[0]?.extensions?.code).toBe('CONFLICT');
    });

    test('masks other SCAPI failures', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, '{ basket { basketId } }');
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });
});

describe('Mutation.addToCart', () => {
    const add = (extra = '') =>
        `mutation { addToCart(input: { productId: "p1", quantity: 2 ${extra} }) { basketId items { itemId } } }`;

    test('adds the product to the session basket and publishes the result', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.addToCart.basketId).toBe('added');
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } } });
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: [{ productId: 'p1', quantity: 2 }],
        });
        expect(session.apply).toHaveBeenCalledTimes(1);
        expect(session.apply).toHaveBeenCalledWith('basket', expect.objectContaining({ basketId: 'added' }));
    });

    test('ignores a client basketId when a basket exists', async () => {
        const { clients, yoga } = stub();
        await run(yoga, add('basketId: "someone-elses"'), SAME_ORIGIN);
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b1' } } })
        );
    });

    test('creates and publishes a basket when the session has none, filling in customer details', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        await run(yoga, add(), SAME_ORIGIN);
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.createBasket).toHaveBeenCalledWith({
            params: { query: { populateCustomerDetails: true } },
            body: { currency: 'USD' },
        });
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'new1' } },
            body: [{ productId: 'p1', quantity: 2 }],
        });
        expect(session.apply.mock.calls.map(([, basket]) => (basket as { basketId: string }).basketId)).toEqual([
            'new1',
            'added',
        ]);
    });

    test('creates the basket in the site-context currency', async () => {
        const { clients, yoga } = stub({ basketId: null });
        await run(yoga, add(), SAME_ORIGIN, ' eur ');
        expect(clients.shopperBasketsV2.createBasket).toHaveBeenCalledWith({
            params: { query: { populateCustomerDetails: true } },
            body: { currency: 'EUR' },
        });
    });

    test('does not accept a currency in the input', async () => {
        const { clients, yoga } = stub({ basketId: null });
        const { body } = await run(yoga, add('currency: "EUR"'), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
    });

    test('keeps a newly created basket in the session when adding the item fails', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        clients.shopperBasketsV2.addItemToBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.basketId()).toBe('new1');
    });

    test('fails without publishing when SCAPI creates a basket without an id', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        clients.shopperBasketsV2.createBasket.mockResolvedValueOnce({ data: {} });
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.apply).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    test('fails without publishing when SCAPI answers the add without a basket', async () => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.addItemToBasket.mockResolvedValueOnce({ data: undefined as never });
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('maps a SCAPI 4xx to a coded error', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.addItemToBasket.mockRejectedValueOnce(apiError(400, 'Product is not orderable'));
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('Bad request.');
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_REQUEST');
    });

    test.each([
        [
            'a blank product id',
            'mutation { addToCart(input: { productId: " ", quantity: 1 }) { basketId } }',
            'Product id must not be blank',
        ],
        [
            'a quantity below 0.01',
            'mutation { addToCart(input: { productId: "p1", quantity: 0.001 }) { basketId } }',
            'Quantity must be between 0.01 and 999',
        ],
        [
            'a zero quantity',
            'mutation { addToCart(input: { productId: "p1", quantity: 0 }) { basketId } }',
            'Quantity must be between 0.01 and 999',
        ],
        [
            'a quantity above 999',
            'mutation { addToCart(input: { productId: "p1", quantity: 1000 }) { basketId } }',
            'Quantity must be between 0.01 and 999',
        ],
    ])('rejects %s without calling SCAPI', async (_name, query, message) => {
        const { clients, session, yoga } = stub({ basketId: null });
        const { body } = await run(yoga, query, SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe(message);
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('accepts a fractional quantity and forwards it unchanged', async () => {
        const { clients, yoga } = stub();
        const { body } = await run(
            yoga,
            'mutation { addToCart(input: { productId: "p1", quantity: 1.5 }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ body: [{ productId: 'p1', quantity: 1.5 }] })
        );
    });

    test('reports a basket SCAPI refuses with 403 as NOT_FOUND', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(403, 'not yours'));
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('Not found.');
        expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
    });

    test('is rejected without a same-origin Origin and never reaches SCAPI', async () => {
        const { clients, yoga } = stub();
        for (const headers of [{}, { origin: 'https://evil.example' }] as Record<string, string>[]) {
            const { status } = await run(yoga, add(), headers);
            expect(status).toBe(403);
        }
        const { status } = await run(yoga, add(), { ...SAME_ORIGIN, 'content-type': 'text/plain' });
        expect(status).toBe(415);
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.addItemToBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, add(), SAME_ORIGIN);
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });

    test('runs the adds of one request one after another on the same basket', async () => {
        const { clients, yoga } = stub({ basketId: null });
        const events: string[] = [];
        clients.shopperBasketsV2.createBasket.mockImplementationOnce(async () => {
            events.push('create:start');
            await Promise.resolve();
            await Promise.resolve();
            events.push('create:end');
            return { data: { basketId: 'new1' } };
        });
        clients.shopperBasketsV2.getBasket.mockImplementationOnce(() => {
            events.push('get');
            return Promise.resolve({ data: { basketId: 'new1' } });
        });
        const { body } = await run(
            yoga,
            'mutation { a: addToCart(input: { productId: "p1", quantity: 1 }) { basketId } b: addToCart(input: { productId: "p2", quantity: 1 }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(events).toEqual(['create:start', 'create:end', 'get']);
        expect(clients.shopperBasketsV2.createBasket).toHaveBeenCalledTimes(1);
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledTimes(2);
    });

    test('stops before the add when the request is aborted after the basket was created', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        const controller = new AbortController();
        clients.shopperBasketsV2.createBasket.mockImplementationOnce(() => {
            controller.abort();
            return Promise.resolve({ data: { basketId: 'new1' } });
        });
        await Promise.resolve(
            yoga.fetch(
                'http://localhost/en-US/api/graphql',
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
                    body: JSON.stringify({ query: add() }),
                    signal: controller.signal,
                },
                { routerContext: createRouterContext() }
            )
        ).catch(() => null);
        expect(clients.shopperBasketsV2.createBasket).toHaveBeenCalledTimes(1);
        expect(clients.shopperBasketsV2.addItemToBasket).not.toHaveBeenCalled();
        expect(session.basketId()).toBe('new1');
    });

    test('runs in-process from a POST action and is rejected from a GET loader', async () => {
        const { yoga, clients } = stub();
        const execute = createExecutor(yoga);
        const document = parse(
            'mutation { addToCart(input: { productId: "p1", quantity: 1 }) { basketId } }'
        ) as InProcessDocument<{ addToCart: { basketId: string } }, Record<string, never>>;
        const args = (method: string) => ({
            request: new Request('http://localhost/cart', { method }),
            context: createRouterContext(),
        });

        const { data } = await execute(args('POST'), { query: document });
        expect(data.addToCart.basketId).toBe('added');

        await expect(execute(args('GET'), { query: document })).rejects.toThrow();
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledTimes(1);
    });
});

describe('Mutation.updateCartItem', () => {
    const update = (quantity: number, extra = '') =>
        `mutation { updateCartItem(input: { productId: "p1", quantity: ${quantity} ${extra} }) { basketId } }`;

    test('sets the quantity of the session basket line that holds the product and publishes the result', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, update(3), SAME_ORIGIN);
        expect(body.data?.updateCartItem.basketId).toBe('updated');
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } } });
        expect(clients.shopperBasketsV2.updateItemInBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', itemId: 'i1' } },
            body: { quantity: 3 },
        });
        expect(clients.shopperBasketsV2.removeItemFromBasket).not.toHaveBeenCalled();
        expect(session.apply).toHaveBeenCalledWith('basket', expect.objectContaining({ basketId: 'updated' }));
    });

    test('ignores a client basketId', async () => {
        const { clients, yoga } = stub();
        await run(yoga, update(3, 'basketId: "someone-elses"'), SAME_ORIGIN);
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } } });
    });

    test('removes the line when the quantity is 0', async () => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, update(0), SAME_ORIGIN);
        expect(body.data?.updateCartItem.basketId).toBe('removed');
        expect(clients.shopperBasketsV2.removeItemFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', itemId: 'i1' } },
        });
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
        expect(session.apply).toHaveBeenCalledWith('basket', expect.objectContaining({ basketId: 'removed' }));
    });

    test('rejects a session without a basket', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        const { body } = await run(yoga, update(1, 'basketId: "b1"'), SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe('There is no basket to update');
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test.each([
        [
            'a product that is not in the basket',
            update(1).replace('"p1"', '"zzz"'),
            "Product 'zzz' is not in the basket",
        ],
        ['a blank product id', update(1).replace('"p1"', '" "'), 'Product id must not be blank'],
        ['a quantity above 999', update(1000), 'Quantity must be between 0 and 999'],
        ['a negative quantity', update(-1), 'Quantity must be between 0 and 999'],
    ])('rejects %s without writing', async (_name, query, message) => {
        const { clients, session, yoga } = stub();
        const { body } = await run(yoga, query, SAME_ORIGIN);
        expect(body.errors?.[0]?.message).toBe(message);
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.removeItemFromBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('reports a basket SCAPI refuses with 403 as NOT_FOUND', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(403));
        const { body } = await run(yoga, update(1), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
    });

    test('rejects a basket that has no items', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: { basketId: 'b1' } });
        expect((await run(yoga, update(1), SAME_ORIGIN)).body.errors?.[0]?.message).toBe(
            "Product 'p1' is not in the basket"
        );
    });

    test('maps a SCAPI 404 for the basket to a coded error', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(404, 'Basket not found'));
        const { body } = await run(yoga, update(1), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
    });

    test('fails without publishing when SCAPI answers the write without a basket', async () => {
        const { clients, session, yoga } = stub();
        clients.shopperBasketsV2.removeItemFromBasket.mockResolvedValueOnce({ data: undefined as never });
        const { body } = await run(yoga, update(0), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('is rejected without a same-origin Origin and never reaches SCAPI', async () => {
        const { clients, yoga } = stub();
        const { status } = await run(yoga, update(3));
        expect(status).toBe(403);
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure', async () => {
        const { clients, yoga } = stub();
        clients.shopperBasketsV2.updateItemInBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, update(3), SAME_ORIGIN);
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });
});

describe('Mutation.transferBasket', () => {
    const CUSTOMER = { customerId: 'cust-1', login: 'jane@example.com' };
    const registered = { customer: CUSTOMER, basketId: null };
    const transfer = (input = '') => `mutation { transferBasket${input ? `(input: { ${input} })` : ''} { basketId } }`;

    test('merges the guest basket into the customer basket, reprices it and publishes the result', async () => {
        const { clients, session, yoga } = stub(registered);
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.transferBasket.basketId).toBe('repriced');
        expect(clients.shopperBasketsV2.transferBasket).toHaveBeenCalledWith({
            params: { query: { merge: true, populateCustomerDetails: true } },
        });
        expect(clients.shopperBasketsV2.updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'transferred' } },
            body: { currency: 'USD' },
        });
        expect(session.apply.mock.calls.map(([, basket]) => (basket as { basketId: string }).basketId)).toEqual([
            'transferred',
            'repriced',
        ]);
    });

    test('passes merge and overrideExisting through', async () => {
        const { clients, yoga } = stub(registered);
        await run(yoga, transfer('merge: false, overrideExisting: true'), SAME_ORIGIN);
        expect(clients.shopperBasketsV2.transferBasket).toHaveBeenCalledWith({
            params: { query: { merge: false, overrideExisting: true, populateCustomerDetails: true } },
        });
    });

    test('rejects overrideExisting with merge, which SCAPI defines only for merge false', async () => {
        const { clients, session, yoga } = stub(registered);
        for (const input of ['overrideExisting: true', 'merge: true, overrideExisting: true']) {
            const { body } = await run(yoga, transfer(input), SAME_ORIGIN);
            expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        }
        expect(clients.shopperBasketsV2.transferBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('reprices in the site currency when the basket has none', async () => {
        const { clients, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockResolvedValueOnce({ data: { basketId: 'transferred' } });
        await run(yoga, transfer(), SAME_ORIGIN, 'EUR');
        expect(clients.shopperBasketsV2.updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'transferred' } },
            body: { currency: 'EUR' },
        });
    });

    test('is null when neither shopper had a basket', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockResolvedValueOnce({ data: undefined });
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.transferBasket).toBeNull();
        expect(clients.shopperBasketsV2.updateBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('rejects a guest session without calling SCAPI', async () => {
        const { clients, session, yoga } = stub({ basketId: null });
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('REGISTERED_SESSION_REQUIRED');
        expect(clients.shopperBasketsV2.transferBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    describe('audit', () => {
        const spyLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

        test('records the denial of a guest session', async () => {
            const { yoga } = stub({ basketId: null });
            const logger = spyLogger();
            await run(yoga, transfer(), SAME_ORIGIN, undefined, logger as unknown as Logger);
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn).toHaveBeenCalledWith('[GraphQL] Basket audit', {
                category: 'basket-audit',
                actor: 'guest',
                action: 'transfer-basket',
                target: 'basket',
                timestamp: expect.any(String),
                outcome: 'denied',
                reason: 'guest-session',
            });
        });

        test('records a transfer that replaces the customer basket', async () => {
            const { yoga } = stub(registered);
            const logger = spyLogger();
            await run(
                yoga,
                transfer('merge: false, overrideExisting: true'),
                SAME_ORIGIN,
                undefined,
                logger as unknown as Logger
            );
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn).toHaveBeenCalledWith('[GraphQL] Basket audit', {
                category: 'basket-audit',
                actor: 'shopper',
                action: 'transfer-basket',
                target: 'basket',
                basketId: 'transferred',
                timestamp: expect.any(String),
                outcome: 'success',
                reason: 'override-existing',
            });
        });

        test('records nothing for a transfer that replaces no basket', async () => {
            const { clients, yoga } = stub(registered);
            const logger = spyLogger();
            await run(yoga, transfer(), SAME_ORIGIN, undefined, logger as unknown as Logger);
            clients.shopperBasketsV2.transferBasket.mockResolvedValueOnce({ data: undefined });
            await run(
                yoga,
                transfer('merge: false, overrideExisting: true'),
                SAME_ORIGIN,
                undefined,
                logger as unknown as Logger
            );
            expect(logger.warn).not.toHaveBeenCalled();
        });

        test('records no denial for a failure of the customer lookup', async () => {
            const { clients, session, yoga } = stub(registered);
            const logger = spyLogger();
            session.customer.mockRejectedValueOnce(new Error('lookup failed'));
            const { body } = await run(yoga, transfer(), SAME_ORIGIN, undefined, logger as unknown as Logger);
            expect(body.errors).toHaveLength(1);
            expect(body.errors?.[0]?.extensions?.code).not.toBe('REGISTERED_SESSION_REQUIRED');
            // The operation's own summary line is a warning too; only the audit entry must be absent.
            expect(logger.warn).not.toHaveBeenCalledWith('[GraphQL] Basket audit', expect.anything());
            expect(clients.shopperBasketsV2.transferBasket).not.toHaveBeenCalled();
        });

        test('records no denial for a transfer SCAPI refuses', async () => {
            const { clients, yoga } = stub(registered);
            const logger = spyLogger();
            clients.shopperBasketsV2.transferBasket.mockRejectedValueOnce(apiError(403));
            await run(yoga, transfer(), SAME_ORIGIN, undefined, logger as unknown as Logger);
            expect(logger.warn).not.toHaveBeenCalled();
        });
    });

    test('works for a bearer session, which tracks no basket', async () => {
        const { clients, session, yoga } = stub({ mode: 'bearer', customer: CUSTOMER });
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors).toBeUndefined();
        expect(body.data?.transferBasket.basketId).toBe('repriced');
        expect(clients.shopperBasketsV2.transferBasket).toHaveBeenCalledTimes(1);
        expect(session.apply).toHaveBeenCalledTimes(2);
    });

    test('reports a refused transfer (409) as CONFLICT without publishing a basket', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockRejectedValueOnce(apiError(409, 'basket detail'));
        const { body } = await run(yoga, transfer('merge: false'), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('CONFLICT');
        expect(JSON.stringify(body)).not.toContain('basket detail');
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('reports a 403 from the transfer as FORBIDDEN, because it means no registered token, not a missing basket', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockRejectedValueOnce(apiError(403));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('masks an unexpected failure', async () => {
        const { clients, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(body.errors).toHaveLength(1);
    });

    test('rejects a transfer response without a basket id', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.transferBasket.mockResolvedValueOnce({ data: {} });
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(clients.shopperBasketsV2.updateBasket).not.toHaveBeenCalled();
        expect(session.apply).not.toHaveBeenCalled();
    });

    test('keeps the transferred basket and names it when repricing fails', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.updateBasket.mockRejectedValueOnce(apiError(503, 'upstream secret'));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).toBe('BASKET_QUALIFICATION_UNAVAILABLE');
        expect(body.errors?.[0]?.extensions).toMatchObject({ basketId: 'transferred' });
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(session.apply.mock.calls.map(([, basket]) => (basket as { basketId: string }).basketId)).toEqual([
            'transferred',
        ]);
    });

    test.each([
        403, 404,
    ])('reports a %i from repricing as BASKET_QUALIFICATION_UNAVAILABLE, not as a missing basket', async (status) => {
        const { clients, yoga } = stub(registered);
        clients.shopperBasketsV2.updateBasket.mockRejectedValueOnce(apiError(status));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions).toMatchObject({
            code: 'BASKET_QUALIFICATION_UNAVAILABLE',
            basketId: 'transferred',
        });
    });

    test('does not report a non-SCAPI failure during repricing as a repricing failure', async () => {
        const { clients, session, yoga } = stub(registered);
        clients.shopperBasketsV2.updateBasket.mockRejectedValueOnce(new Error('upstream secret'));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors).toHaveLength(1);
        expect(body.errors?.[0]?.extensions?.code).not.toBe('BASKET_QUALIFICATION_UNAVAILABLE');
        expect(JSON.stringify(body)).not.toContain('upstream secret');
        expect(session.apply.mock.calls.map(([, basket]) => (basket as { basketId: string }).basketId)).toEqual([
            'transferred',
        ]);
    });

    test('does not report an abort during repricing as a repricing failure', async () => {
        const { clients, yoga } = stub(registered);
        clients.shopperBasketsV2.updateBasket.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
        const { body } = await run(yoga, transfer(), SAME_ORIGIN);
        expect(body.errors?.[0]?.extensions?.code).not.toBe('BASKET_QUALIFICATION_UNAVAILABLE');
    });

    test('stops before repricing when the request is aborted after the transfer', async () => {
        const { clients, session, yoga } = stub(registered);
        const controller = new AbortController();
        clients.shopperBasketsV2.transferBasket.mockImplementationOnce(() => {
            controller.abort();
            return Promise.resolve({ data: { basketId: 'transferred' } });
        });
        await Promise.resolve(
            yoga.fetch(
                'http://localhost/en-US/api/graphql',
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
                    body: JSON.stringify({ query: transfer() }),
                    signal: controller.signal,
                },
                { routerContext: createRouterContext() }
            )
        ).catch(() => null);
        // The aborted request settles before the resolver, which still publishes the committed transfer.
        await vi.waitFor(() => expect(session.basketId()).toBe('transferred'));
        expect(clients.shopperBasketsV2.transferBasket).toHaveBeenCalledTimes(1);
        expect(clients.shopperBasketsV2.updateBasket).not.toHaveBeenCalled();
    });
});

describe('requireBasket', () => {
    test('returns a basket with an id and throws for anything else', () => {
        expect(requireBasket({ basketId: 'b1' }, 'op')).toEqual({ basketId: 'b1' });
        expect(() => requireBasket(undefined, 'op')).toThrow('SCAPI op returned invalid basket data');
        expect(() => requireBasket({}, 'op')).toThrow('SCAPI op returned invalid basket data');
    });
});

describe('bearer sessions', () => {
    const bearer = { mode: 'bearer' as const };

    test('Query.basket loads the basket the client names', async () => {
        const { clients, yoga } = stub(bearer);
        const { body } = await run(yoga, '{ basket(basketId: " client-1 ") { basketId } }');
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'client-1' } } });
    });

    test('Query.basket is null without a basketId', async () => {
        const { clients, yoga } = stub(bearer);
        expect((await run(yoga, '{ basket { basketId } }')).body.data).toEqual({ basket: null });
        expect(clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
    });

    test('Query.basket is null when SCAPI refuses the named basket with 403', async () => {
        const { clients, yoga } = stub(bearer);
        clients.shopperBasketsV2.getBasket.mockRejectedValueOnce(apiError(403));
        const { body } = await run(yoga, '{ basket(basketId: "client-1") { basketId } }');
        expect(body.data).toEqual({ basket: null });
    });

    test('addToCart adds to the named basket and does not track it', async () => {
        const { clients, session, yoga } = stub(bearer);
        const { body } = await run(
            yoga,
            'mutation { addToCart(input: { productId: "p1", quantity: 2, basketId: "client-1" }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.createBasket).not.toHaveBeenCalled();
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'client-1' } } });
        expect(session.basketId()).toBeNull();
    });

    test('addToCart creates a basket when none is named', async () => {
        const { clients, yoga } = stub(bearer);
        const { body } = await run(
            yoga,
            'mutation { addToCart(input: { productId: "p1", quantity: 2 }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors).toBeUndefined();
        expect(clients.shopperBasketsV2.createBasket).toHaveBeenCalledTimes(1);
        expect(clients.shopperBasketsV2.addItemToBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'new1' } } })
        );
    });

    test('updateCartItem updates the named basket', async () => {
        const { clients, yoga } = stub(bearer);
        await run(
            yoga,
            'mutation { updateCartItem(input: { productId: "p1", quantity: 3, basketId: "client-1" }) { basketId } }',
            SAME_ORIGIN
        );
        expect(clients.shopperBasketsV2.getBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'client-1' } } });
        expect(clients.shopperBasketsV2.updateItemInBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'client-1', itemId: 'i1' } } })
        );
    });

    test('updateCartItem without a basketId fails as bad input', async () => {
        const { clients, yoga } = stub(bearer);
        const { body } = await run(
            yoga,
            'mutation { updateCartItem(input: { productId: "p1", quantity: 3 }) { basketId } }',
            SAME_ORIGIN
        );
        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(clients.shopperBasketsV2.updateItemInBasket).not.toHaveBeenCalled();
    });
});
