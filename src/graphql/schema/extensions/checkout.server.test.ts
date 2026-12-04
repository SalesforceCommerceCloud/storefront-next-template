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
/**
 * Behavior tests for the checkout extension: contact email, shipping, card payment and order placement over HTTP and
 * in-process, with SCAPI stubbed. Card numbers must never appear in a response body or be sent to SCAPI in full.
 */
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { asApiClients, createRouterContext } from '@/graphql/__fixtures__/harness';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parse } from 'graphql';
import { ApiError } from '@/scapi';
import { createExecutor } from '@/graphql/execute.server';
import type { InProcessDocument } from '@/graphql/types';
import { fakeSession, type FakeSessionOptions } from '@/graphql/__fixtures__/session';
import { createGraphqlServer } from '@/graphql/graphql.server';

const CARD = '4111111111111111';
const SAME_ORIGIN = { origin: 'http://localhost' };
const ADDRESS = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    address1: '1 Main St',
    city: 'Town',
    stateCode: 'CA',
    postalCode: '94000',
    countryCode: 'US',
};
const OTHER_ADDRESS = { ...ADDRESS, address1: '9 Other Rd', postalCode: '10001', stateCode: 'NY' };
const READY = {
    basketId: 'b1',
    currency: 'USD',
    productTotal: 20,
    shippingTotal: 5,
    taxTotal: 5,
    orderTotal: 30,
    customerInfo: { email: 'a@example.com' },
    productItems: [{ itemId: 'i1', shipmentId: 'me' }],
    shipments: [
        { shipmentId: 'me', shippingAddress: ADDRESS, shippingMethod: { id: 'std', name: 'Standard', price: 5 } },
    ],
    paymentInstruments: [{ paymentInstrumentId: 'pi1', paymentMethodId: 'CREDIT_CARD', amount: 30 }],
    billingAddress: ADDRESS,
};
const PAYMENT_METHODS = {
    applicablePaymentMethods: [
        { id: 'CREDIT_CARD', cards: [{ cardType: 'Visa', numberPrefixes: ['4'], numberLengths: ['16'] }] },
    ],
};
const SHIPPING_METHODS = {
    defaultShippingMethodId: 'std',
    applicableShippingMethods: [
        { id: 'std', name: 'Standard', price: 5 },
        { id: 'exp', name: 'Express', price: 15 },
    ],
};

function setup(sessionOptions: FakeSessionOptions = { basketId: 'b1' }) {
    const basket = (overrides: object = {}) => vi.fn(() => Promise.resolve({ data: { ...READY, ...overrides } }));
    const clients = {
        shopperBasketsV2: {
            getBasket: basket(),
            getShippingMethodsForShipment: vi.fn(() => Promise.resolve({ data: SHIPPING_METHODS })),
            updateCustomerForBasket: basket(),
            updateShippingAddressForShipment: basket(),
            updateShippingMethodForShipment: basket(),
            getPaymentMethodsForBasket: vi.fn(() => Promise.resolve({ data: PAYMENT_METHODS })),
            addPaymentInstrumentToBasket: basket(),
            removePaymentInstrumentFromBasket: basket(),
            updateBillingAddressForBasket: basket(),
            updateBasket: basket(),
            updatePaymentInstrumentInBasket: basket(),
        },
        shopperOrders: {
            createOrder: vi.fn(() =>
                Promise.resolve({ data: { orderNo: '0001', orderToken: 'tok', status: 'created' } })
            ),
        },
    };
    const session = fakeSession(sessionOptions);
    const yoga = createGraphqlServer({
        createClients: () => asApiClients(clients),
        createSession: () => session,
    });
    return { clients, session, yoga };
}

type Setup = ReturnType<typeof setup>;
interface Loose {
    [key: string]: Loose;
}
type Body = { data?: Loose | null; errors?: { message: string; extensions?: Loose }[] };
type Mock = ReturnType<typeof vi.fn>;

async function send(
    { yoga }: Setup,
    source: string,
    headers: Record<string, string> = SAME_ORIGIN,
    siteCurrency?: string
) {
    const routerContext = createRouterContext();
    if (siteCurrency) {
        routerContext.set(siteContext, { ...routerContext.get(siteContext), currency: siteCurrency } as never);
    }
    const response = await yoga.fetch(
        'http://localhost/en-US/api/graphql',
        {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ query: source }),
        },
        { routerContext }
    );
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Body };
}

const apiError = (status: number, body: Record<string, unknown> = {}) =>
    new ApiError({
        status,
        statusText: 'Status',
        headers: new Headers(),
        body: body as never,
        rawBody: '',
        url: 'https://scapi.example/x',
        method: 'POST',
    });
const rejection = (message: string, status?: number) =>
    vi.fn(() => Promise.reject(status === undefined ? new Error(message) : apiError(status, { detail: message })));
const addressLiteral = (a: Record<string, string>) =>
    `{ ${Object.entries(a)
        .map(([key, value]) => `${key}: "${value}"`)
        .join(', ')} }`;
const callBody = (mock: Mock, call = 0) => ((mock.mock.calls[call] ?? [])[0] as { body: unknown }).body;

describe('Query.shippingMethods', () => {
    const query = '{ shippingMethods { defaultShippingMethodId applicableShippingMethods { id name price } } }';

    test('returns the applicable methods for the default shipment', async () => {
        const s = setup();

        const { body } = await send(s, query);

        expect(body.errors).toBeUndefined();
        expect(body.data?.shippingMethods).toEqual({
            defaultShippingMethodId: 'std',
            applicableShippingMethods: [
                { id: 'std', name: 'Standard', price: 5 },
                { id: 'exp', name: 'Express', price: 15 },
            ],
        });
        expect(s.clients.shopperBasketsV2.getShippingMethodsForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', shipmentId: 'me' } },
        });
    });

    test('lists no methods when SCAPI returns none', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getShippingMethodsForShipment.mockResolvedValueOnce({ data: {} } as never);

        expect((await send(s, query)).body.data?.shippingMethods.applicableShippingMethods).toEqual([]);
    });

    test('is null when SCAPI returns no shipping methods document', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getShippingMethodsForShipment.mockResolvedValueOnce({ data: undefined } as never);

        expect((await send(s, query)).body.data?.shippingMethods).toBeNull();
    });

    test('reads the session basket and ignores a client basketId', async () => {
        const s = setup();

        await send(s, '{ shippingMethods(basketId: "someone-elses") { defaultShippingMethodId } }');

        expect(s.clients.shopperBasketsV2.getShippingMethodsForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', shipmentId: 'me' } },
        });
    });

    test('is null without calling SCAPI when the session has no basket', async () => {
        const s = setup({ basketId: null });

        expect((await send(s, '{ shippingMethods(basketId: "b1") { defaultShippingMethodId } }')).body).toEqual({
            data: { shippingMethods: null },
        });
        expect(s.clients.shopperBasketsV2.getShippingMethodsForShipment).not.toHaveBeenCalled();
    });

    test('is null when the basket no longer exists', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getShippingMethodsForShipment = rejection('gone', 404);

        expect((await send(s, query)).body).toEqual({ data: { shippingMethods: null } });
    });

    test('masks any other SCAPI failure', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getShippingMethodsForShipment = rejection('db down detail', 500);

        const { body, text } = await send(s, query);

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('db down detail');
    });
});

describe('Mutation.setCheckoutEmail', () => {
    const set = (email = ' a@example.com ') =>
        `mutation { setCheckoutEmail(input: { email: "${email}" }) { basketId customerEmail } }`;

    test('sets the trimmed email on the basket', async () => {
        const s = setup();

        const { body } = await send(s, set());

        expect(body.data?.setCheckoutEmail).toEqual({ basketId: 'b1', customerEmail: 'a@example.com' });
        expect(s.clients.shopperBasketsV2.updateCustomerForBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: { email: 'a@example.com' },
        });
        expect(s.session.setBasket).toHaveBeenCalledWith(expect.objectContaining({ basketId: 'b1' }));
    });

    test('uses the session basket, not a client basketId', async () => {
        const s = setup();

        await send(
            s,
            'mutation { setCheckoutEmail(input: { basketId: "someone-elses", email: "a@example.com" }) { basketId } }'
        );

        expect(s.clients.shopperBasketsV2.updateCustomerForBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b1' } } })
        );
    });

    test('exposes no shipments or payment instruments for a basket without any', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateCustomerForBasket.mockResolvedValueOnce({ data: { basketId: 'b1' } } as never);

        const { body } = await send(
            s,
            'mutation { setCheckoutEmail(input: { email: "a@example.com" }) { shipments { shipmentId } paymentInstruments { paymentInstrumentId } } }'
        );

        expect(body.data?.setCheckoutEmail).toEqual({ shipments: [], paymentInstruments: [] });
    });

    test('exposes a null email for a basket without customer info', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateCustomerForBasket.mockResolvedValueOnce({
            data: { basketId: 'b1', customerInfo: undefined },
        } as never);

        expect((await send(s, set())).body.data?.setCheckoutEmail.customerEmail).toBeNull();
    });

    test.each([
        ['an invalid email', set('not-an-email'), { basketId: 'b1' }, 'Enter a valid email address'],
        ['a session without a basket', set(), { basketId: null }, 'There is no basket to check out'],
    ])('rejects %s without calling SCAPI', async (_name, source, sessionOptions, message) => {
        const s = setup(sessionOptions);

        const { body } = await send(s, source);

        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(body.errors?.[0]?.message).toBe(message);
        expect(s.clients.shopperBasketsV2.updateCustomerForBasket).not.toHaveBeenCalled();
        expect(s.session.setBasket).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateCustomerForBasket = rejection('boom detail');

        const { body, text } = await send(s, set());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('boom detail');
    });
});

describe('Mutation.setShippingAddress', () => {
    const set = (address: Record<string, string> = ADDRESS) =>
        `mutation { setShippingAddress(input: { address: ${addressLiteral(address)} }) { basketId shipments { shipmentId shippingMethod { id } } } }`;
    const noAppliedMethod = { shipments: [{ shipmentId: 'me', shippingAddress: ADDRESS }] };

    test('saves the normalized address and bills to it when no distinct billing address exists', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({ data: { basketId: 'b1' } } as never);

        const { body } = await send(
            s,
            set({ ...ADDRESS, firstName: ' Ada ', countryCode: 'us', address2: ' ', phone: ' 555 ' })
        );

        expect(body.errors).toBeUndefined();
        expect(s.clients.shopperBasketsV2.updateShippingAddressForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', shipmentId: 'me' }, query: { useAsBilling: true } },
            body: { ...ADDRESS, address2: undefined, phone: '555' },
        });
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).not.toHaveBeenCalled();
        expect(s.session.setBasket).toHaveBeenCalledTimes(1);
    });

    test('publishes the address result and then the method swap to the session', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingAddressForShipment.mockResolvedValueOnce({
            data: {
                ...READY,
                basketId: 'after-address',
                shipments: [{ shipmentId: 'me', shippingMethod: { id: 'gone' } }],
            },
        } as never);
        s.clients.shopperBasketsV2.updateShippingMethodForShipment.mockResolvedValueOnce({
            data: { ...READY, basketId: 'after-method' },
        } as never);

        await send(s, set());

        expect(s.session.setBasket.mock.calls.map(([basket]) => basket.basketId)).toEqual([
            'after-address',
            'after-method',
        ]);
    });

    test('rejects a session without a basket before calling SCAPI', async () => {
        const s = setup({ basketId: null });

        const { body } = await send(s, set());

        expect(body.errors?.[0]?.message).toBe('There is no basket to check out');
        expect(s.clients.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
        expect(s.clients.shopperBasketsV2.updateShippingAddressForShipment).not.toHaveBeenCalled();
    });

    test('defaults the country to US and keeps a separately chosen billing address', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getBasket.mockResolvedValueOnce({
            data: { ...READY, billingAddress: OTHER_ADDRESS },
        } as never);
        const withoutCountry: Record<string, string> = { ...ADDRESS };
        delete withoutCountry.countryCode;

        await send(s, set(withoutCountry));

        expect(s.clients.shopperBasketsV2.updateShippingAddressForShipment).toHaveBeenCalledWith(
            expect.objectContaining({
                params: { path: { basketId: 'b1', shipmentId: 'me' }, query: { useAsBilling: false } },
                body: expect.objectContaining({ countryCode: 'US' }),
            })
        );
    });

    test('swaps an applied method that no longer applies for the default method', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingAddressForShipment.mockResolvedValueOnce({
            data: { ...READY, shipments: [{ shipmentId: 'me', shippingMethod: { id: 'gone' } }] },
        } as never);

        const { body } = await send(s, set());

        expect(body.errors).toBeUndefined();
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', shipmentId: 'me' } },
            body: { id: 'std' },
        });
    });

    test('falls back to the first applicable method when the default is not applicable', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingAddressForShipment.mockResolvedValueOnce({
            data: { ...READY, ...noAppliedMethod },
        } as never);
        s.clients.shopperBasketsV2.getShippingMethodsForShipment.mockResolvedValueOnce({
            data: { defaultShippingMethodId: 'missing', applicableShippingMethods: [{ id: 'exp' }] },
        } as never);

        await send(s, set());

        expect(callBody(s.clients.shopperBasketsV2.updateShippingMethodForShipment)).toEqual({ id: 'exp' });
    });

    test('keeps the saved address when the method lookup fails or nothing applies', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingAddressForShipment.mockResolvedValue({
            data: { ...READY, ...noAppliedMethod },
        } as never);
        s.clients.shopperBasketsV2.getShippingMethodsForShipment = rejection('lookup failed');

        expect((await send(s, set())).body.errors).toBeUndefined();

        s.clients.shopperBasketsV2.getShippingMethodsForShipment = vi.fn(() => Promise.resolve({ data: {} })) as never;
        expect((await send(s, set())).body.errors).toBeUndefined();
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).not.toHaveBeenCalled();
    });

    test.each([
        ['a missing city', { ...ADDRESS, city: ' ' }],
        ['a malformed country code', { ...ADDRESS, countryCode: 'USA' }],
    ])('rejects %s without calling SCAPI', async (_name, address) => {
        const s = setup();

        expect((await send(s, set(address))).body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperBasketsV2.updateShippingAddressForShipment).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingAddressForShipment = rejection('address backend detail');

        const { body, text } = await send(s, set());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('backend detail');
    });
});

describe('Mutation.setShippingMethod', () => {
    const set = (id = ' exp ') => `mutation { setShippingMethod(input: { shippingMethodId: "${id}" }) { basketId } }`;

    test('selects the method on the default shipment', async () => {
        const s = setup();

        expect((await send(s, set())).body.data?.setShippingMethod).toEqual({ basketId: 'b1' });
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', shipmentId: 'me' } },
            body: { id: 'exp' },
        });
    });

    test('rejects a blank method without calling SCAPI', async () => {
        const s = setup();

        expect((await send(s, set(' '))).body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingMethodForShipment = rejection('nope detail');

        const { body, text } = await send(s, set());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('nope detail');
    });
});

describe('Mutation.setPaymentCard', () => {
    const set = (card: { number?: string; month?: number; year?: number; holder?: string } = {}, billing = '') =>
        `mutation { setPaymentCard(input: { cardNumber: "${card.number ?? CARD}", holder: "${card.holder ?? ' Ada L '}", expirationMonth: ${card.month ?? 12}, expirationYear: ${card.year ?? 2099}${billing} }) { basketId paymentInstruments { paymentInstrumentId paymentMethodId maskedNumber cardType } } }`;
    const b = (setup_: Setup) => setup_.clients.shopperBasketsV2;

    test('adds the card, removes the previous payment and bills to the shipping address', async () => {
        const s = setup();
        const order: string[] = [];
        for (const name of [
            'addPaymentInstrumentToBasket',
            'removePaymentInstrumentFromBasket',
            'updateBillingAddressForBasket',
        ] as const) {
            const original = b(s)[name];
            b(s)[name] = vi.fn((...args: never[]) => {
                order.push(name);
                return (original as unknown as (...call: unknown[]) => unknown)(...args);
            }) as never;
        }

        const { body, text } = await send(s, set());

        expect(body.errors).toBeUndefined();
        expect(order).toEqual([
            'addPaymentInstrumentToBasket',
            'removePaymentInstrumentFromBasket',
            'updateBillingAddressForBasket',
        ]);
        expect(b(s).addPaymentInstrumentToBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: {
                paymentMethodId: 'CREDIT_CARD',
                amount: 30,
                paymentCard: {
                    cardType: 'Visa',
                    holder: 'Ada L',
                    maskedNumber: '************1111',
                    expirationMonth: 12,
                    expirationYear: 2099,
                },
            },
        });
        expect(b(s).removePaymentInstrumentFromBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', paymentInstrumentId: 'pi1' } },
        });
        expect(callBody(b(s).updateBillingAddressForBasket)).toEqual(ADDRESS);
        // After the add, after the removal, and the final billing result.
        expect(s.session.setBasket).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(Object.values(b(s)).flatMap((mock) => (mock as Mock).mock.calls))).not.toContain(CARD);
        expect(text).not.toContain(CARD);
    });

    test('bills to the given billing address and accepts a card with separators', async () => {
        const s = setup();

        await send(s, set({ number: '4111 1111-1111 1111' }, `, billingAddress: ${addressLiteral(OTHER_ADDRESS)}`));

        expect(callBody(b(s).updateBillingAddressForBasket)).toEqual(
            expect.objectContaining({ address1: '9 Other Rd' })
        );
    });

    test('accepts a card whose doubled digits exceed 9 in the checksum', async () => {
        const s = setup();

        const { body } = await send(s, set({ number: '4012888888881881' }));

        expect(body.errors).toBeUndefined();
        expect(b(s).addPaymentInstrumentToBasket).toHaveBeenCalled();
    });

    test('adds the card to a basket without payment instruments and removes nothing', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { ...READY, paymentInstruments: undefined } } as never);

        const { body } = await send(s, set());

        expect(body.errors).toBeUndefined();
        expect(b(s).removePaymentInstrumentFromBasket).not.toHaveBeenCalled();
    });

    test('charges 0 and removes nothing for a basket without a total or instrument ids', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({
            data: { ...READY, orderTotal: undefined, paymentInstruments: [{ paymentMethodId: 'CREDIT_CARD' }] },
        } as never);

        const { body } = await send(s, set());

        expect(body.errors).toBeUndefined();
        expect(callBody(b(s).addPaymentInstrumentToBasket)).toMatchObject({ amount: 0 });
        expect(b(s).removePaymentInstrumentFromBasket).not.toHaveBeenCalled();
    });

    test('keeps the payment instruments when the billing response omits them', async () => {
        const s = setup();
        b(s).updateBillingAddressForBasket.mockResolvedValueOnce({ data: { basketId: 'b1' } } as never);
        b(s).removePaymentInstrumentFromBasket.mockResolvedValueOnce({
            data: { ...READY, paymentInstruments: [{ paymentInstrumentId: 'new', paymentMethodId: 'CREDIT_CARD' }] },
        } as never);

        const { body } = await send(s, set());

        expect(body.data?.setPaymentCard.paymentInstruments).toEqual([
            { paymentInstrumentId: 'new', paymentMethodId: 'CREDIT_CARD', maskedNumber: null, cardType: null },
        ]);
    });

    test.each([
        ['a card failing the checksum', set({ number: '4111111111111112' })],
        ['a non-numeric card', set({ number: 'abcd' })],
        ['a blank holder', set({ holder: ' ' })],
        ['an invalid month', set({ month: 13 })],
        ['an out-of-range year', set({ year: 1999 })],
        ['an expired card', set({ month: 1, year: 2020 })],
        [
            'a malformed billing address',
            set(
                {},
                ', billingAddress: { firstName: "A", lastName: "B", address1: "x", city: "", stateCode: "CA", postalCode: "1" }'
            ),
        ],
    ])('rejects %s without calling SCAPI or echoing the card', async (_name, source) => {
        const s = setup();

        const { body, text } = await send(s, source);

        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(b(s).addPaymentInstrumentToBasket).not.toHaveBeenCalled();
        expect(b(s).getBasket).not.toHaveBeenCalled();
        expect(text).not.toContain(CARD);
    });

    describe('card expiry in the current year', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        test.each([
            [5, 'The card has expired'],
            [6, undefined],
            [7, undefined],
        ])('with expiry month %i and today in June 2030', async (month, message) => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date('2030-06-15T12:00:00'));
            const s = setup();

            const { body } = await send(s, set({ month, year: 2030 }));

            expect(body.errors?.[0]?.message).toBe(message);
            expect(b(s).addPaymentInstrumentToBasket).toHaveBeenCalledTimes(message ? 0 : 1);
        });
    });

    test('reports CHECKOUT_INCOMPLETE when no shipping or billing address exists', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { basketId: 'b1', shipments: [{ shipmentId: 'me' }] } } as never);

        const { body } = await send(s, set());

        expect(body.errors?.[0]?.extensions).toMatchObject({ code: 'CHECKOUT_INCOMPLETE', step: 'shippingAddress' });
        expect(b(s).addPaymentInstrumentToBasket).not.toHaveBeenCalled();
    });

    test('reports UNSUPPORTED_CARD when no payment method accepts the card', async () => {
        const s = setup();
        b(s).getPaymentMethodsForBasket.mockResolvedValueOnce({ data: { applicablePaymentMethods: [] } } as never);

        const { body, text } = await send(s, set());

        expect(body.errors?.[0]?.extensions?.code).toBe('UNSUPPORTED_CARD');
        expect(b(s).addPaymentInstrumentToBasket).not.toHaveBeenCalled();
        expect(text).not.toContain(CARD);
    });

    test('refuses to replace more than two existing payment instruments', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({
            data: {
                ...READY,
                paymentInstruments: ['a', 'b', 'c'].map((paymentInstrumentId) => ({ paymentInstrumentId })),
            },
        } as never);

        expect((await send(s, set())).body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(b(s).addPaymentInstrumentToBasket).not.toHaveBeenCalled();
    });

    test('masks a SCAPI failure without echoing the card number', async () => {
        const s = setup();
        b(s).addPaymentInstrumentToBasket = rejection(`400 invalid card ${CARD}`);

        const { body, text } = await send(s, set());

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain(CARD);
        expect(text).not.toContain('invalid card');
    });
});

describe('Mutation.placeOrder', () => {
    const place = 'mutation { placeOrder { orderNo orderToken status } }';
    const b = (setup_: Setup) => setup_.clients.shopperBasketsV2;

    test('recalculates the basket and creates the order', async () => {
        const s = setup();

        const { body } = await send(s, place);

        expect(body.errors).toBeUndefined();
        expect(body.data?.placeOrder).toEqual({ orderNo: '0001', orderToken: 'tok', status: 'created' });
        expect(b(s).updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: { currency: 'USD' },
        });
        expect(s.clients.shopperOrders.createOrder).toHaveBeenCalledWith({ params: {}, body: { basketId: 'b1' } });
        expect(b(s).updatePaymentInstrumentInBasket).not.toHaveBeenCalled();
    });

    test("recalculates in the site's currency when the basket carries none", async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { ...READY, currency: undefined } } as never);

        const { body } = await send(s, place, SAME_ORIGIN, 'EUR');

        expect(body.errors).toBeUndefined();
        expect(b(s).updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: { currency: 'EUR' },
        });
    });

    test('keeps the basket currency over the site currency', async () => {
        const s = setup();

        await send(s, place, SAME_ORIGIN, 'EUR');

        expect(b(s).updateBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1' } },
            body: { currency: 'USD' },
        });
    });

    test('charges the recalculated total when it differs from the payment amount', async () => {
        const s = setup();
        b(s).updateBasket.mockResolvedValueOnce({ data: { ...READY, orderTotal: 33 } } as never);

        await send(s, place);

        expect(b(s).updatePaymentInstrumentInBasket).toHaveBeenCalledWith({
            params: { path: { basketId: 'b1', paymentInstrumentId: 'pi1' } },
            body: { amount: 33 },
        });
        expect(s.clients.shopperOrders.createOrder).toHaveBeenCalled();
    });

    test.each([
        ['an empty basket', { productItems: [] }, 'BAD_USER_INPUT', undefined],
        ['a missing email', { customerInfo: {} }, 'CHECKOUT_INCOMPLETE', 'contactInfo'],
        [
            'a missing shipping address',
            { shipments: [{ shipmentId: 'me', shippingMethod: { id: 's' } }] },
            'CHECKOUT_INCOMPLETE',
            'shippingAddress',
        ],
        [
            'a missing shipping method',
            { shipments: [{ shipmentId: 'me', shippingAddress: ADDRESS }] },
            'CHECKOUT_INCOMPLETE',
            'shippingOptions',
        ],
        ['no payment', { paymentInstruments: [] }, 'CHECKOUT_INCOMPLETE', 'payment'],
        [
            'two payment instruments',
            { paymentInstruments: [{ paymentInstrumentId: 'a' }, { paymentInstrumentId: 'b' }] },
            'CHECKOUT_INCOMPLETE',
            'payment',
        ],
        ['an incomplete billing address', { billingAddress: { firstName: 'A' } }, 'CHECKOUT_INCOMPLETE', 'payment'],
    ])('rejects %s without creating an order', async (_name, overrides, code, step) => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { ...READY, ...overrides } } as never);

        const { body } = await send(s, place);

        expect(body.errors?.[0]?.extensions).toMatchObject({ code, ...(step ? { step } : {}) });
        expect(b(s).updateBasket).not.toHaveBeenCalled();
        expect(s.clients.shopperOrders.createOrder).not.toHaveBeenCalled();
    });

    test('ignores shipments that no product item references', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({
            data: { ...READY, shipments: [...READY.shipments, { shipmentId: 'idle' }] },
        } as never);

        const { body } = await send(s, place);

        expect(body.errors).toBeUndefined();
        expect(s.clients.shopperOrders.createOrder).toHaveBeenCalled();
    });

    test('treats items and shipments without an id as the default shipment', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({
            data: {
                ...READY,
                productItems: [{ itemId: 'i1' }],
                shipments: [{ shippingAddress: ADDRESS, shippingMethod: { id: 'std' } }],
            },
        } as never);

        const { body } = await send(s, place);

        expect(body.errors).toBeUndefined();
        expect(s.clients.shopperOrders.createOrder).toHaveBeenCalled();
    });

    test.each([
        ['has no shipments', { shipments: undefined }],
        ['has an empty shipment list', { shipments: [] }],
        [
            'has items without a shipment id but no default shipment',
            { productItems: [{ itemId: 'i1' }], shipments: [] },
        ],
        ['has an id-less shipment without an address', { productItems: [{ itemId: 'i1' }], shipments: [{}] }],
        ['has an item in a shipment that is not in the basket', { productItems: [{ itemId: 'i1', shipmentId: 'x' }] }],
    ])('requires a shipping address when the basket %s', async (_name, overrides) => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { ...READY, ...overrides } } as never);

        const { body } = await send(s, place);

        expect(body.errors?.[0]?.extensions).toMatchObject({ code: 'CHECKOUT_INCOMPLETE', step: 'shippingAddress' });
        expect(s.clients.shopperOrders.createOrder).not.toHaveBeenCalled();
    });

    test('names the payment step for a basket without payment', async () => {
        const s = setup();
        b(s).getBasket.mockResolvedValueOnce({ data: { ...READY, paymentInstruments: undefined } } as never);

        const { body } = await send(s, place);

        expect(body.errors?.[0]?.extensions).toMatchObject({ code: 'CHECKOUT_INCOMPLETE', step: 'payment' });
        expect(s.clients.shopperOrders.createOrder).not.toHaveBeenCalled();
    });

    test('rechecks readiness after recalculation', async () => {
        const s = setup();
        b(s).updateBasket.mockResolvedValueOnce({ data: { ...READY, paymentInstruments: [] } } as never);

        expect((await send(s, place)).body.errors?.[0]?.extensions).toMatchObject({ step: 'payment' });
        expect(s.clients.shopperOrders.createOrder).not.toHaveBeenCalled();
    });

    test('skips payment adjustment when the recalculated basket has no instrument id or total', async () => {
        const s = setup();
        b(s).updateBasket.mockResolvedValueOnce({
            data: { ...READY, orderTotal: undefined, paymentInstruments: [{ paymentMethodId: 'CREDIT_CARD' }] },
        } as never);

        expect((await send(s, place)).body.errors).toBeUndefined();
        expect(b(s).updatePaymentInstrumentInBasket).not.toHaveBeenCalled();
    });

    test('rejects a session without a basket', async () => {
        const s = setup({ basketId: null });

        const { body } = await send(s, 'mutation { placeOrder(input: { basketId: "b1" }) { orderNo } }');

        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(body.errors?.[0]?.message).toBe('There is no basket to check out');
        expect(b(s).getBasket).not.toHaveBeenCalled();
    });

    test('clears the session basket once the order exists, and keeps it when ordering fails', async () => {
        const s = setup();
        await send(s, place);
        expect(s.session.clearBasket).toHaveBeenCalledTimes(1);
        expect(s.session.basketId()).toBeNull();

        const failing = setup();
        failing.clients.shopperOrders.createOrder = rejection('payment declined detail');
        await send(failing, place);
        expect(failing.session.clearBasket).not.toHaveBeenCalled();
        expect(failing.session.basketId()).toBe('b1');
    });

    test('masks a SCAPI failure', async () => {
        const s = setup();
        s.clients.shopperOrders.createOrder = rejection('payment declined detail');

        const { body, text } = await send(s, place);

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(text).not.toContain('declined detail');
    });
});

describe('SCAPI 4xx errors', () => {
    test('surface as coded errors with a fixed message, never SCAPI detail', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateShippingMethodForShipment = vi.fn(() =>
            Promise.reject(apiError(409, { detail: 'Shipping method no longer applies' }))
        );

        const { body } = await send(
            s,
            'mutation { setShippingMethod(input: { shippingMethodId: "std" }) { basketId } }'
        );

        expect(body.errors?.[0]?.message).toBe('Conflict.');
        expect(body.errors?.[0]?.extensions).toMatchObject({ code: 'CONFLICT', scapi: { status: 409 } });
        expect(JSON.stringify(body)).not.toContain('no longer applies');
    });

    test('keep a declined order coded and the session basket in place', async () => {
        const s = setup();
        s.clients.shopperOrders.createOrder = rejection('Payment declined', 422);

        const { body } = await send(s, 'mutation { placeOrder { orderNo } }');

        expect(body.errors?.[0]?.extensions?.code).toBe('UNPROCESSABLE');
        expect(s.session.clearBasket).not.toHaveBeenCalled();
    });
});

describe('mutations of one operation', () => {
    test('run in order, the second reading the basket the first published', async () => {
        const s = setup({ basketId: 'b1' });
        const baskets = s.clients.shopperBasketsV2;
        baskets.updateCustomerForBasket = vi.fn(() => {
            s.session.setBasket({ basketId: 'b2' });
            return Promise.resolve({ data: { ...READY, basketId: 'b2' } });
        });

        await send(
            s,
            'mutation { a: setCheckoutEmail(input: { email: "a@example.com" }) { basketId } b: setShippingMethod(input: { shippingMethodId: "std" }) { basketId } }'
        );

        expect(baskets.updateShippingMethodForShipment).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b2', shipmentId: 'me' } } })
        );
    });
});

describe('basket access', () => {
    test('a 403 on a step reads as NOT_FOUND and publishes nothing', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateCustomerForBasket = rejection('foreign', 403);

        const { body, text } = await send(
            s,
            'mutation { setCheckoutEmail(input: { email: "a@example.com" }) { basketId } }'
        );

        expect(body.errors?.[0]?.message).toBe('Not found.');
        expect(body.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
        expect(text).not.toContain('foreign');
        expect(s.session.setBasket).not.toHaveBeenCalled();
    });

    test('shippingMethods is null when SCAPI refuses the basket with 403', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.getShippingMethodsForShipment = rejection('foreign', 403);

        expect((await send(s, '{ shippingMethods { defaultShippingMethodId } }')).body).toEqual({
            data: { shippingMethods: null },
        });
    });

    test('fails without publishing when SCAPI answers a step without a basket', async () => {
        const s = setup();
        s.clients.shopperBasketsV2.updateCustomerForBasket = vi.fn(() => Promise.resolve({ data: undefined })) as never;

        const { body } = await send(s, 'mutation { setCheckoutEmail(input: { email: "a@example.com" }) { basketId } }');

        expect(body.errors?.[0]?.message).toBe('Unexpected error.');
        expect(s.session.setBasket).not.toHaveBeenCalled();
    });
});

describe('request abort', () => {
    test('stops a multi-step mutation before its next SCAPI call', async () => {
        const s = setup();
        const controller = new AbortController();
        s.clients.shopperBasketsV2.getBasket = vi.fn(() => {
            controller.abort();
            return Promise.resolve({ data: READY });
        });

        await Promise.resolve(
            s.yoga.fetch(
                'http://localhost/en-US/api/graphql',
                {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
                    body: JSON.stringify({ query: 'mutation { placeOrder { orderNo } }' }),
                    signal: controller.signal,
                },
                { routerContext: createRouterContext() }
            )
        ).catch(() => null);

        expect(s.clients.shopperBasketsV2.updateBasket).not.toHaveBeenCalled();
        expect(s.clients.shopperOrders.createOrder).not.toHaveBeenCalled();
    });
});

describe('mutation request checks', () => {
    const mutations = {
        setCheckoutEmail: 'mutation { setCheckoutEmail(input: { email: "a@example.com" }) { basketId } }',
        setShippingAddress: `mutation { setShippingAddress(input: { address: ${addressLiteral(ADDRESS)} }) { basketId } }`,
        setShippingMethod: 'mutation { setShippingMethod(input: { shippingMethodId: "std" }) { basketId } }',
        setPaymentCard: `mutation { setPaymentCard(input: { cardNumber: "${CARD}", holder: "A", expirationMonth: 12, expirationYear: 2099 }) { basketId } }`,
        placeOrder: 'mutation { placeOrder { orderNo } }',
    };
    const calls = (s: Setup) => [
        ...Object.values(s.clients.shopperBasketsV2),
        ...Object.values(s.clients.shopperOrders),
    ];

    test.each(Object.entries(mutations))('%s is rejected without an Origin header', async (_name, source) => {
        const s = setup();

        const { status, text } = await send(s, source, {});

        expect(status).toBe(403);
        expect(text).not.toContain(CARD);
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });

    test.each(Object.entries(mutations))('%s is rejected from a foreign origin', async (_name, source) => {
        const s = setup();

        const { status, text } = await send(s, source, { origin: 'https://evil.example' });

        expect(status).toBe(403);
        expect(text).not.toContain(CARD);
        for (const call of calls(s)) expect(call).not.toHaveBeenCalled();
    });
});

describe('in-process execution', () => {
    const mutation = parse(
        'mutation { setShippingMethod(input: { shippingMethodId: "std" }) { basketId } }'
    ) as unknown as InProcessDocument<{ setShippingMethod: { basketId: string } }, Record<string, never>>;
    const args = (method: string) => ({
        request: new Request('http://localhost/checkout', { method }),
        context: createRouterContext(),
    });

    test('runs a mutation from a POST action and rejects it from a GET loader', async () => {
        const s = setup();
        const execute = createExecutor(s.yoga);

        expect((await execute(args('POST'), { query: mutation })).data).toEqual({
            setShippingMethod: { basketId: 'b1' },
        });
        await expect(execute(args('GET'), { query: mutation })).rejects.toThrow(/not allowed in GET/);
        expect(s.clients.shopperBasketsV2.updateShippingMethodForShipment).toHaveBeenCalledTimes(1);
    });
});

describe('bearer sessions', () => {
    const bearer = { mode: 'bearer' as const };
    const calls = (s: Setup) => s.clients.shopperBasketsV2;

    test('Query.shippingMethods reads the named basket and is null without one', async () => {
        const s = setup(bearer);

        const named = await send(s, '{ shippingMethods(basketId: " client-1 ") { defaultShippingMethodId } }', {});
        const none = await send(s, '{ shippingMethods { defaultShippingMethodId } }', {});

        expect(named.body.errors).toBeUndefined();
        expect(calls(s).getShippingMethodsForShipment).toHaveBeenCalledWith({
            params: { path: { basketId: 'client-1', shipmentId: 'me' } },
        });
        expect(none.body.data?.shippingMethods).toBeNull();
    });

    test('setCheckoutEmail works on the named basket', async () => {
        const s = setup(bearer);

        const { body } = await send(
            s,
            'mutation { setCheckoutEmail(input: { email: "a@example.com", basketId: "client-1" }) { basketId } }'
        );

        expect(body.errors).toBeUndefined();
        expect(calls(s).updateCustomerForBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'client-1' } } })
        );
    });

    test('a checkout mutation without a basketId fails as bad input', async () => {
        const s = setup(bearer);

        const { body } = await send(s, 'mutation { setCheckoutEmail(input: { email: "a@example.com" }) { basketId } }');

        expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
        expect(body.errors?.[0]?.message).toBe('There is no basket to check out');
        expect(calls(s).updateCustomerForBasket).not.toHaveBeenCalled();
    });

    test('cookie sessions ignore a client basketId', async () => {
        const s = setup();

        await send(
            s,
            'mutation { setCheckoutEmail(input: { email: "a@example.com", basketId: "other" }) { basketId } }'
        );

        expect(calls(s).updateCustomerForBasket).toHaveBeenCalledWith(
            expect.objectContaining({ params: { path: { basketId: 'b1' } } })
        );
    });

    test('placeOrder orders the named basket and tracks none', async () => {
        const s = setup(bearer);

        const { body } = await send(s, 'mutation { placeOrder(input: { basketId: "client-1" }) { orderNo } }');

        expect(body.errors).toBeUndefined();
        expect(body.data?.placeOrder).toEqual({ orderNo: '0001' });
        expect(s.clients.shopperOrders.createOrder).toHaveBeenCalledWith({
            params: {},
            body: { basketId: 'client-1' },
        });
        expect(s.session.basketId()).toBeNull();
    });
});
