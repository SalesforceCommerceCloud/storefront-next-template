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
import { action as actionImpl } from './action.place-order-recover';

const action = actionImpl as unknown as (args: {
    request: Request;
    context: never;
    params: object;
}) => Promise<Response>;

const getBasketMock = vi.fn();
const updateBasketResourceMock = vi.fn();
const removePaymentInstrumentFromBasketMock = vi.fn();

vi.mock('@/middlewares/basket.server', () => ({
    getBasket: (...args: unknown[]) => getBasketMock(...args),
    updateBasketResource: (...args: unknown[]) => updateBasketResourceMock(...args),
}));

vi.mock('@/lib/api/basket.server', () => ({
    removePaymentInstrumentFromBasket: (...args: unknown[]) => removePaymentInstrumentFromBasketMock(...args),
}));

vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    }),
}));

const giftCard = { paymentInstrumentId: 'gc-1', paymentMethodId: 'COMMERCE_APP_GIFT_CARD' };
const sfpInstrument = { paymentInstrumentId: 'sfp-1', paymentMethodId: 'Salesforce Payments' };

const basket = {
    basketId: 'b-1',
    paymentInstruments: [giftCard, sfpInstrument],
};

const clearedBasket = {
    basketId: 'b-1',
    paymentInstruments: [giftCard],
};

const ctx = { get: vi.fn() } as never;

function buildRequest(body?: unknown, method = 'POST'): Request {
    if (method !== 'POST') {
        return new Request('https://test/action/place-order-recover', { method });
    }
    return new Request('https://test/action/place-order-recover', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe('action.place-order-recover', () => {
    beforeEach(() => {
        getBasketMock.mockReset();
        updateBasketResourceMock.mockReset();
        removePaymentInstrumentFromBasketMock.mockReset();
        getBasketMock.mockResolvedValue({ current: basket });
        removePaymentInstrumentFromBasketMock.mockResolvedValue(clearedBasket);
    });

    it('returns 405 for non-POST methods', async () => {
        const response = await action({ request: buildRequest(undefined, 'GET'), context: ctx, params: {} });
        expect(response.status).toBe(405);
        expect(getBasketMock).not.toHaveBeenCalled();
    });

    it('loads the basket through getBasket', async () => {
        await action({ request: buildRequest({}), context: ctx, params: {} });
        expect(getBasketMock).toHaveBeenCalledWith(ctx);
    });

    it('reloads the basket without clearing when clearPrimaryPaymentInstrument is omitted', async () => {
        const response = await action({ request: buildRequest({}), context: ctx, params: {} });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ success: true, basket });
        expect(removePaymentInstrumentFromBasketMock).not.toHaveBeenCalled();
        expect(updateBasketResourceMock).toHaveBeenCalledWith(ctx, basket);
    });

    it('clears the targeted primary payment instrument and keeps gift cards', async () => {
        const response = await action({
            request: buildRequest({
                clearPrimaryPaymentInstrument: true,
                paymentMethodId: 'Salesforce Payments',
            }),
            context: ctx,
            params: {},
        });
        expect(response.status).toBe(200);
        const payload = await response.json();
        expect(payload).toEqual({ success: true, basket: clearedBasket });
        expect(payload.basket.paymentInstruments).toEqual([giftCard]);
        expect(removePaymentInstrumentFromBasketMock).toHaveBeenCalledWith(ctx, 'b-1', 'sfp-1');
        expect(removePaymentInstrumentFromBasketMock).not.toHaveBeenCalledWith(ctx, 'b-1', 'gc-1');
        expect(updateBasketResourceMock).toHaveBeenCalledWith(ctx, clearedBasket);
    });

    it('returns 400 when getBasket has no basket', async () => {
        getBasketMock.mockResolvedValue({ current: null });
        const response = await action({
            request: buildRequest({ clearPrimaryPaymentInstrument: true }),
            context: ctx,
            params: {},
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
        expect(getBasketMock).toHaveBeenCalledWith(ctx);
        expect(removePaymentInstrumentFromBasketMock).not.toHaveBeenCalled();
        expect(updateBasketResourceMock).not.toHaveBeenCalled();
    });

    it('returns 400 for invalid JSON', async () => {
        const response = await action({
            request: new Request('https://test/action/place-order-recover', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{',
            }),
            context: ctx,
            params: {},
        });
        expect(response.status).toBe(400);
        expect(getBasketMock).not.toHaveBeenCalled();
    });

    it('returns 400 for null, array, or non-boolean clearPrimaryPaymentInstrument', async () => {
        for (const body of [null, [], { clearPrimaryPaymentInstrument: 'true' }, { paymentMethodId: 12 }]) {
            const response = await action({ request: buildRequest(body), context: ctx, params: {} });
            expect(response.status).toBe(400);
            expect(await response.json()).toMatchObject({
                success: false,
                error: { code: 'INVALID_INPUT' },
            });
        }
        expect(getBasketMock).not.toHaveBeenCalled();
        expect(removePaymentInstrumentFromBasketMock).not.toHaveBeenCalled();
    });

    it('does not clear when clearPrimaryPaymentInstrument is explicitly false', async () => {
        const response = await action({
            request: buildRequest({ clearPrimaryPaymentInstrument: false }),
            context: ctx,
            params: {},
        });
        expect(response.status).toBe(200);
        expect(removePaymentInstrumentFromBasketMock).not.toHaveBeenCalled();
        expect(updateBasketResourceMock).toHaveBeenCalledWith(ctx, basket);
    });
});
