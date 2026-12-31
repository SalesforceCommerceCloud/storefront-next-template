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
import { ApiError } from '@/scapi';
import { resolveCurrentBasket } from './current-basket.server';

const jwt = (isb: string) =>
    `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ isb })).toString('base64url')}.sig`;

describe('current bearer basket', () => {
    test.each([
        ['guest', 'uido:slas::gcid:guest-id', 'guest-id'],
        ['registered', 'uido:slas::gcid:guest-id::rcid:customer-id', 'customer-id'],
    ])('uses the %s token identity as a lookup hint and lets SCAPI authorize it', async (_label, isb, customerId) => {
        const list = vi.fn().mockResolvedValue({ data: { baskets: [{ basketId: 'basket-1' }] } });
        const fetch = vi.fn().mockResolvedValue({ data: { basketId: 'basket-1' } });
        const scapi = { shopperCustomers: { getCustomerBaskets: list }, shopperBasketsV2: { getBasket: fetch } };
        expect(await resolveCurrentBasket(scapi as never, jwt(isb))).toEqual({ basketId: 'basket-1' });
        expect(list).toHaveBeenCalledWith({ params: { path: { customerId } } });
        expect(fetch).toHaveBeenCalledWith({ params: { path: { basketId: 'basket-1' } } });
    });

    test('returns null for no baskets and rejects an ambiguous result', async () => {
        const list = vi
            .fn()
            .mockResolvedValueOnce({ data: { baskets: [] } })
            .mockResolvedValueOnce({ data: { baskets: [{ basketId: 'a' }, { basketId: 'b' }] } });
        const scapi = { shopperCustomers: { getCustomerBaskets: list }, shopperBasketsV2: { getBasket: vi.fn() } };
        const token = jwt('uido:slas::gcid:guest-id');
        expect(await resolveCurrentBasket(scapi as never, token)).toBeNull();
        await expect(resolveCurrentBasket(scapi as never, token)).rejects.toMatchObject({
            extensions: { code: 'MULTIPLE_BASKETS' },
        });
    });
    test('rejects a nonempty basket result without an identifier', async () => {
        const list = vi.fn().mockResolvedValue({ data: { baskets: [{}] } });
        const scapi = { shopperCustomers: { getCustomerBaskets: list }, shopperBasketsV2: { getBasket: vi.fn() } };
        await expect(resolveCurrentBasket(scapi as never, jwt('uido:slas::gcid:guest-id'))).rejects.toThrow();
        expect(scapi.shopperBasketsV2.getBasket).not.toHaveBeenCalled();
    });
    test('propagates SCAPI authorization and network failures rather than treating them as empty', async () => {
        const list = vi.fn().mockRejectedValue(new Error('unavailable'));
        await expect(
            resolveCurrentBasket(
                { shopperCustomers: { getCustomerBaskets: list } } as never,
                jwt('uido:slas::gcid:guest-id')
            )
        ).rejects.toThrow('unavailable');
    });

    test.each([
        [404, true],
        [403, false],
    ])('handles a %i while fetching a listed basket', async (status, missing) => {
        const error = new ApiError({
            status,
            statusText: '',
            headers: new Headers(),
            body: {} as never,
            rawBody: '',
            url: 'https://scapi.example/basket',
            method: 'GET',
        });
        const scapi = {
            shopperCustomers: {
                getCustomerBaskets: vi.fn().mockResolvedValue({ data: { baskets: [{ basketId: 'b' }] } }),
            },
            shopperBasketsV2: { getBasket: vi.fn().mockRejectedValue(error) },
        };
        const result = resolveCurrentBasket(scapi as never, jwt('uido:slas::gcid:guest-id'));
        if (missing) await expect(result).resolves.toBeNull();
        else await expect(result).rejects.toBe(error);
    });
});
