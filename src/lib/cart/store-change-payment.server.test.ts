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

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { createApiClients } from '@/lib/api-clients.server';
import {
    prepareStoreChangePaymentReset,
    StoreChangePaymentResetRequired,
    StoreChangePaymentBlocked,
} from './store-change-payment.server';
import type { ShopperBasketsV2 } from '@/scapi';
vi.mock('@salesforce/storefront-next-runtime/config', () => ({ getConfig: vi.fn() }));
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(),
}));
const methods = vi.fn(),
    remove = vi.fn();
let basket: ShopperBasketsV2.schemas['Basket'];
const nativeContext = { assignmentQualifiers: { store: 'A' } };
function required<T>(value: T | undefined | null): T {
    if (value === undefined || value === null) throw new Error('Missing test state');
    return value;
}
const context = new RouterContextProvider();
const input = () => ({
    basket: structuredClone(basket),
    version: 'native-version',
    candidate: { id: 'B', name: 'Store B', fulfillmentMode: 'pickup' },
});
const read = () => Promise.resolve({ basket: structuredClone(basket), nativeContext });
beforeEach(() => {
    vi.clearAllMocks();
    basket = {
        basketId: 'owned-basket',
        currency: 'GBP',
        productItems: [{ itemId: 'paid', productId: 'sku', quantity: 1 }],
        paymentInstruments: [
            {
                paymentInstrumentId: 'card',
                paymentMethodId: 'CREDIT_CARD',
                amount: 12,
                paymentCard: { maskedNumber: '************1111', cardType: 'Visa', numberLastDigits: '1111' },
            },
        ],
    };
    vi.mocked(getConfig).mockReturnValue({
        features: {
            shopperContext: {
                storeSelection: { confirmedChanges: { unsubmittedCardProcessors: { CREDIT_CARD: 'BASIC_CREDIT' } } },
            },
        },
    } as never);
    methods.mockResolvedValue({
        data: { applicablePaymentMethods: [{ id: 'CREDIT_CARD', paymentProcessorId: 'BASIC_CREDIT' }] },
    });
    remove.mockImplementation(async () => {
        await Promise.resolve();
        basket.paymentInstruments = [];
        return { data: structuredClone(basket) };
    });
    vi.mocked(createApiClients).mockReturnValue({
        shopperBasketsV2: { getPaymentMethodsForBasket: methods, removePaymentInstrumentFromBasket: remove },
    } as never);
});
afterEach(() => vi.unstubAllEnvs());
async function challenge() {
    const before = structuredClone(basket);
    const result = await prepareStoreChangePaymentReset(context, input()).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(StoreChangePaymentResetRequired);
    expect(basket).toEqual(before);
    expect(remove).not.toHaveBeenCalled();
    return (result as StoreChangePaymentResetRequired).version;
}
it('preserves active state until explicit confirmation, then clears only the basket card selection', async () => {
    const reviewedVersion = await challenge();
    const reset = await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion });
    const paid = structuredClone(basket.productItems);
    expect(reset).not.toBeNull();
    const result = await required(reset)(read);
    expect(result.paymentInstruments).toEqual([]);
    expect(result.productItems).toEqual(paid);
    expect(nativeContext.assignmentQualifiers.store).toBe('A');
    expect(remove).toHaveBeenCalledTimes(1);
});
it.each([
    { confirmed: true, reviewedVersion: 'stale-native-version' },
    { confirmed: true },
    { confirmed: false, reviewedVersion: 'native-version' },
    { reviewedVersion: 'native-version' },
])('requires both explicit acknowledgement and the current reviewed version: %j', async (confirmation) => {
    const reviewedVersion = await challenge();
    await expect(prepareStoreChangePaymentReset(context, { ...input(), ...confirmation })).rejects.toMatchObject({
        version: reviewedVersion,
    });
    expect(remove).not.toHaveBeenCalled();
});
it('rejects provider payment metadata even with a previously valid confirmation', async () => {
    const reviewedVersion = await challenge();
    required(basket.paymentInstruments?.[0]).paymentReference = {};
    await expect(
        prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion })
    ).rejects.toBeInstanceOf(StoreChangePaymentBlocked);
    expect(remove).not.toHaveBeenCalled();
});
it('keeps the existing restriction when merchant policy is missing', async () => {
    vi.mocked(getConfig).mockReturnValue({ features: { shopperContext: {} } } as never);
    await expect(prepareStoreChangePaymentReset(context, input())).rejects.toBeInstanceOf(StoreChangePaymentBlocked);
    expect(methods).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});
it('inspects one uncertain delete response without replay', async () => {
    const reviewedVersion = await challenge();
    const reset = await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion });
    remove.mockImplementation(async () => {
        await Promise.resolve();
        basket.paymentInstruments = [];
        throw new Error('response lost');
    });
    await expect(required(reset)(read)).resolves.toMatchObject({ paymentInstruments: [] });
    expect(remove).toHaveBeenCalledTimes(1);
});
it('stops when deletion is unverified and does not retry it', async () => {
    const reviewedVersion = await challenge();
    const reset = await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion });
    remove.mockRejectedValue(new Error('write failed'));
    await expect(required(reset)(read)).rejects.toThrow('write failed');
    expect(remove).toHaveBeenCalledTimes(1);
});
it('rejects a purchased-item change observed during reset without rollback or another write', async () => {
    const reviewedVersion = await challenge();
    const reset = await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion });
    remove.mockImplementation(async () => {
        await Promise.resolve();
        basket.paymentInstruments = [];
        required(basket.productItems?.[0]).quantity = 2;
        return { data: basket };
    });
    await expect(required(reset)(read)).rejects.toMatchObject({ code: 'STORE_CART_UNVERIFIED' });
    expect(remove).toHaveBeenCalledTimes(1);
});

it('does not mark a write when the last payment-reset read rejects, and marks the actual delete attempt', async () => {
    const reviewedVersion = await challenge();
    const onWriteAttempt = vi.fn();
    const reset = required(
        await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion, onWriteAttempt })
    );
    const stale = structuredClone(basket);
    required(stale.productItems?.[0]).quantity = 2;
    await expect(reset(() => Promise.resolve({ basket: stale, nativeContext }))).rejects.toMatchObject({
        code: 'STORE_CART_STALE',
    });
    expect(onWriteAttempt).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    remove.mockImplementationOnce(async () => {
        await Promise.resolve();
        expect(onWriteAttempt).toHaveBeenCalledOnce();
        basket.paymentInstruments = [];
    });
    await reset(read);
    expect(remove).toHaveBeenCalledOnce();
});

it('can clear an eligible basket card without a signing key or SLAS secret', async () => {
    vi.stubEnv('COMMERCE_API_SLAS_SECRET', '');
    const reviewedVersion = await challenge();
    const reset = await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion });
    await expect(required(reset)(read)).resolves.toMatchObject({ paymentInstruments: [] });
    expect(remove).toHaveBeenCalledOnce();
});
it('blocks an empty merchant allowlist without reading payment methods', async () => {
    vi.mocked(getConfig).mockReturnValue({
        features: { shopperContext: { storeSelection: { confirmedChanges: { unsubmittedCardProcessors: {} } } } },
    } as never);
    await expect(prepareStoreChangePaymentReset(context, input())).rejects.toBeInstanceOf(StoreChangePaymentBlocked);
    expect(methods).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

it('forwards the request signal to payment eligibility and card removal', async () => {
    const { signal } = new AbortController();
    const reset = await prepareStoreChangePaymentReset(context, {
        ...input(),
        confirmed: true,
        reviewedVersion: await challenge(),
        signal,
    });
    await required(reset)(read);
    expect(methods).toHaveBeenCalledWith(expect.objectContaining({ signal }));
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ signal }));
});
it('does not read payment methods or remove a card after preflight cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
        prepareStoreChangePaymentReset(context, { ...input(), signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(methods).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

it.each([
    { id: 'C', name: 'Store C', fulfillmentMode: 'pickup' },
    { id: 'B', name: 'Store B', fulfillmentMode: 'delivery' },
    { id: 'B', name: 'Store B', fulfillmentMode: 'pickup', inventoryId: 'different-list' },
])('requires fresh consent when the destination changes: %j', async (candidate) => {
    const reviewedVersion = await challenge();
    await expect(
        prepareStoreChangePaymentReset(context, { ...input(), candidate, confirmed: true, reviewedVersion })
    ).rejects.toBeInstanceOf(StoreChangePaymentResetRequired);
    expect(remove).not.toHaveBeenCalled();
});

it('permits native repricing after context save while preserving purchased content and the acknowledged card', async () => {
    const reviewedVersion = await challenge();
    const reset = required(
        await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion })
    );
    basket.orderTotal = 9;
    basket = { ...basket, lastModified: 'context-repriced' };
    required(basket.productItems?.[0]).price = 9;
    required(basket.paymentInstruments?.[0]).amount = 9;
    await expect(reset(read)).resolves.toMatchObject({ paymentInstruments: [] });
    expect(remove).toHaveBeenCalledOnce();
});
it('rejects a changed card or native processor on the final read before removal', async () => {
    const reviewedVersion = await challenge();
    const reset = required(
        await prepareStoreChangePaymentReset(context, { ...input(), confirmed: true, reviewedVersion })
    );
    required(basket.paymentInstruments?.[0]).paymentCard = {
        maskedNumber: '************9999',
        cardType: 'Visa',
        numberLastDigits: '9999',
    };
    await expect(reset(read)).rejects.toMatchObject({ code: 'STORE_CART_STALE' });
    expect(remove).not.toHaveBeenCalled();
});
