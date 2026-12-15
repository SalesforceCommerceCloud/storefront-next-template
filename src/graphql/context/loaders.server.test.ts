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
/** Product batching: grouping by query, chunking, single-id calls, 404 handling and error isolation. */
import { describe, expect, test, vi } from 'vitest';
import { ApiError, type AppClients } from '@/scapi';
import { createLoaders, normalizeProductQuery } from './loaders.server';

const apiError = (status: number, detail = 'detail') =>
    new ApiError({
        status,
        statusText: 'Status',
        headers: new Headers(),
        body: { type: '', title: '', detail },
        rawBody: '',
        url: 'https://scapi.example/x',
        method: 'GET',
    });

function stub() {
    const shopperProducts = {
        getProduct: vi.fn((options: { params: { path: { id: string } } }) =>
            Promise.resolve({ data: { id: options.params.path.id } })
        ),
        getProducts: vi.fn((options: { params: { query: { ids: string[] } } }) =>
            Promise.resolve({ data: { data: options.params.query.ids.map((id) => ({ id })) } })
        ),
    };
    return { shopperProducts, loaders: createLoaders({ shopperProducts } as unknown as AppClients) };
}

describe('product loader', () => {
    test('turns concurrent lookups with the same query into one getProducts call', async () => {
        const { shopperProducts, loaders } = stub();

        const products = await Promise.all([
            loaders.product.load({ id: 'a', query: { expand: ['none'], currency: 'USD' } }),
            loaders.product.load({ id: 'b', query: { currency: 'USD', expand: ['none'] } }),
            loaders.product.load({ id: 'a', query: { expand: ['none'], currency: 'USD' } }),
        ]);

        expect(products).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'a' }]);
        expect(shopperProducts.getProducts).toHaveBeenCalledTimes(1);
        expect(shopperProducts.getProducts).toHaveBeenCalledWith({
            params: { query: { ids: ['a', 'b'], expand: ['none'], currency: 'USD' } },
        });
        expect(shopperProducts.getProduct).not.toHaveBeenCalled();
    });

    test('keeps a lone lookup a getProduct call and ignores null and undefined query values', async () => {
        const { shopperProducts, loaders } = stub();

        await loaders.product.load({ id: 'a', query: { expand: ['prices'], currency: null, allImages: undefined } });

        expect(shopperProducts.getProduct).toHaveBeenCalledWith({
            params: { path: { id: 'a' }, query: { expand: ['prices'] } },
        });
    });

    test('splits lookups with different queries into separate calls', async () => {
        const { shopperProducts, loaders } = stub();

        await Promise.all([
            loaders.product.load({ id: 'a', query: { expand: ['prices'] } }),
            loaders.product.load({ id: 'b', query: { expand: ['images'] } }),
        ]);

        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(2);
        expect(shopperProducts.getProducts).not.toHaveBeenCalled();
    });

    test('caches a lookup for the rest of the request', async () => {
        const { shopperProducts, loaders } = stub();

        await loaders.product.load({ id: 'a' });
        await loaders.product.load({ id: 'a' });

        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
    });

    test('splits more than 24 ids into chunks of 24', async () => {
        const { shopperProducts, loaders } = stub();
        const ids = Array.from({ length: 30 }, (_, index) => `p${index}`);

        const products = await loaders.product.loadMany(ids.map((id) => ({ id })));

        expect(products.map((product) => product?.id)).toEqual(ids);
        expect(shopperProducts.getProducts.mock.calls.map(([call]) => call.params.query.ids.length)).toEqual([24, 6]);
    });

    test('resolves a product missing from the batch to null and a 404 to null', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProducts.mockResolvedValueOnce({ data: { data: [{ id: 'a' }] } });
        shopperProducts.getProduct.mockRejectedValueOnce(apiError(404));

        const [a, b] = await Promise.all([loaders.product.load({ id: 'a' }), loaders.product.load({ id: 'b' })]);
        const gone = await loaders.product.load({ id: 'gone', query: { expand: ['none'] } });

        expect(a).toEqual({ id: 'a' });
        expect(b).toBeNull();
        expect(gone).toBeNull();
    });

    test('resolves an empty single response to null', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProduct.mockResolvedValueOnce({ data: undefined as never });
        shopperProducts.getProducts.mockResolvedValueOnce({ data: undefined as never });

        expect(await loaders.product.load({ id: 'a' })).toBeNull();
        expect(await loaders.product.loadMany([{ id: 'b' }, { id: 'c' }])).toEqual([null, null]);
    });

    test('rejects the affected lookups with the mapped error and leaves other groups alone', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProduct.mockRejectedValueOnce(apiError(403, 'Forbidden here'));

        const outcomes = await Promise.allSettled([
            loaders.product.load({ id: 'a', query: { expand: ['prices'] } }),
            loaders.product.load({ id: 'b', query: { expand: ['images'] } }),
        ]);

        expect(outcomes[0]).toMatchObject({
            status: 'rejected',
            reason: { message: 'Forbidden.', extensions: { code: 'FORBIDDEN' } },
        });
        expect(outcomes[1]).toMatchObject({ status: 'fulfilled', value: { id: 'b' } });
    });

    test('masks nothing itself: a 5xx stays the original error and loadMany rejects with it', async () => {
        const { shopperProducts, loaders } = stub();
        const failure = new Error('upstream down');
        shopperProducts.getProducts.mockRejectedValueOnce(failure);

        await expect(loaders.product.loadMany([{ id: 'a' }, { id: 'b' }])).rejects.toBe(failure);
    });

    test('wraps a non-Error rejection', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProduct.mockRejectedValueOnce('odd');

        await expect(loaders.product.load({ id: 'a' })).rejects.toThrow('odd');
    });

    test('keeps the non-Error rejection as the cause', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProduct.mockRejectedValueOnce('odd');

        await expect(loaders.product.load({ id: 'a' })).rejects.toHaveProperty('cause', 'odd');
    });

    test('does not fetch an id again while its lookup is in flight or after it settled', async () => {
        const { shopperProducts, loaders } = stub();
        let release!: () => void;
        shopperProducts.getProduct.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = () => resolve({ data: { id: 'a' } });
                })
        );

        const first = loaders.product.load({ id: 'a' });
        await new Promise((resolve) => setImmediate(resolve));
        const second = loaders.product.load({ id: ' a ', query: {} });
        release();

        expect(await Promise.all([first, second])).toEqual([{ id: 'a' }, { id: 'a' }]);
        await loaders.product.load({ id: 'a' });
        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
        expect(shopperProducts.getProducts).not.toHaveBeenCalled();
    });

    test('rejects loadMany of more than 24 ids when one chunk fails, after calling every chunk once', async () => {
        const { shopperProducts, loaders } = stub();
        shopperProducts.getProducts.mockImplementation((options) =>
            options.params.query.ids.includes('p30')
                ? Promise.reject(apiError(403))
                : Promise.resolve({ data: { data: options.params.query.ids.map((id) => ({ id })) } })
        );
        const ids = Array.from({ length: 40 }, (_, index) => `p${index}`);

        await expect(loaders.product.loadMany(ids.map((id) => ({ id })))).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });

        expect(shopperProducts.getProducts.mock.calls.map(([call]) => call.params.query.ids.length)).toEqual([24, 16]);
    });

    test('groups mixed query signatures of one tick into one call per signature', async () => {
        const { shopperProducts, loaders } = stub();

        const products = await Promise.all([
            loaders.product.load({ id: 'a', query: { currency: 'usd' } }),
            loaders.product.load({ id: 'b', query: { currency: 'USD' } }),
            loaders.product.load({ id: 'c', query: { currency: 'EUR' } }),
            loaders.product.load({ id: 'd', query: { currency: 'EUR' } }),
            loaders.product.load({ id: 'e' }),
        ]);

        expect(products.map((product) => product?.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(shopperProducts.getProducts.mock.calls.map(([call]) => call.params.query)).toEqual([
            { ids: ['a', 'b'], currency: 'USD' },
            { ids: ['c', 'd'], currency: 'EUR' },
        ]);
        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
    });

    test('sorts the ids of a call so that the same set of products is one request regardless of order', async () => {
        const { shopperProducts, loaders } = stub();

        await Promise.all(['c', 'a', 'b'].map((id) => loaders.product.load({ id, query: {} })));

        expect(shopperProducts.getProducts).toHaveBeenCalledWith({ params: { query: { ids: ['a', 'b', 'c'] } } });
    });

    test('makes one SCAPI call per query group', async () => {
        const { shopperProducts, loaders } = stub();

        await Promise.all([
            loaders.product.load({ id: 'a', query: { currency: 'USD' } }),
            loaders.product.load({ id: 'b', query: { currency: 'USD' } }),
            loaders.product.load({ id: 'c', query: { currency: 'EUR' } }),
        ]);

        expect(shopperProducts.getProducts).toHaveBeenCalledTimes(1);
        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
    });

    test('serves a repeated lookup from the request cache', async () => {
        const { shopperProducts, loaders } = stub();

        await loaders.product.load({ id: 'a' });
        await loaders.product.load({ id: 'a' });

        expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
    });

    describe('query normalisation', () => {
        test('canonicalises currency, expand and inventoryIds and drops unknown parameters', () => {
            expect(
                normalizeProductQuery({
                    currency: 'usd',
                    expand: ['prices', 'images', 'prices'],
                    inventoryIds: ['b', 'a'],
                    allImages: true,
                    perPricebook: false,
                    imgTypes: 'large,small',
                    ids: ['x'],
                    evil: '../',
                })
            ).toEqual({
                allImages: true,
                currency: 'USD',
                expand: ['images', 'prices'],
                imgTypes: 'large,small',
                inventoryIds: ['a', 'b'],
                perPricebook: false,
            });
        });

        test('accepts 20 expand values, 5 inventoryIds and 50 characters of imgTypes', () => {
            const distinct = (count: number) => Array.from({ length: count }, (_, i) => `i${i}`);
            const expand = Array.from({ length: 20 }, (_, i) => `e${String.fromCharCode(97 + i)}`);
            const imgTypes = 'a'.repeat(50);
            expect(normalizeProductQuery({ expand, inventoryIds: distinct(5), imgTypes })).toMatchObject({
                expand,
                imgTypes,
                inventoryIds: distinct(5),
            });
        });

        test('shares one cache entry between equivalent spellings', async () => {
            const { shopperProducts, loaders } = stub();

            await loaders.product.load({ id: 'a', query: { expand: ['images', 'prices'], currency: 'usd' } });
            await loaders.product.load({ id: 'a', query: { currency: 'USD', expand: ['prices', 'images'] } });

            expect(shopperProducts.getProduct).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['currency', { currency: 'US' }],
            ['currency', { currency: 5 }],
            ['expand', { expand: ['a/b'] }],
            ['expand', { expand: 'prices' }],
            ['expand', { expand: Array.from({ length: 21 }, () => 'x') }],
            ['inventoryIds', { inventoryIds: ['ok', 'no good'] }],
            ['inventoryIds', { inventoryIds: Array.from({ length: 6 }, (_, i) => `i${i}`) }],
            ['imgTypes', { imgTypes: 'a'.repeat(51) }],
            ['allImages', { allImages: 'yes' }],
            ['perPricebook', { perPricebook: 1 }],
            ['imgTypes', { imgTypes: 'a b' }],
        ])('rejects a malformed %s with BAD_USER_INPUT', async (_name, query) => {
            const { shopperProducts, loaders } = stub();

            await expect(loaders.product.load({ id: 'a', query })).rejects.toMatchObject({
                extensions: { code: 'BAD_USER_INPUT' },
            });
            expect(shopperProducts.getProduct).not.toHaveBeenCalled();
        });

        test.each(['', '   ', 'x'.repeat(101)])('rejects the product id %j', async (id) => {
            const { loaders } = stub();

            await expect(loaders.product.load({ id })).rejects.toMatchObject({
                extensions: { code: 'BAD_USER_INPUT' },
            });
        });
    });
});
