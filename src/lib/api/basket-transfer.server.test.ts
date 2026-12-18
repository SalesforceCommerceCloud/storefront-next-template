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
import { describe, expect, test, vi } from 'vitest';
import { recalculateBasket, resolveBasketCurrency, transferGuestBasket } from './basket-transfer.server';

const site = { currency: 'EUR', site: { defaultCurrency: 'GBP' } };

describe('resolveBasketCurrency', () => {
    test('prefers the basket currency', () => {
        expect(resolveBasketCurrency({ currency: 'USD' }, site)).toBe('USD');
    });

    test('falls back to the currency the request resolved', () => {
        expect(resolveBasketCurrency({}, site)).toBe('EUR');
        expect(resolveBasketCurrency(undefined, site)).toBe('EUR');
    });

    test('falls back to the site default when the request resolved none', () => {
        expect(resolveBasketCurrency({}, { currency: '', site: { defaultCurrency: 'GBP' } })).toBe('GBP');
    });
});

describe('transferGuestBasket', () => {
    test('transfers with the given options and copies the customer details', async () => {
        const transferBasket = vi.fn().mockResolvedValue({ data: { basketId: 'b1' } });

        await expect(
            transferGuestBasket({ transferBasket }, { merge: false, overrideExisting: true })
        ).resolves.toEqual({
            basketId: 'b1',
        });

        expect(transferBasket).toHaveBeenCalledWith({
            params: { query: { merge: false, overrideExisting: true, populateCustomerDetails: true } },
        });
    });

    test('leaves overrideExisting to SCAPI when it is not given', async () => {
        const transferBasket = vi.fn().mockResolvedValue({ data: { basketId: 'b1' } });

        await transferGuestBasket({ transferBasket }, { merge: true });

        expect(transferBasket).toHaveBeenCalledWith({
            params: { query: { merge: true, populateCustomerDetails: true } },
        });
    });

    test('does not send overrideExisting when it is false', async () => {
        const transferBasket = vi.fn().mockResolvedValue({ data: { basketId: 'b1' } });

        await transferGuestBasket({ transferBasket }, { merge: false, overrideExisting: false });

        expect(transferBasket.mock.calls[0]?.[0].params.query).toEqual({ merge: false, populateCustomerDetails: true });
        expect(transferBasket.mock.calls[0]?.[0].params.query).not.toHaveProperty('overrideExisting');
    });

    test('returns undefined when neither shopper had a basket', async () => {
        const transferBasket = vi.fn().mockResolvedValue({ data: undefined });

        await expect(transferGuestBasket({ transferBasket }, { merge: true })).resolves.toBeUndefined();
    });

    test('lets a failure through to the caller', async () => {
        const failure = new Error('409');
        const transferBasket = vi.fn().mockRejectedValue(failure);

        await expect(transferGuestBasket({ transferBasket }, { merge: true })).rejects.toBe(failure);
    });
});

describe('recalculateBasket', () => {
    test('reprices in the given currency', async () => {
        const updateBasket = vi.fn().mockResolvedValue({ data: { basketId: 'b1', orderTotal: 5 } });

        await expect(recalculateBasket({ updateBasket }, 'b1', 'EUR')).resolves.toEqual({
            basketId: 'b1',
            orderTotal: 5,
        });

        expect(updateBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } }, body: { currency: 'EUR' } });
    });

    test('keeps the existing currency when none is given', async () => {
        const updateBasket = vi.fn().mockResolvedValue({ data: { basketId: 'b1' } });

        await recalculateBasket({ updateBasket }, 'b1');

        expect(updateBasket).toHaveBeenCalledWith({ params: { path: { basketId: 'b1' } }, body: {} });
    });
});
