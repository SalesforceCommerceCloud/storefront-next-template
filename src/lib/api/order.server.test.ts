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
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { ApiError, type ShopperCustomers, type ShopperOrders, type ShopperProducts } from '@/scapi';
import { createApiClients } from '@/lib/api-clients.server';
import { createTestContext } from '@/lib/test-utils';
import {
    fetchOmsMetaData,
    fetchOrderWithProducts,
    transformOrderForList,
    fetchCustomerOrders,
    fetchOrderedProductIds,
    fetchLastOrder,
    fetchGuestOrderProducts,
} from './order.server';

vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: vi.fn(),
}));

const mockWarn = vi.fn();
vi.mock('@/lib/logger.server', () => ({
    getLogger: vi.fn(() => ({
        error: vi.fn(),
        warn: mockWarn,
        info: vi.fn(),
        debug: vi.fn(),
    })),
}));

/** Build an ApiError with the given HTTP status for exercising catch-branch classification. */
function makeApiError(status: number): ApiError {
    return new ApiError({
        status,
        statusText: 'Error',
        headers: new Headers(),
        body: { type: 'about:blank', title: 'Error', detail: 'error' },
        rawBody: '',
        url: 'https://example.com/oms-meta-data',
        method: 'GET',
    });
}

describe('fetchOrderWithProducts', () => {
    const mockGetOrder = vi.fn();
    const mockGetProducts = vi.fn();
    const mockClients = {
        shopperOrders: { getOrder: mockGetOrder },
        shopperProducts: { getProducts: mockGetProducts },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue(mockClients as never);
    });

    test('returns orderDataPromise and orderPromise', () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const context = createTestContext({ currency: 'USD' });
        const result = fetchOrderWithProducts(context, 'ORD-1');

        expect(result).toHaveProperty('orderDataPromise');
        expect(result).toHaveProperty('orderPromise');
        expect(result.orderDataPromise).toBeInstanceOf(Promise);
        expect(result.orderPromise).toBeInstanceOf(Promise);
    });

    test('calls createApiClients and gets the OMS-enriched order by default', () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-123',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const context = createTestContext({ currency: 'EUR' });
        fetchOrderWithProducts(context, 'ORD-123');

        expect(createApiClients).toHaveBeenCalledWith(context);
        expect(mockGetOrder).toHaveBeenCalledWith({
            params: {
                path: { orderNo: 'ORD-123' },
                query: { expand: ['oms', 'oms_shipments'] },
            },
        });
    });

    test('includes OMS expansion when explicitly requested', () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-OMS-EXPLICIT',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        fetchOrderWithProducts(createTestContext({ currency: 'USD' }), 'ORD-OMS-EXPLICIT', { includeOms: true });

        expect(mockGetOrder).toHaveBeenCalledWith({
            params: {
                path: { orderNo: 'ORD-OMS-EXPLICIT' },
                query: { expand: ['oms', 'oms_shipments'] },
            },
        });
    });

    test('omits OMS expansion when requested', () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-CONFIRMATION',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        fetchOrderWithProducts(createTestContext({ currency: 'USD' }), 'ORD-CONFIRMATION', { includeOms: false });

        expect(mockGetOrder).toHaveBeenCalledWith({
            params: {
                path: { orderNo: 'ORD-CONFIRMATION' },
            },
        });
    });

    test('order still loads when omsData is absent (ECOM path not regressed)', async () => {
        // Baseline order retrieval does not require OMS data; the fetch must still
        // resolve the order normally when omsData is absent.
        const ecomOnlyOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-ECOM',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: ecomOnlyOrder });

        const { orderPromise } = fetchOrderWithProducts(createTestContext({ currency: 'USD' }), 'ORD-ECOM');
        const order = await orderPromise;
        expect(order.orderNo).toBe('ORD-ECOM');
        expect(order.omsData).toBeUndefined();
    });

    test('orderPromise resolves to order data', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const context = createTestContext({ currency: 'USD' });
        const { orderPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const order = await orderPromise;
        expect(order).toEqual(mockOrder);
        expect(order.orderNo).toBe('ORD-1');
    });

    test('orderDataPromise resolves to order and productsById', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const data = await orderDataPromise;
        expect(data.order).toEqual(mockOrder);
        expect(data.productsById).toEqual({});
    });

    test('calls getProducts with product IDs from order and currency from context', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [
                { productId: 'prod-1', itemId: 'item-1' },
                { productId: 'prod-2', itemId: 'item-2' },
            ],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const mockProducts = {
            data: {
                data: [
                    { id: 'prod-1', name: 'Product 1' } as ShopperProducts.schemas['Product'],
                    { id: 'prod-2', name: 'Product 2' } as ShopperProducts.schemas['Product'],
                ],
            },
        };
        mockGetProducts.mockResolvedValue(mockProducts);

        const context = createTestContext({ currency: 'GBP' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const data = await orderDataPromise;

        expect(mockGetProducts).toHaveBeenCalledWith({
            params: {
                query: {
                    ids: ['prod-1', 'prod-2'],
                    expand: ['images', 'variations'],
                    currency: 'GBP',
                },
            },
        });
        expect(data.productsById).toEqual({
            'prod-1': { id: 'prod-1', name: 'Product 1' },
            'prod-2': { id: 'prod-2', name: 'Product 2' },
        });
    });

    test('deduplicates product IDs and skips empty productItems', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [
                { productId: 'prod-1', itemId: 'item-1' },
                { productId: 'prod-1', itemId: 'item-2' },
                { productId: '', itemId: 'item-3' },
            ],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });
        mockGetProducts.mockResolvedValue({
            data: { data: [{ id: 'prod-1', name: 'Product 1' } as ShopperProducts.schemas['Product']] },
        });

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        await orderDataPromise;

        expect(mockGetProducts).toHaveBeenCalledWith({
            params: {
                query: {
                    ids: ['prod-1'],
                    expand: ['images', 'variations'],
                    currency: 'USD',
                },
            },
        });
    });

    test('returns empty productsById when getProducts throws', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [{ productId: 'prod-1', itemId: 'item-1' }],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });
        mockGetProducts.mockRejectedValue(new Error('API error'));

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const data = await orderDataPromise;

        expect(data.order).toEqual(mockOrder);
        expect(data.productsById).toEqual({});
    });

    test('orderDataPromise rejects when getOrder rejects', async () => {
        mockGetOrder.mockRejectedValue(new Error('Order not found'));

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-999');

        await expect(orderDataPromise).rejects.toThrow('Order not found');
    });

    test('handles order with undefined productItems', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const data = await orderDataPromise;

        expect(data.productsById).toEqual({});
        expect(mockGetProducts).not.toHaveBeenCalled();
    });

    test('handles getProducts returning undefined data', async () => {
        const mockOrder: ShopperOrders.schemas['Order'] = {
            orderNo: 'ORD-1',
            productItems: [{ productId: 'prod-1', itemId: 'item-1' }],
        } as ShopperOrders.schemas['Order'];
        mockGetOrder.mockResolvedValue({ data: mockOrder });
        mockGetProducts.mockResolvedValue({ data: {} });

        const context = createTestContext({ currency: 'USD' });
        const { orderDataPromise } = fetchOrderWithProducts(context, 'ORD-1');

        const data = await orderDataPromise;

        expect(data.productsById).toEqual({});
    });
});

describe('transformOrderForList', () => {
    test.each([
        [['ordered'], 'ORDERED'],
        [['allocated'], 'IN_PROGRESS'],
        [['allocated', 'shipped'], 'PARTIALLY_SHIPPED'],
        [['shipped'], 'SHIPPED'],
        [['fulfilled'], 'SHIPPED'],
        [['fulfilled', 'fulfilled'], 'SHIPPED'],
        [['  FuLfIlLeD  '], 'SHIPPED'],
        [['fulfilled', 'allocated'], 'PARTIALLY_SHIPPED'],
        [['fulfilled', 'future_state'], 'PARTIALLY_SHIPPED'],
        [['fulfilled', undefined], 'PARTIALLY_SHIPPED'],
        [['fulfilled', 'shipped'], 'SHIPPED'],
        [['fulfilled', 'delivered'], 'PART_ORDER_DELIVERED'],
        [['fulfilled', 'canceled'], 'SHIPPED'],
        [['shipped', 'delivered'], 'PART_ORDER_DELIVERED'],
        [['delivered'], 'DELIVERED'],
    ] as const)('projects fulfillment from original OMS items %s', (statuses, expected) => {
        const result = transformOrderForList({
            status: 'new',
            productItems: statuses.map((status) => ({
                productId: status ?? 'missing',
                quantity: 1,
                omsData: { status },
            })),
        } as unknown as ShopperCustomers.schemas['Order']);
        expect(result.fulfillmentStatus).toBe(expected);
        expect(result.status).toBe('new');
        expect(result.productItems?.[0]).not.toHaveProperty('omsData');
    });

    test('unresolved-only enrichment leaves fulfillment unset and preserves B2C-first fallback', () => {
        const result = transformOrderForList({
            status: 'completed',
            omsData: { status: 'Allocated' },
            productItems: [{ omsData: { status: 'future_state' } }],
        } as unknown as ShopperCustomers.schemas['Order']);
        expect(result.fulfillmentStatus).toBeUndefined();
        expect(result.status).toBe('completed');
    });

    test('projects quantity-derived cancellation without stale fulfillment', () => {
        const result = transformOrderForList({
            status: 'new',
            productItems: [{ omsData: { status: 'delivered', quantityOrdered: 2, quantityCanceled: 2 } }],
        } as unknown as ShopperCustomers.schemas['Order']);
        expect(result.cancelStatus).toBe('cancelled');
        expect(result.fulfillmentStatus).toBeUndefined();
    });
    test('transforms SCAPI order to display format without product images', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-123',
            creationDate: '2024-09-14T10:30:00Z',
            status: 'new',
            orderTotal: 100.5,
            currency: 'USD',
            productItems: [
                { productId: 'prod-1', quantity: 2, itemId: 'item-1' },
                { productId: 'prod-2', quantity: 3, itemId: 'item-2' },
            ],
        } as ShopperCustomers.schemas['Order'];

        const result = transformOrderForList(scapiOrder);

        expect(result).toEqual({
            orderNo: 'ORD-123',
            orderDate: '2024-09-14T10:30:00Z',
            status: 'new',
            returnStatus: undefined,
            total: 100.5,
            currency: 'USD',
            itemCount: 5,
            productItems: [
                { productId: 'prod-1', quantity: 2, imageUrl: undefined, imageAlt: 'Product Image' },
                { productId: 'prod-2', quantity: 3, imageUrl: undefined, imageAlt: 'Product Image' },
            ],
            pickupLocation: undefined,
        });
    });

    test('uses OMS status (omsData.status) when ECOM status is absent', () => {
        const scapiOrder = {
            orderNo: 'ORD-OMS',
            creationDate: '2024-09-14T10:30:00Z',
            // no top-level `status` → must fall back to omsData.status
            omsData: { status: 'shipped' },
            orderTotal: 50,
            currency: 'USD',
            productItems: [],
        } as unknown as ShopperCustomers.schemas['Order'];

        expect(transformOrderForList(scapiOrder).status).toBe('shipped');
    });

    test('prefers ECOM status over OMS status when both are present', () => {
        const scapiOrder = {
            orderNo: 'ORD-BOTH',
            status: 'new',
            omsData: { status: 'shipped' },
            productItems: [],
        } as unknown as ShopperCustomers.schemas['Order'];

        // Badge precedence is ECOM-first (the OMS-preferred rule is the shipment-list
        // mapper's, not the badge's) — so the ECOM status wins when both are present.
        expect(transformOrderForList(scapiOrder).status).toBe('new');
    });

    test('defaults status to "created" when neither ECOM nor OMS status is present', () => {
        const scapiOrder = {
            orderNo: 'ORD-NONE',
            productItems: [],
        } as unknown as ShopperCustomers.schemas['Order'];

        expect(transformOrderForList(scapiOrder).status).toBe('created');
    });

    test('treats a blank OMS status as unset (does not surface "") → falls to the default', () => {
        const scapiOrder = {
            orderNo: 'ORD-BLANK',
            // OMS can send status: '' to mean "unset"; it must NOT propagate as a status
            omsData: { status: '' },
            productItems: [],
        } as unknown as ShopperCustomers.schemas['Order'];

        expect(transformOrderForList(scapiOrder).status).toBe('created');
    });

    test('populates imageUrl and imageAlt when productsById is provided', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-123',
            productItems: [
                { productId: 'prod-1', quantity: 1, itemId: 'item-1' },
                { productId: 'prod-2', quantity: 1, itemId: 'item-2' },
            ],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            'prod-1': {
                id: 'prod-1',
                name: 'Product 1',
                imageGroups: [
                    { viewType: 'small', images: [{ link: 'https://example.com/prod1.jpg', alt: 'Product 1 image' }] },
                ],
            } as ShopperProducts.schemas['Product'],
            'prod-2': {
                id: 'prod-2',
                name: 'Product 2',
                imageGroups: [
                    { viewType: 'large', images: [{ link: 'https://example.com/prod2-large.jpg', alt: 'Large' }] },
                ],
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]).toMatchObject({
            productId: 'prod-1',
            imageUrl: 'https://example.com/prod1.jpg',
            imageAlt: 'Product 1 image',
        });
        // prod-2 has only 'large' viewType, no 'small' — imageUrl is undefined but imageAlt falls back to product name
        expect(result.productItems?.[1]).toMatchObject({
            productId: 'prod-2',
            imageUrl: undefined,
            imageAlt: 'Product 2',
        });
    });

    test('sets productName from catalog product when present, else SCAPI line productName', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-N',
            productItems: [
                {
                    productId: 'p1',
                    quantity: 1,
                    itemId: 'i1',
                    productName: 'Line title ignored when catalog exists',
                },
                { productId: 'p2', quantity: 1, itemId: 'i2', productName: 'Line only name' },
                { productId: 'p-missing', quantity: 1, itemId: 'i3', productName: 'Fallback from line' },
            ],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            p1: {
                id: 'p1',
                name: 'Catalog wins',
                imageGroups: [],
            } as ShopperProducts.schemas['Product'],
            p2: {
                id: 'p2',
                name: 'Catalog two',
                imageGroups: [],
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]?.productName).toBe('Catalog wins');
        expect(result.productItems?.[1]?.productName).toBe('Catalog two');
        expect(result.productItems?.[2]?.productName).toBe('Fallback from line');
    });

    test('handles missing optional fields', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {} as ShopperCustomers.schemas['Order'];

        const result = transformOrderForList(scapiOrder);

        expect(result).toEqual({
            orderNo: '',
            orderDate: '',
            status: 'created',
            returnStatus: undefined,
            total: undefined,
            currency: undefined,
            itemCount: 0,
            productItems: undefined,
            pickupLocation: undefined,
        });
    });

    test('handles empty product items array', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-789',
            productItems: [],
        } as ShopperCustomers.schemas['Order'];

        const result = transformOrderForList(scapiOrder);

        expect(result.itemCount).toBe(0);
        expect(result.productItems).toEqual([]);
    });

    test('derives returnStatus from item-level omsData.status', () => {
        const allReturned = {
            orderNo: 'ORD-RET',
            productItems: [
                { productId: 'p1', quantity: 1, itemId: 'i1', omsData: { status: 'returned' } },
                { productId: 'p2', quantity: 1, itemId: 'i2', omsData: { status: 'returned' } },
            ],
        } as unknown as ShopperCustomers.schemas['Order'];
        expect(transformOrderForList(allReturned).returnStatus).toBe('RETURN_COMPLETE');

        const partiallyInitiated = {
            orderNo: 'ORD-INIT',
            productItems: [
                { productId: 'p1', quantity: 1, itemId: 'i1', omsData: { status: 'return_initiated' } },
                { productId: 'p2', quantity: 1, itemId: 'i2', omsData: { status: 'ordered' } },
            ],
        } as unknown as ShopperCustomers.schemas['Order'];
        expect(transformOrderForList(partiallyInitiated).returnStatus).toBe('PARTIAL_RETURN_INITIATED');
    });

    test('returnStatus is undefined for non-return orders', () => {
        const scapiOrder = {
            orderNo: 'ORD-NORET',
            productItems: [{ productId: 'p1', quantity: 1, itemId: 'i1', omsData: { status: 'ordered' } }],
        } as unknown as ShopperCustomers.schemas['Order'];
        expect(transformOrderForList(scapiOrder).returnStatus).toBeUndefined();
    });

    test('preserves an unavailable quantity when undefined', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ productId: 'prod-1', itemId: 'item-1' }],
        } as ShopperCustomers.schemas['Order'];

        const result = transformOrderForList(scapiOrder);

        expect(result.productItems?.[0]?.quantity).toBeUndefined();
    });

    test('defaults productId to empty string when undefined', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ itemId: 'item-1', quantity: 1 }],
        } as ShopperCustomers.schemas['Order'];

        const result = transformOrderForList(scapiOrder);

        expect(result.productItems?.[0]?.productId).toBe('');
    });

    test('uses product name as alt fallback when image alt is missing', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ productId: 'prod-1', quantity: 1, itemId: 'item-1' }],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            'prod-1': {
                id: 'prod-1',
                name: 'Nice Shirt',
                imageGroups: [{ viewType: 'small', images: [{ link: 'https://example.com/img.jpg' }] }],
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]?.imageAlt).toBe('Nice Shirt');
    });

    test('returns undefined image when product has no imageGroups', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ productId: 'prod-1', quantity: 1, itemId: 'item-1' }],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            'prod-1': {
                id: 'prod-1',
                name: 'Product',
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]?.imageUrl).toBeUndefined();
    });

    test('returns undefined image when small group has no images', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ productId: 'prod-1', quantity: 1, itemId: 'item-1' }],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            'prod-1': {
                id: 'prod-1',
                name: 'Product',
                imageGroups: [{ viewType: 'small', images: [] }],
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]?.imageUrl).toBeUndefined();
    });

    test('uses "Product Image" as alt fallback when both image alt and product name are missing', () => {
        const scapiOrder: ShopperCustomers.schemas['Order'] = {
            orderNo: 'ORD-100',
            productItems: [{ productId: 'prod-1', quantity: 1, itemId: 'item-1' }],
        } as ShopperCustomers.schemas['Order'];

        const productsById: Record<string, ShopperProducts.schemas['Product'] | undefined> = {
            'prod-1': {
                id: 'prod-1',
                imageGroups: [{ viewType: 'small', images: [{ link: 'https://example.com/img.jpg' }] }],
            } as ShopperProducts.schemas['Product'],
        };

        const result = transformOrderForList(scapiOrder, productsById);

        expect(result.productItems?.[0]?.imageAlt).toBe('Product Image');
        expect(result.productItems?.[0]?.imageUrl).toBe('https://example.com/img.jpg');
    });
});

describe('fetchCustomerOrders', () => {
    const mockGetCustomerOrders = vi.fn();
    const mockGetProducts = vi.fn();
    const mockClients = {
        shopperCustomers: { getCustomerOrders: mockGetCustomerOrders },
        shopperProducts: { getProducts: mockGetProducts },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue(mockClients as never);
    });

    test('calls getCustomerOrders with customerId in path and default pagination', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [], total: 0, offset: 0, limit: 10 } });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(mockGetCustomerOrders).toHaveBeenCalledWith({
            params: {
                path: { customerId: 'customer-123' },
                query: {
                    offset: 0,
                    limit: 10,
                    expand: 'oms',
                },
            },
        });
        expect(result).toEqual({ orders: [], total: 0, offset: 0, limit: 10 });
    });

    test('calls getCustomerOrders with custom pagination options', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [], total: 0, offset: 10, limit: 25 } });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-456', {
            offset: 10,
            limit: 25,
        });

        expect(mockGetCustomerOrders).toHaveBeenCalledWith({
            params: {
                path: { customerId: 'customer-456' },
                query: {
                    offset: 10,
                    limit: 25,
                    expand: 'oms',
                },
            },
        });
        expect(result.offset).toBe(10);
        expect(result.limit).toBe(25);
    });

    test('requests OMS status enrichment via expand: oms (scalar, not an array)', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [], total: 0, offset: 0, limit: 10 } });

        await fetchCustomerOrders(createTestContext({ currency: 'USD' }), 'customer-1');

        const callArg = mockGetCustomerOrders.mock.calls[0][0];
        expect(callArg.params.query.expand).toBe('oms');
    });

    test('fetches product images and enriches orders', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        creationDate: '2024-09-14T10:30:00Z',
                        status: 'new',
                        orderTotal: 100,
                        currency: 'USD',
                        productItems: [{ productId: 'prod-1', quantity: 2, itemId: 'item-1' }],
                    },
                ],
                total: 1,
                offset: 0,
                limit: 10,
            },
        });
        mockGetProducts.mockResolvedValue({
            data: {
                data: [
                    {
                        id: 'prod-1',
                        name: 'Product 1',
                        imageGroups: [
                            {
                                viewType: 'small',
                                images: [{ link: 'https://example.com/prod1.jpg', alt: 'Product 1' }],
                            },
                        ],
                    },
                ],
            },
        });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(mockGetProducts).toHaveBeenCalledWith({
            params: {
                query: {
                    ids: ['prod-1'],
                    expand: ['images'],
                    currency: 'USD',
                },
            },
        });
        expect(result.orders).toHaveLength(1);
        expect(result.orders[0].productItems?.[0]).toMatchObject({
            productId: 'prod-1',
            imageUrl: 'https://example.com/prod1.jpg',
            imageAlt: 'Product 1',
        });
    });

    test('deduplicates product IDs across multiple orders', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        productItems: [{ productId: 'prod-1', quantity: 1 }],
                    },
                    {
                        orderNo: 'ORD-2',
                        productItems: [
                            { productId: 'prod-1', quantity: 1 },
                            { productId: 'prod-2', quantity: 1 },
                        ],
                    },
                ],
                total: 2,
                offset: 0,
                limit: 10,
            },
        });
        mockGetProducts.mockResolvedValue({ data: { data: [] } });

        const context = createTestContext({ currency: 'USD' });
        await fetchCustomerOrders(context, 'customer-123');

        expect(mockGetProducts).toHaveBeenCalledWith({
            params: {
                query: {
                    ids: ['prod-1', 'prod-2'],
                    expand: ['images'],
                    currency: 'USD',
                },
            },
        });
    });

    test('skips getProducts when orders have no product items', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: { data: [{ orderNo: 'ORD-1', productItems: [] }], total: 1, offset: 0, limit: 10 },
        });

        const context = createTestContext({ currency: 'USD' });
        await fetchCustomerOrders(context, 'customer-123');

        expect(mockGetProducts).not.toHaveBeenCalled();
    });

    test('returns orders without images when getProducts fails', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        status: 'new',
                        orderTotal: 100,
                        productItems: [{ productId: 'prod-1', quantity: 1 }],
                    },
                ],
                total: 1,
                offset: 0,
                limit: 10,
            },
        });
        mockGetProducts.mockRejectedValue(new Error('Products API error'));

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result.orders).toHaveLength(1);
        expect(result.orders[0].orderNo).toBe('ORD-1');
        expect(result.orders[0].productItems?.[0]?.imageUrl).toBeUndefined();
    });

    test('returns empty result when no orders', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [], total: 0, offset: 0, limit: 10 } });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result).toEqual({ orders: [], total: 0, offset: 0, limit: 10 });
        expect(mockGetProducts).not.toHaveBeenCalled();
    });

    test('returns empty result when data is undefined', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: {} });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result.orders).toEqual([]);
        expect(result.total).toBe(0);
    });

    test('returns empty result when getCustomerOrders fails', async () => {
        mockGetCustomerOrders.mockRejectedValue(new Error('API error'));

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result).toEqual({ orders: [], total: 0, offset: 0, limit: 10 });
    });

    test('handles orders with undefined productItems', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: { data: [{ orderNo: 'ORD-1' }], total: 1, offset: 0, limit: 10 },
        });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result.orders).toHaveLength(1);
        expect(result.orders[0].productItems).toBeUndefined();
        expect(mockGetProducts).not.toHaveBeenCalled();
    });

    test('handles getProducts returning undefined data', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        productItems: [{ productId: 'prod-1', quantity: 1 }],
                    },
                ],
                total: 1,
                offset: 0,
                limit: 10,
            },
        });
        mockGetProducts.mockResolvedValue({ data: {} });

        const context = createTestContext({ currency: 'USD' });
        const result = await fetchCustomerOrders(context, 'customer-123');

        expect(result.orders).toHaveLength(1);
        expect(result.orders[0].productItems?.[0]?.imageUrl).toBeUndefined();
    });
});

describe('fetchOmsMetaData', () => {
    const mockGetOmsMetaData = vi.fn();
    const mockClients = {
        shopperOrders: { getOmsMetaData: mockGetOmsMetaData },
    };

    const cancelCode: ShopperOrders.schemas['OmsReasonCode'] = { reason: 'Changed my mind', default: true };
    const returnCode: ShopperOrders.schemas['OmsReasonCode'] = { reason: 'Does not fit', default: true };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue(mockClients as never);
    });

    test('200: returns omsActive true and passes both reason-code arrays through', async () => {
        mockGetOmsMetaData.mockResolvedValue({
            data: { cancelReasonCodes: [cancelCode], returnReasonCodes: [returnCode] },
        });

        const context = createTestContext();
        const result = await fetchOmsMetaData(context);

        expect(createApiClients).toHaveBeenCalledWith(context);
        // `locale` is overridden to undefined so it's stripped from the query — the
        // oms-meta-data endpoint only accepts `siteId` and 400s on an unexpected `locale`.
        expect(mockGetOmsMetaData).toHaveBeenCalledWith({
            params: { query: { locale: undefined } },
        });
        expect(result).toEqual({
            omsActive: true,
            cancelReasonCodes: [cancelCode],
            returnReasonCodes: [returnCode],
        });
        expect(mockWarn).not.toHaveBeenCalled();
    });

    test('200 with missing arrays: defaults both to empty arrays', async () => {
        mockGetOmsMetaData.mockResolvedValue({ data: {} });

        const result = await fetchOmsMetaData(createTestContext());

        expect(result).toEqual({ omsActive: true, cancelReasonCodes: [], returnReasonCodes: [] });
        expect(mockWarn).not.toHaveBeenCalled();
    });

    test('409 (OMS not active): returns omsActive false with empty arrays, no warn', async () => {
        mockGetOmsMetaData.mockRejectedValue(makeApiError(409));

        const result = await fetchOmsMetaData(createTestContext());

        expect(result).toEqual({ omsActive: false, cancelReasonCodes: [], returnReasonCodes: [] });
        expect(mockWarn).not.toHaveBeenCalled();
    });

    test('500: degrades to omsActive true with empty arrays and warns', async () => {
        mockGetOmsMetaData.mockRejectedValue(makeApiError(500));

        const result = await fetchOmsMetaData(createTestContext());

        expect(result).toEqual({ omsActive: true, cancelReasonCodes: [], returnReasonCodes: [] });
        expect(mockWarn).toHaveBeenCalledTimes(1);
    });

    test('network error (non-ApiError): degrades to omsActive true with empty arrays and warns', async () => {
        mockGetOmsMetaData.mockRejectedValue(new Error('network down'));

        const result = await fetchOmsMetaData(createTestContext());

        expect(result).toEqual({ omsActive: true, cancelReasonCodes: [], returnReasonCodes: [] });
        expect(mockWarn).toHaveBeenCalledTimes(1);
    });

    test('never rejects, even on failure', async () => {
        mockGetOmsMetaData.mockRejectedValue(makeApiError(503));

        await expect(fetchOmsMetaData(createTestContext())).resolves.toBeDefined();
    });
});

describe('fetchOrderedProductIds', () => {
    const mockGetCustomerOrders = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue({
            shopperCustomers: { getCustomerOrders: mockGetCustomerOrders },
        } as never);
    });

    const makeResponse = (
        orders: Array<{ productItems?: Array<{ productId?: string; bonusProductLineItem?: boolean }> }>
    ) => Promise.resolve({ data: { data: orders } });

    test('returns [] when data.data is empty', async () => {
        mockGetCustomerOrders.mockReturnValue(makeResponse([]));
        expect(await fetchOrderedProductIds(createTestContext(), 'c001')).toEqual([]);
    });

    test('returns [] on thrown error', async () => {
        mockGetCustomerOrders.mockRejectedValue(new Error('network'));
        expect(await fetchOrderedProductIds(createTestContext(), 'c001')).toEqual([]);
    });

    test('counts product IDs across multiple orders', async () => {
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([
                { productItems: [{ productId: 'p1' }, { productId: 'p2' }] },
                { productItems: [{ productId: 'p1' }] },
            ])
        );
        const result = await fetchOrderedProductIds(createTestContext(), 'c001');
        expect(result.find((r) => r.id === 'p1')?.count).toBe(2);
        expect(result.find((r) => r.id === 'p2')?.count).toBe(1);
    });

    test('counts per distinct order, not per line item', async () => {
        // p1 appears twice in the same order — should count as 1, not 2.
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([{ productItems: [{ productId: 'p1' }, { productId: 'p1' }] }])
        );
        const result = await fetchOrderedProductIds(createTestContext(), 'c001');
        expect(result.find((r) => r.id === 'p1')?.count).toBe(1);
    });

    test('deduplicates — each distinct productId is its own entry', async () => {
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([{ productItems: [{ productId: 'p1' }, { productId: 'p2' }, { productId: 'p1' }] }])
        );
        expect(await fetchOrderedProductIds(createTestContext(), 'c001')).toHaveLength(2);
    });

    test('preserves insertion order (first seen comes first)', async () => {
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([{ productItems: [{ productId: 'first' }] }, { productItems: [{ productId: 'second' }] }])
        );
        const result = await fetchOrderedProductIds(createTestContext(), 'c001');
        expect(result[0].id).toBe('first');
        expect(result[1].id).toBe('second');
    });

    test('excludes items where bonusProductLineItem is true', async () => {
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([
                {
                    productItems: [
                        { productId: 'p1', bonusProductLineItem: false },
                        { productId: 'bonus', bonusProductLineItem: true },
                    ],
                },
            ])
        );
        const result = await fetchOrderedProductIds(createTestContext(), 'c001');
        expect(result.map((r) => r.id)).not.toContain('bonus');
        expect(result.map((r) => r.id)).toContain('p1');
    });

    test('always scans 20 recent orders', async () => {
        mockGetCustomerOrders.mockReturnValue(makeResponse([]));
        await fetchOrderedProductIds(createTestContext(), 'c001');
        expect(mockGetCustomerOrders).toHaveBeenCalledWith(
            expect.objectContaining({
                params: expect.objectContaining({ query: expect.objectContaining({ limit: 20 }) }),
            })
        );
    });

    test('filters out items with falsy or empty productId', async () => {
        mockGetCustomerOrders.mockReturnValue(
            makeResponse([{ productItems: [{ productId: '' }, { productId: undefined }, { productId: 'valid' }] }])
        );
        expect(await fetchOrderedProductIds(createTestContext(), 'c001')).toEqual([{ id: 'valid', count: 1 }]);
    });

    test('rethrows ApiError with status 403 (does not degrade to empty list)', async () => {
        mockGetCustomerOrders.mockRejectedValue(makeApiError(403));
        await expect(fetchOrderedProductIds(createTestContext(), 'c001')).rejects.toThrow();
    });

    test('rethrows ApiError with status 401', async () => {
        mockGetCustomerOrders.mockRejectedValue(makeApiError(401));
        await expect(fetchOrderedProductIds(createTestContext(), 'c001')).rejects.toThrow();
    });
});

describe('fetchLastOrder', () => {
    const mockGetCustomerOrders = vi.fn();
    const mockGetProducts = vi.fn();
    const mockClients = {
        shopperCustomers: { getCustomerOrders: mockGetCustomerOrders },
        shopperProducts: { getProducts: mockGetProducts },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createApiClients).mockReturnValue(mockClients as never);
    });

    test('returns null when shopper has no orders', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [] } });
        const result = await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });
        expect(result).toBeNull();
        expect(mockGetProducts).not.toHaveBeenCalled();
    });

    test('requests only the single most recent order (limit: 1, no oms expand)', async () => {
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [] } });
        await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });
        expect(mockGetCustomerOrders).toHaveBeenCalledWith({
            params: {
                path: { customerId: 'c001' },
                query: { offset: 0, limit: 1 },
            },
        });
    });

    test('happy path: returns a transformed Order with images', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-42',
                        creationDate: '2026-09-01T10:00:00Z',
                        status: 'new',
                        orderTotal: 100,
                        currency: 'USD',
                        productItems: [{ productId: 'prod-1', quantity: 2, itemId: 'item-1' }],
                    },
                ],
            },
        });
        mockGetProducts.mockResolvedValue({
            data: {
                data: [
                    {
                        id: 'prod-1',
                        name: 'Apple',
                        imageGroups: [
                            {
                                viewType: 'small',
                                images: [{ link: 'https://cdn.example.com/apple.jpg', alt: 'Apple' }],
                            },
                        ],
                    },
                ],
            },
        });

        const result = await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });

        expect(result).not.toBeNull();
        expect(result?.orderNo).toBe('ORD-42');
        expect(result?.productItems?.[0]).toMatchObject({
            productId: 'prod-1',
            imageUrl: 'https://cdn.example.com/apple.jpg',
        });
    });

    test('deduplicates product IDs before fetching images', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        productItems: [
                            { productId: 'p1', quantity: 1, itemId: 'i1' },
                            { productId: 'p1', quantity: 1, itemId: 'i2' },
                            { productId: 'p2', quantity: 1, itemId: 'i3' },
                        ],
                    },
                ],
            },
        });
        mockGetProducts.mockResolvedValue({ data: { data: [] } });

        await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });

        expect(mockGetProducts).toHaveBeenCalledWith(
            expect.objectContaining({
                params: expect.objectContaining({
                    query: expect.objectContaining({ ids: ['p1', 'p2'] }),
                }),
            })
        );
    });

    test('caps image fetch at imageLimit', async () => {
        const manyItems = Array.from({ length: 15 }, (_, i) => ({
            productId: `p${i}`,
            quantity: 1,
            itemId: `item${i}`,
        }));
        mockGetCustomerOrders.mockResolvedValue({ data: { data: [{ orderNo: 'ORD-1', productItems: manyItems }] } });
        mockGetProducts.mockResolvedValue({ data: { data: [] } });

        await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });

        const calledIds = vi.mocked(mockGetProducts).mock.calls[0][0].params.query.ids as string[];
        expect(calledIds).toHaveLength(9);
    });

    test('returns order without images when getProducts throws (non-fatal)', async () => {
        mockGetCustomerOrders.mockResolvedValue({
            data: {
                data: [
                    {
                        orderNo: 'ORD-1',
                        productItems: [{ productId: 'p1', quantity: 1, itemId: 'i1' }],
                    },
                ],
            },
        });
        mockGetProducts.mockRejectedValue(new Error('Products API down'));

        const result = await fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 });

        expect(result).not.toBeNull();
        expect(result?.orderNo).toBe('ORD-1');
        expect(result?.productItems?.[0]?.imageUrl).toBeUndefined();
    });

    test('propagates errors from getCustomerOrders', async () => {
        mockGetCustomerOrders.mockRejectedValue(new Error('SCAPI error'));
        await expect(fetchLastOrder(createTestContext({ currency: 'USD' }), 'c001', { imageLimit: 9 })).rejects.toThrow(
            'SCAPI error'
        );
    });
});

describe('native historical total preservation', () => {
    test.each([undefined, 0, 12.34])('keeps returned orderTotal %s without inventing zero', (orderTotal) => {
        const result = transformOrderForList({ orderTotal, currency: 'EUR' } as ShopperCustomers.schemas['Order']);
        expect(result.total).toBe(orderTotal);
        expect(result.currency).toBe('EUR');
    });
});

test('preserves the native bonus marker for Grocery paid-line counts', () => {
    const result = transformOrderForList({
        productItems: [
            { productId: 'paid', quantity: 0.5 },
            { productId: 'gift', quantity: 1, bonusProductLineItem: true },
        ],
    } as ShopperCustomers.schemas['Order']);
    expect(result.productItems?.[0]).not.toHaveProperty('bonusProductLineItem');
    expect(result.productItems?.[1]).toMatchObject({ productId: 'gift', bonusProductLineItem: true });
});

describe('large native order product hydration', () => {
    test.each([
        'detail',
        'history',
        'guest',
    ] as const)('hydrates all 80 products for %s within the native batch limit', async (flow) => {
        const items = Array.from({ length: 80 }, (_, i) => ({ productId: `p${i}`, quantity: 0.5 }));
        const order = { orderNo: 'LARGE', productItems: items };
        const getProducts = vi.fn(({ params: { query } }) => {
            if (query.ids.length > 24) throw new Error('Native ids limit exceeded');
            return Promise.resolve({ data: { data: query.ids.map((id: string) => ({ id, unit: 'lb' })) } });
        });
        vi.mocked(createApiClients).mockReturnValue({
            shopperOrders: { getOrder: vi.fn().mockResolvedValue({ data: order }) },
            shopperCustomers: { getCustomerOrders: vi.fn().mockResolvedValue({ data: { data: [order] } }) },
            shopperProducts: { getProducts },
        } as never);
        const context = createTestContext({ currency: 'GBP' });
        if (flow === 'detail') {
            const result = await fetchOrderWithProducts(context, 'LARGE').orderDataPromise;
            expect(Object.keys(result.productsById)).toHaveLength(80);
        } else if (flow === 'history') {
            const result = await fetchCustomerOrders(context, 'customer');
            expect(result.orders[0].productItems?.every((item) => item.unit === 'lb')).toBe(true);
        } else {
            const result = await fetchGuestOrderProducts(
                context,
                items.map((item) => item.productId)
            );
            expect(Object.keys(result)).toHaveLength(80);
        }
        expect(getProducts).toHaveBeenCalledTimes(4);
    });
});

test('does not fabricate a missing saved quantity in order-list data', () => {
    const result = transformOrderForList({
        productItems: [{ productId: 'missing-quantity' }],
    } as ShopperCustomers.schemas['Order']);
    expect(result.productItems?.[0].quantity).toBeUndefined();
});

test('keeps a weighed line beyond last-order thumbnails classified as an estimate', async () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ productId: `p${index}`, quantity: 1 }));
    const getProducts = vi.fn(({ params: { query } }) =>
        Promise.resolve({ data: { data: query.ids.map((id: string) => ({ id, unit: id === 'p9' ? 'kg' : 'ea' })) } })
    );
    vi.mocked(createApiClients).mockReturnValue({
        shopperCustomers: {
            getCustomerOrders: vi
                .fn()
                .mockResolvedValue({ data: { data: [{ orderNo: 'MIXED', productItems: items }] } }),
        },
        shopperProducts: { getProducts },
    } as never);
    const result = await fetchLastOrder(createTestContext({ currency: 'GBP' }), 'owned', { imageLimit: 9 });
    expect(result?.productItems?.[9].unit).toBe('kg');
    expect(getProducts.mock.calls[0][0].params.query.ids).toHaveLength(9);
    expect(getProducts.mock.calls[1][0].params.query).toMatchObject({ ids: ['p9'], expand: [] });
});

test('a failed product batch preserves successful batches for order history', async () => {
    const getProducts = vi
        .fn()
        .mockResolvedValueOnce({ data: { data: [{ id: 'p0', unit: 'kg' }] } })
        .mockRejectedValueOnce(new Error('batch unavailable'));
    vi.mocked(createApiClients).mockReturnValue({ shopperProducts: { getProducts } } as never);
    const products = await fetchGuestOrderProducts(
        createTestContext(),
        Array.from({ length: 25 }, (_, i) => `p${i}`)
    );
    expect(getProducts).toHaveBeenCalledTimes(2);
    expect(products.p0?.unit).toBe('kg');
    expect(products.p24).toBeUndefined();
});

test('requests native option labels in the existing batch only when an order has saved options', async () => {
    const getProducts = vi
        .fn()
        .mockResolvedValue({ data: { data: [{ id: 'p', options: [{ id: 'cut', name: 'Preparation' }] }] } });
    const getOrder = vi.fn().mockResolvedValue({
        data: { productItems: [{ productId: 'p', optionItems: [{ optionId: 'cut', optionValueId: 'thick' }] }] },
    });
    vi.mocked(createApiClients).mockReturnValue({
        shopperProducts: { getProducts },
        shopperOrders: { getOrder },
    } as never);
    const result = await fetchOrderWithProducts(createTestContext(), 'OWN').orderDataPromise;
    expect(getProducts).toHaveBeenCalledWith(
        expect.objectContaining({
            params: { query: expect.objectContaining({ ids: ['p'], expand: ['images', 'variations', 'options'] }) },
        })
    );
    expect(result.productsById.p?.options?.[0].name).toBe('Preparation');
});
