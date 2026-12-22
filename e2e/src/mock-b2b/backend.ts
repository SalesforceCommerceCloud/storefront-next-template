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
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { paymentSdk } from './payment-sdk.ts';
import {
    capabilities,
    fixture,
    metadata,
    methodSet,
    scenarios,
    type MockReport,
    type MockScenario,
    type MockOperation,
} from './fixtures.ts';

type Visitor = {
    index: number;
    contact: typeof fixture.contact;
    address: typeof fixture.address;
    method: string;
    pending: boolean;
    associated: boolean;
    ordered: boolean;
    /** Native cart session the backend issued for the visitor's current cart; none until a new cart after an order. */
    cartSession?: string;
    /** Sessions whose carts became orders. As reported against a native backend, `current` cart requests with one get HTTP 400. */
    consumed: Set<string>;
    /** Quantity in the cart started after an order, once the first add creates it. */
    nextCart?: number;
    intent?: {
        id: string;
        client_secret: string;
        livemode: false;
        amount: number;
        currency: string;
        status: string;
        metadata: { guid: string };
    };
};

/** Test-only fixture service. Resource state is visitor-owned; reads never consume response queues. */
export function createMockBackend() {
    let scenario: MockScenario = 'saves';
    const visitors = new Map<string, Visitor>();
    const observations: MockReport['observations'] = [];
    const failures: string[] = [];
    const observe = (visitor: Visitor, operation: MockOperation, accepted = true, identity?: string) =>
        observations.push({ operation, visitor: visitor.index, accepted, ...(identity ? { identity } : {}) });
    // The path matches no request, so MSW's Node cookie store never replays the session into later
    // requests. The application must forward it, as it does against a native backend.
    const sessionCookie = (value: string) =>
        `GuestCartSessionId_${fixture.store}=${value}; Path=/__application-forwarded; HttpOnly`;
    const headers = { 'Retry-After': '1' };
    const json = (body: unknown, status = 200) =>
        HttpResponse.json(body as Record<string, unknown>, { status, headers });
    /** Visitor responses carry only that visitor's live cart session, never a consumed one. */
    const visitorJson = (visitor: Visitor, body: unknown, status = 200) =>
        HttpResponse.json(body as Record<string, unknown>, {
            status,
            headers: {
                'Retry-After': '1',
                ...(visitor.cartSession ? { 'Set-Cookie': sessionCookie(visitor.cartSession) } : {}),
            },
        });
    function visitorFor(request: Request): Visitor {
        const cookie = request.headers.get('cookie') ?? '';
        const id = /guest_uuid_essential_0DM000000000001=([^;]+)/.exec(cookie)?.[1];
        assert(id, 'Native purchasing must forward its guest visitor cookie');
        let visitor = visitors.get(id);
        if (!visitor) {
            visitor = {
                index: visitors.size + 1,
                contact: structuredClone(fixture.contact),
                address: structuredClone(fixture.address),
                method: 'standard',
                pending: false,
                associated: false,
                ordered: false,
                cartSession: 'mock-session',
                consumed: new Set(),
            };
            visitors.set(id, visitor);
        }
        return visitor;
    }
    function cartSummary(visitor: Visitor) {
        return {
            cartId: fixture.cart,
            accountId: 'mock-account',
            ownerId: 'mock-owner',
            currencyIsoCode: 'USD',
            status: visitor.ordered ? 'Closed' : 'Checkout',
            totalProductLineItemCount: 1,
            ...fixture.totals,
        };
    }
    function group(visitor: Visitor) {
        return {
            id: fixture.group,
            cartId: fixture.cart,
            isDefault: true,
            totalCartItemCount: 1,
            deliveryAddress: visitor.address,
            selectedDeliveryMethod: { ...fixture.method, id: visitor.method },
            availableDeliveryMethods: [fixture.method, { ...fixture.method, id: 'express', name: 'Express delivery' }],
        };
    }
    function checkout(visitor: Visitor) {
        return {
            checkoutId: fixture.checkout,
            orderReferenceNumber: fixture.reference,
            contactInfo: visitor.contact,
            cartSummary: cartSummary(visitor),
            deliveryGroups: { items: [group(visitor)], count: 1, total: 1 },
            errors: [],
        };
    }
    async function respond(request: Request) {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;
        if (url.origin === fixture.origin && path === '/services/oauth2/authorize' && method === 'POST') {
            const form = new URLSearchParams(await request.text());
            assert.equal(request.headers.get('Auth-Request-Type'), 'guest');
            assert.equal(form.get('client_id'), 'mock-client');
            assert(form.get('code_challenge') && form.get('uvid_hint'));
            return new HttpResponse(null, {
                status: 302,
                headers: { Location: `${form.get('redirect_uri')}?code=mock-code` },
            });
        }
        if (url.origin === fixture.origin && path === '/services/oauth2/token' && method === 'POST') {
            const form = new URLSearchParams(await request.text());
            assert.equal(form.get('code'), 'mock-code');
            assert(form.get('code_verifier'));
            return json({ access_token: 'mock-access', issued_at: String(Date.now()), instance_url: fixture.origin });
        }
        if (url.origin === fixture.origin && path === '/sfsites/assets/payments/metadata/v8.json' && method === 'GET')
            return json(metadata);
        if (url.origin === fixture.origin && path === '/sfsites/assets/payments/v8/sfp.js' && method === 'GET') {
            assert.equal(request.headers.get('Authorization'), null);
            // MSW's Node cookie store appends prior response cookies even for credentials: omit.
            // The asset unit test verifies the actual fetch options contain no Cookie header.
            assert.equal(request.credentials, 'omit');
            return new HttpResponse(paymentSdk, { headers: { 'Content-Type': 'application/javascript' } });
        }
        if (url.origin === fixture.origin && path === '/sfsites/assets/payments/icons/info.svg' && method === 'GET')
            return new HttpResponse('<svg xmlns="http://www.w3.org/2000/svg"/>', {
                headers: { 'Content-Type': 'image/svg+xml' },
            });
        if (url.origin === 'https://api.stripe.com' && method === 'GET') {
            const visitor = [...visitors.values()].find((value) => `/v1/payment_intents/${value.intent?.id}` === path);
            assert(visitor?.intent, 'Provider retrieval must use an issued intent');
            assert.equal(url.searchParams.get('client_secret'), visitor.intent.client_secret);
            assert.equal(request.headers.get('Stripe-Account'), fixture.account);
            assert.equal(request.headers.get('Authorization'), 'Bearer pk_test_mock');
            return json(visitor.intent);
        }
        assert.equal(url.origin, fixture.origin, 'Unexpected upstream origin');
        assert.equal(request.headers.get('Authorization'), 'Bearer mock-access');
        if (path === '/services/data/v63.0/connect/i18n/statecountry' && method === 'GET') {
            assert.equal(url.searchParams.get('locale'), 'en_GB');
            assert.equal(url.searchParams.get('effectiveAccountId'), null);
            return json({
                addressCountries: [
                    {
                        isoCode: 'US',
                        label: 'United States',
                        active: true,
                        visible: true,
                        states: [
                            { isoCode: 'CA', label: 'California', active: true, visible: true },
                            { isoCode: 'NY', label: 'New York', active: true, visible: true },
                        ],
                    },
                    { isoCode: 'GB', label: 'United Kingdom', active: true, visible: true, states: [] },
                ],
            });
        }
        const commercePrefix = `/services/data/v63.0/commerce/webstores/${fixture.store}`;
        const endpoint = path.startsWith(commercePrefix) ? path.slice(commercePrefix.length) : path;
        if (endpoint === '/application-context' && method === 'GET') return json(capabilities);
        if (endpoint === '/session-context' && method === 'GET') return json({ guestUser: true });
        if (endpoint === '/product-categories/children' && method === 'GET') return json({ productCategories: [] });
        if (endpoint === '/category-menu-items' && method === 'GET') return json({ menuItems: [] });
        if (endpoint === '/order-summaries/actions/authorize' && method === 'POST') {
            const body = (await request.json()) as Record<string, unknown>;
            assert.equal(body.orderSummaryRefNumber, fixture.reference);
            // Authorization exchanges verification details for a token; unlike cart access,
            // the native endpoint does not require a guest cart-session cookie.
            const owner = [...visitors.values()].find(
                (visitor) =>
                    visitor.ordered &&
                    body.email === visitor.contact.email &&
                    body.phoneNumber === visitor.contact.phoneNumber
            );
            if (!owner) return json([{ errorCode: 'GUEST_INSUFFICIENT_ACCESS' }], 400);
            return json({ accessToken: 'mock-guest-token' });
        }
        const visitor = visitorFor(request);
        if (/^\/(?:carts|checkouts|order-summaries)(?:\/|$)/.test(endpoint))
            assert.equal(url.searchParams.get('asGuest'), 'true');
        const cartSession = new RegExp(`GuestCartSessionId_${fixture.store}=([^;]+)`).exec(
            request.headers.get('cookie') ?? ''
        )?.[1];
        if (endpoint === '/carts/current/cart-items' && cartSession && visitor.consumed.has(cartSession)) {
            observe(visitor, method === 'POST' ? 'cart-add' : 'cart-read', false);
            return visitorJson(
                visitor,
                [
                    {
                        errorCode: 'INVALID_INPUT',
                        message: 'The cart session belongs to a cart that was already ordered.',
                    },
                ],
                400
            );
        }
        // After an order, the visitor's next cart is a new native cart with its own session.
        if (visitor.ordered && /^\/carts\/current\/cart-items$/.test(endpoint)) {
            assert.equal(url.searchParams.get('currencyIsoCode'), 'USD');
            const owned = !!cartSession && cartSession === visitor.cartSession && visitor.nextCart !== undefined;
            if (method === 'POST') {
                const body = (await request.json()) as { productId?: string; quantity?: number; type?: string };
                assert.deepEqual(body, { productId: 'mock-product', quantity: 1, type: 'Product' });
                visitor.nextCart = (owned ? (visitor.nextCart ?? 0) : 0) + body.quantity;
                visitor.cartSession = `mock-session-${visitor.index}-next`;
                observe(visitor, 'cart-add');
                return visitorJson(
                    visitor,
                    {
                        cartItemId: 'mock-next-line',
                        cartId: 'mock-next-cart',
                        productId: 'mock-product',
                        quantity: '1',
                    },
                    201
                );
            }
            if (method === 'GET') {
                observe(visitor, 'cart-read');
                if (!owned)
                    return visitorJson(visitor, {
                        cartSummary: {
                            ...cartSummary(visitor),
                            cartId: null,
                            status: 'Active',
                            totalProductLineItemCount: 0,
                        },
                        cartItems: [],
                    });
                return visitorJson(visitor, {
                    cartSummary: { ...cartSummary(visitor), cartId: 'mock-next-cart', status: 'Active' },
                    cartItems: [
                        {
                            cartItem: {
                                cartId: 'mock-next-cart',
                                cartItemId: 'mock-next-line',
                                cartDeliveryGroupId: fixture.group,
                                productId: 'mock-product',
                                name: 'Solar Panel',
                                type: 'Product',
                                quantity: String(visitor.nextCart),
                                currencyIsoCode: 'USD',
                                totalPrice: '250.00',
                                salesPrice: '250.00',
                                productDetails: { sku: 'MOCK-SOLAR' },
                            },
                        },
                    ],
                    totalItemCount: 1,
                });
            }
        }
        if (/^\/carts\/(?:current|mock-cart)\/cart-items$/.test(endpoint) && method === 'GET') {
            assert.equal(url.searchParams.get('currencyIsoCode'), 'USD');
            return visitorJson(visitor, {
                cartSummary: cartSummary(visitor),
                cartItems: [
                    {
                        cartItem: {
                            cartId: fixture.cart,
                            cartItemId: 'mock-line',
                            cartDeliveryGroupId: fixture.group,
                            productId: 'mock-product',
                            name: 'Solar Panel',
                            type: 'Product',
                            quantity: '1',
                            currencyIsoCode: 'USD',
                            totalPrice: '250.00',
                            salesPrice: '250.00',
                            productDetails: { sku: 'MOCK-SOLAR' },
                        },
                    },
                ],
                totalItemCount: 1,
            });
        }
        if (/^\/checkouts\/(?:active|mock-checkout)$/.test(endpoint) && method === 'GET') {
            observe(visitor, 'checkout-read');
            return visitor.ordered
                ? visitorJson(visitor, {}, 412)
                : visitorJson(visitor, checkout(visitor), visitor.pending ? 202 : 200);
        }
        if (endpoint === `/checkouts/${fixture.checkout}` && method === 'PATCH') {
            assert(!visitor.pending && !visitor.ordered, 'Cannot mutate a calculating or consumed checkout');
            const body = (await request.json()) as {
                contactInfo?: typeof fixture.contact;
                deliveryAddress?: typeof fixture.address;
                deliveryMethodId?: string;
            };
            const operation = body.contactInfo ? 'contact' : body.deliveryAddress ? 'address' : 'delivery';
            assert.equal(Object.keys(body).length, 1, 'Save must contain one native section payload');
            if (body.contactInfo) {
                assert.deepEqual(body.contactInfo, { ...fixture.contact, firstName: 'Grace' });
            } else if (body.deliveryAddress) {
                assert.deepEqual(body.deliveryAddress, { ...fixture.address, street: '2 Market St' });
            } else assert(['standard', 'express'].includes(body.deliveryMethodId ?? ''));
            const rejected = scenario === 'rejection' && operation === 'contact';
            observe(visitor, operation, !rejected);
            if (rejected)
                return visitorJson(
                    visitor,
                    [{ errorCode: 'INVALID_CONTACT', message: 'Enter a valid phone number and try again.' }],
                    400
                );
            if (scenario !== 'mismatch' || operation !== 'contact') {
                if (body.contactInfo) visitor.contact = body.contactInfo;
                if (body.deliveryAddress) visitor.address = body.deliveryAddress;
                if (body.deliveryMethodId) visitor.method = body.deliveryMethodId;
            }
            if (scenario === 'lost-ack' && operation === 'contact') return HttpResponse.error();
            visitor.pending = scenario === 'async' && operation === 'contact';
            return visitorJson(visitor, checkout(visitor), visitor.pending ? 202 : 200);
        }
        if (path === '/services/data/v63.0/payments/payment-method-sets' && method === 'GET') {
            assert.equal(url.searchParams.get('developerName'), fixture.methodSet);
            assert(url.searchParams.get('origin')?.startsWith('http://localhost:'));
            return visitorJson(visitor, methodSet);
        }
        if (path === '/services/data/v63.0/payments/payment-intents' && method === 'POST') {
            const body = (await request.json()) as Record<string, unknown>;
            assert.equal(body.amount, '275');
            assert.equal(body.currencyIsoCode, 'USD');
            assert.deepEqual(body.sourceObjectIds, [fixture.cart]);
            assert.equal(body.paymentGatewayId, fixture.gateway);
            assert.equal(body.paymentMethodSetDeveloperName, fixture.methodSet);
            assert.equal(body.useManualCapture, false);
            assert.equal(body.isShippingApplicable, true);
            assert.equal(body.isSavedPaymentMethodEnabled, false);
            assert.equal(body.isExpress, false);
            assert.equal(body.payerAccountId, undefined);
            assert.deepEqual(body.payerBillingAddress, {
                companyName: `${visitor.contact.firstName} ${visitor.contact.lastName}`,
                street: visitor.address.street,
                city: visitor.address.city,
                state: visitor.address.region,
                postalCode: visitor.address.postalCode,
                country: visitor.address.country,
            });
            assert.deepEqual(body.shippingAddress, {
                companyName: visitor.address.name,
                street: visitor.address.street,
                city: visitor.address.city,
                state: visitor.address.region,
                postalCode: visitor.address.postalCode,
                country: visitor.address.country,
            });
            assert(!visitor.intent, 'An explicit retry must reuse the retained intent');
            const id = `pi_mock${visitor.index}`;
            visitor.intent = {
                id,
                client_secret: `${id}_secret_mock`,
                livemode: false,
                amount: 27500,
                currency: 'usd',
                status: 'requires_payment_method',
                metadata: { guid: `mock-guid-${visitor.index}` },
            };
            observe(visitor, 'intent', true, id);
            return visitorJson(
                visitor,
                {
                    guid: visitor.intent.metadata.guid,
                    gatewayRefId: id,
                    paymentGatewayId: fixture.gateway,
                    status: 'Success',
                    gatewayResponse: visitor.intent,
                },
                201
            );
        }
        if (endpoint === `/checkouts/${fixture.checkout}/payments` && method === 'POST') {
            const body = (await request.json()) as Record<string, unknown>;
            assert.equal(visitor.intent?.status, 'succeeded');
            assert.equal(body.requestType, 'PostAuth');
            assert.equal(body.paymentToken, visitor.intent.id);
            assert.deepEqual(body.billingAddress, {
                name: `${visitor.contact.firstName} ${visitor.contact.lastName}`,
                street: visitor.address.street,
                city: visitor.address.city,
                region: visitor.address.region,
                postalCode: visitor.address.postalCode,
                country: visitor.address.country,
            });
            assert.deepEqual(JSON.parse(String(body.paymentsData)), {
                uuid: visitor.intent.metadata.guid,
                id: visitor.intent.id,
                paymentGatewayId: fixture.gateway,
            });
            assert(!visitor.associated, 'Recovery must not repeat native payment association');
            visitor.associated = true;
            observe(visitor, 'association', true, visitor.intent.id);
            return visitorJson(visitor, { salesforceResultCode: 'Success', errors: [] }, 201);
        }
        if (endpoint === `/checkouts/${fixture.checkout}/orders` && method === 'POST') {
            assert(visitor.associated && !visitor.ordered, 'One associated payment must create one order');
            visitor.ordered = true;
            if (visitor.cartSession) visitor.consumed.add(visitor.cartSession);
            visitor.cartSession = undefined;
            observe(visitor, 'order', true, fixture.reference);
            return visitorJson(visitor, { orderReferenceNumber: fixture.reference }, 201);
        }
        if (endpoint === '/order-summaries/actions/lookup' && method === 'GET') {
            assert.equal(url.searchParams.get('orderSummaryIdOrRefNumber'), fixture.reference);
            assert(url.searchParams.get('fields')?.includes('OrderSummary.OriginalOrderId'));
            observe(visitor, 'lookup', true, fixture.reference);
            // Guests read only with the access token minted from their verified contact details.
            if (!visitor.ordered || url.searchParams.get('accessToken') !== 'mock-guest-token')
                return visitorJson(
                    visitor,
                    [{ errorCode: 'GUEST_INSUFFICIENT_ACCESS', message: 'Order not created.' }],
                    400
                );
            return visitorJson(
                visitor,
                {
                    id: 'mock-summary',
                    orderNumber: fixture.reference,
                    status: 'Waiting to Fulfill',
                    currencyIsoCode: 'USD',
                    fields: {
                        OriginalOrderId: 'mock-order',
                        TotalProductAmount: '250.00',
                        TotalDeliveryAmount: '25.00',
                        TotalTaxAmount: '0.00',
                        GrandTotalAmount: fixture.amount,
                    },
                    deliveryGroups: [
                        {
                            id: fixture.group,
                            fields: {},
                            lineItems: [
                                {
                                    id: 'mock-order-line',
                                    fields: {
                                        Name: 'Solar Panel',
                                        Quantity: '1',
                                        UnitPrice: '250.00',
                                        TotalLineAmount: '250.00',
                                        TypeCode: 'Product',
                                    },
                                    product: { id: 'mock-product', fields: { StockKeepingUnit: 'MOCK-SOLAR' } },
                                },
                            ],
                        },
                    ],
                },
                201
            );
        }
        throw new Error(`Unmatched upstream request: ${method} ${endpoint}`);
    }
    const server = setupServer(
        http.all('*', async ({ request }) => {
            try {
                return await respond(request);
            } catch (error) {
                failures.push(error instanceof Error ? error.message : 'Fixture failure');
                return json({ error: 'Mock contract failure' }, 500);
            }
        })
    );
    function reset(next: MockScenario) {
        assert(scenarios.includes(next));
        scenario = next;
        visitors.clear();
        observations.length = 0;
        failures.length = 0;
    }
    function confirm(id: string, outcome: string) {
        const visitor = [...visitors.values()].find((value) => value.intent?.id === id);
        assert(visitor?.intent && !visitor.ordered);
        assert(['success', 'decline'].includes(outcome));
        assert.equal(visitor.intent.status, 'requires_payment_method', 'A succeeded intent cannot be confirmed again');
        observe(visitor, 'confirm', outcome === 'success', id);
        visitor.intent.status = outcome === 'success' ? 'succeeded' : 'requires_payment_method';
        return outcome === 'success'
            ? { responseCode: 0, data: { paymentToken: id } }
            : { responseCode: 1, data: { status: 'requires_payment_method', error: { code: 'card_declined' } } };
    }
    const report = (): MockReport => ({
        scenario,
        observations: [...observations],
        failures: [...failures],
        pending: [...visitors.values()].some((visitor) => visitor.pending),
        visitors: visitors.size,
    });
    return {
        server,
        reset,
        confirm,
        report,
        release: () => {
            for (const visitor of visitors.values()) visitor.pending = false;
        },
    };
}

/** Loopback test control channel; never installed on the storefront's route graph. */
export async function startMockControl(port: number, backend: ReturnType<typeof createMockBackend>) {
    const control = createServer(async (request, response) => {
        try {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, string>) : {};
            let result: unknown = {};
            if (request.method === 'POST' && request.url === '/reset') backend.reset(body.scenario as MockScenario);
            else if (request.method === 'POST' && request.url === '/release') backend.release();
            else if (request.method === 'POST' && request.url === '/confirm')
                result = backend.confirm(body.id, body.outcome);
            else if (request.method === 'GET' && request.url === '/report') result = backend.report();
            else throw new Error('Unknown fixture control');
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(result));
        } catch {
            response.writeHead(400);
            response.end('Invalid fixture control');
        }
    });
    await new Promise<void>((resolve, reject) => {
        control.once('error', reject);
        control.listen(port, '127.0.0.1', resolve);
    });
    return control;
}
