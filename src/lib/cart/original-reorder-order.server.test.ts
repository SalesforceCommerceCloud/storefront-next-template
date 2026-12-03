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
import { RouterContextProvider } from 'react-router';
import { authContext } from '@/middlewares/auth.utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { fetchOriginalReorderOrder } from './original-reorder-order.server';
import { hashOrderNumber } from '@/lib/order/session.server';
const mocks = vi.hoisted(() => ({
    parse: vi.fn(),
    verify: vi.fn(),
    lookup: vi.fn(),
    getOrder: vi.fn(),
    warn: vi.fn(),
    enabled: true,
    siteId: 'Grocery',
    auth: { userType: 'guest' as 'guest' | 'registered', usid: 'native-usid', customerId: 'native-customer' },
    allowedFields: ['orderNo', 'productItems'],
}));
vi.mock('@salesforce/storefront-next-runtime/config', () => ({
    getConfig: () => ({ guestOrderLookup: { enabled: mocks.enabled, allowedFields: mocks.allowedFields } }),
}));
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: () => ({ shopperOrders: { getOrder: mocks.getOrder } }),
}));
vi.mock('@/lib/cookie-utils.server', () => ({
    createCookie: () => ({ parse: mocks.parse }),
    getCookieConfig: () => ({}),
}));
vi.mock('@/lib/utils.server', () => ({ getSite: () => ({ siteId: mocks.siteId }) }));
vi.mock('@/lib/order/session.server', async (original) => ({
    ...(await original<typeof import('@/lib/order/session.server')>()),
    verifyOrderState: mocks.verify,
}));
vi.mock('@/lib/order/scapi.server', () => ({ guestOrderLookup: mocks.lookup }));
vi.mock('@/lib/logger.server', () => ({ getLogger: () => ({ warn: mocks.warn }) }));
const context = new RouterContextProvider();
const request = new Request('https://example.test/action/cart-reorder', { method: 'POST' });
beforeEach(() => {
    vi.clearAllMocks();
    mocks.enabled = true;
    mocks.siteId = 'Grocery';
    mocks.auth = { userType: 'guest', usid: 'native-usid', customerId: 'native-customer' };
    context.set(authContext, { ref: Promise.resolve(mocks.auth) });
    mocks.allowedFields = ['orderNo', 'productItems'];
    mocks.parse.mockResolvedValue('signed-proof');
    mocks.verify.mockReturnValue({
        verified: true,
        orderNumberHash: hashOrderNumber('702'),
        email: 'guest@example.test',
        verifiedCode: 'test-code',
    });
    mocks.lookup.mockResolvedValue({
        ok: true,
        order: { orderNo: '702', productItems: [{ productId: 'p', quantity: 0.5 }] },
    });
    mocks.getOrder.mockResolvedValue({ data: { orderNo: 'OWN' } });
});
it('uses only signed native guest proof and the original no-expand read', async () => {
    const order = await fetchOriginalReorderOrder(request, context, '702');
    expect(order.productItems?.[0].quantity).toBe(0.5);
    expect(mocks.lookup).toHaveBeenCalledWith({
        orderNo: '702',
        email: 'guest@example.test',
        accessCode: 'test-code',
        context,
        includeOms: false,
    });
    expect(mocks.getOrder).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toMatch(/guest@example|test-code/);
});
it.each([
    null,
    { verified: false },
    { verified: true, orderNumberHash: 'other' },
    { verified: true, orderNumberHash: 'match', verifiedCode: null },
])('fails closed on invalid/expired/mismatched guest proof: %j', async (state) => {
    mocks.verify.mockReturnValue(state);
    await expect(fetchOriginalReorderOrder(request, context, '702')).rejects.toMatchObject({ status: 401 });
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.getOrder).not.toHaveBeenCalled();
});
it('does not fall back to a different order source after a rejected native guest lookup', async () => {
    mocks.lookup.mockResolvedValue({ ok: false, status: 403 });
    await expect(fetchOriginalReorderOrder(request, context, '702')).rejects.toMatchObject({ status: 403 });
    expect(mocks.getOrder).not.toHaveBeenCalled();
});
it('uses native session ownership without OMS for a guest retaining the original session', async () => {
    mocks.parse.mockResolvedValue(null);
    await fetchOriginalReorderOrder(request, context, 'OWN');
    expect(mocks.getOrder).toHaveBeenCalledWith({ params: { path: { orderNo: 'OWN' } } });
    expect(mocks.lookup).not.toHaveBeenCalled();
});

it.each([
    401, 403, 404,
])('propagates a denied no-proof session read (%s) without trying guest lookup', async (status) => {
    mocks.parse.mockResolvedValue(null);
    const denied = Object.assign(new Error('Native session access denied'), { status });
    mocks.getOrder.mockRejectedValueOnce(denied);
    await expect(fetchOriginalReorderOrder(request, context, 'OTHER')).rejects.toBe(denied);
    expect(mocks.getOrder).toHaveBeenCalledTimes(1);
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith('Order access audit', expect.objectContaining({ outcome: 'denied' }));
});

it('uses native session ownership for registered customers without a guest proof', async () => {
    mocks.auth.userType = 'registered';
    mocks.parse.mockResolvedValue(null);
    await expect(fetchOriginalReorderOrder(request, context, 'OWN')).resolves.toEqual({ orderNo: 'OWN' });
    expect(mocks.lookup).not.toHaveBeenCalled();
});

it('rejects guest repeat before native lookup when merchant fields hide purchase semantics', async () => {
    mocks.allowedFields = ['productItems.productId', 'productItems.quantity'];
    await expect(fetchOriginalReorderOrder(request, context, '702')).rejects.toMatchObject({ status: 403 });
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.getOrder).not.toHaveBeenCalled();
});
it('retains native bonus and option fields for server validation rather than a redacted projection', async () => {
    const native = {
        productItems: [
            {
                productId: 'p',
                quantity: 1,
                bonusProductLineItem: true,
                optionItems: [{ optionId: 'cut', optionValueId: 'thick' }],
            },
        ],
    };
    mocks.lookup.mockResolvedValue({ ok: true, order: native });
    expect(await fetchOriginalReorderOrder(request, context, '702')).toBe(native);
});

it('does not fall back on a malformed present guest proof cookie', async () => {
    mocks.parse.mockResolvedValue(null);
    const malformed = new Request(request.url, {
        method: 'POST',
        headers: { cookie: `glo_order_${hashOrderNumber('702')}=malformed` },
    });
    await expect(fetchOriginalReorderOrder(malformed, context, '702')).rejects.toMatchObject({ status: 401 });
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.getOrder).not.toHaveBeenCalled();
});

it.each([
    'guest',
    'registered',
] as const)('adds a stable site-scoped hash of the existing %s identity without logging native IDs', async (userType) => {
    mocks.auth.userType = userType;
    context.set(authContext, { ref: Promise.resolve(mocks.auth) });
    await fetchOriginalReorderOrder(request, context, '702');
    await fetchOriginalReorderOrder(request, context, '702');
    const first = mocks.warn.mock.calls[0][1].actorId;
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mocks.warn.mock.calls[1][1].actorId).toBe(first);
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toMatch(/native-usid|native-customer|guest@example|test-code/);
    mocks.siteId = 'DifferentSite';
    await fetchOriginalReorderOrder(request, context, '702');
    expect(mocks.warn.mock.calls[2][1].actorId).not.toBe(first);
});
