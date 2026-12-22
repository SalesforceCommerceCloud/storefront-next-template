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

import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { removeBasketPaymentSelection } from './remove-basket-payment.server';
import type { ShopperBasketsV2 } from '@/scapi';
const mock = vi.hoisted(() => ({
    read: vi.fn(),
    methods: vi.fn(),
    remove: vi.fn(),
    resource: vi.fn(),
    owner: 'shopper',
    usid: 'session',
}));
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: () => ({
        shopperBasketsV2: {
            getBasket: mock.read,
            getPaymentMethodsForBasket: mock.methods,
            removePaymentInstrumentFromBasket: mock.remove,
        },
    }),
}));
vi.mock('@/middlewares/auth.server', () => ({
    getAuth: () => ({ usid: mock.usid, authMode: 'client-context-token', userType: 'guest' }),
}));
vi.mock('@/lib/auth/session-customer-id.server', () => ({ getSessionCustomerId: () => mock.owner }));
vi.mock('@/middlewares/basket.server', async () => {
    const { createContext } = await import('react-router');
    return { getBasket: mock.resource, basketMetadataContext: createContext(null) };
});
let basket: ShopperBasketsV2.schemas['Basket'];
let context: RouterContextProvider;
function required<T>(value: T | undefined | null): T {
    if (value === undefined || value === null) throw new Error('Missing test fixture');
    return value;
}
beforeEach(() => {
    vi.clearAllMocks();
    mock.owner = 'shopper';
    mock.usid = 'session';
    context = new RouterContextProvider();
    basket = {
        basketId: 'basket',
        currency: 'GBP',
        lastModified: 'version',
        customerInfo: { customerId: 'shopper', email: '' },
        productItems: [{ itemId: 'line', productId: 'sku', quantity: 2 }],
        couponItems: [{ code: 'COUPON' }],
        paymentInstruments: [
            {
                paymentInstrumentId: 'card',
                paymentMethodId: 'CREDIT_CARD',
                amount: 10,
                paymentCard: { maskedNumber: '************1111', numberLastDigits: '1111', cardType: 'Visa' },
            },
        ],
    };
    mock.resource.mockImplementation(() => Promise.resolve({ snapshot: { basketId: 'basket' } }));
    mock.read.mockImplementation(() => Promise.resolve({ data: structuredClone(basket) }));
    mock.methods.mockResolvedValue({
        data: { applicablePaymentMethods: [{ id: 'CREDIT_CARD', paymentProcessorId: 'BASIC_CREDIT' }] },
    });
    mock.remove.mockImplementation(async () => {
        await Promise.resolve();
        basket.paymentInstruments = [];
        return { data: structuredClone(basket) };
    });
});
async function review() {
    return removeBasketPaymentSelection(context, { intent: 'review' });
}
it('reviews without writes and removes only the reviewed native basket selection', async () => {
    const before = structuredClone(basket);
    const reviewed = await review();
    expect(reviewed.removed).toBe(false);
    expect(mock.remove).not.toHaveBeenCalled();
    expect(basket).toEqual(before);
    const result = await removeBasketPaymentSelection(context, { intent: 'remove', reviewedVersion: reviewed.version });
    expect(result.removed).toBe(true);
    expect(mock.remove).toHaveBeenCalledExactlyOnceWith({
        params: { path: { basketId: 'basket', paymentInstrumentId: 'card' } },
        signal: undefined,
    });
    expect(basket.productItems).toEqual(before.productItems);
    expect(basket.couponItems).toEqual(before.couponItems);
    expect(mock.resource).toHaveBeenCalledWith(context, { ensureBasket: false });
});
it.each(['quantity', 'identity', 'payment'])('rejects stale %s without a DELETE', async (change) => {
    const reviewed = await review();
    if (change === 'quantity') required(basket.productItems?.[0]).quantity = 3;
    if (change === 'identity') mock.owner = 'other';
    if (change === 'payment') required(basket.paymentInstruments?.[0]).amount = 11;
    await expect(
        removeBasketPaymentSelection(context, { intent: 'remove', reviewedVersion: reviewed.version })
    ).rejects.toMatchObject({ code: 'PAYMENT_SELECTION_STALE' });
    expect(mock.remove).not.toHaveBeenCalled();
});
it.each(['provider', 'token', 'split', 'authorization'])('protects %s payment state', async (kind) => {
    if (kind === 'provider')
        mock.methods.mockResolvedValue({
            data: { applicablePaymentMethods: [{ id: 'CREDIT_CARD', paymentProcessorId: 'EXTERNAL' }] },
        });
    if (kind === 'token')
        Object.assign(required(required(basket.paymentInstruments?.[0]).paymentCard), {
            creditCardToken: 'provider-token',
        });
    if (kind === 'authorization')
        Object.assign(required(basket.paymentInstruments?.[0]), { paymentTransaction: { transactionId: 'auth' } });
    if (kind === 'split')
        required(basket.paymentInstruments).push({
            paymentInstrumentId: 'gift',
            paymentMethodId: 'GIFT_CERTIFICATE',
            amount: 2,
        });
    await expect(review()).rejects.toMatchObject({ code: 'PAYMENT_SELECTION_PROTECTED' });
    expect(mock.remove).not.toHaveBeenCalled();
});
it('inspects an interrupted successful deletion once without replay', async () => {
    const reviewed = await review();
    mock.remove.mockImplementation(async () => {
        await Promise.resolve();
        basket.paymentInstruments = [];
        throw new Error('lost response');
    });
    expect(
        (await removeBasketPaymentSelection(context, { intent: 'remove', reviewedVersion: reviewed.version })).removed
    ).toBe(true);
    expect(mock.remove).toHaveBeenCalledTimes(1);
});
it('does not report success for an uncertain or content-changing deletion', async () => {
    const reviewed = await review();
    mock.remove.mockImplementation(async () => {
        await Promise.resolve();
        throw new Error('lost response');
    });
    await expect(
        removeBasketPaymentSelection(context, { intent: 'remove', reviewedVersion: reviewed.version })
    ).rejects.toMatchObject({ code: 'PAYMENT_SELECTION_UNVERIFIED' });
    expect(mock.remove).toHaveBeenCalledTimes(1);
});
it('checks for basket edits during the methods lookup', async () => {
    const reviewed = await review();
    mock.methods.mockImplementation(async () => {
        await Promise.resolve();
        required(basket.productItems?.[0]).quantity = 9;
        return { data: { applicablePaymentMethods: [{ id: 'CREDIT_CARD', paymentProcessorId: 'BASIC_CREDIT' }] } };
    });
    await expect(
        removeBasketPaymentSelection(context, { intent: 'remove', reviewedVersion: reviewed.version })
    ).rejects.toMatchObject({ code: 'PAYMENT_SELECTION_STALE' });
    expect(mock.remove).not.toHaveBeenCalled();
});
it('aborts before any work and treats an already removed selection as inspected', async () => {
    const signal = AbortSignal.abort();
    await expect(removeBasketPaymentSelection(context, { intent: 'review', signal })).rejects.toBeDefined();
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.remove).not.toHaveBeenCalled();
    basket.paymentInstruments = [];
    expect((await review()).removed).toBe(true);
    expect(mock.remove).not.toHaveBeenCalled();
});
