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

/** Synthetic v63.0 contracts, derived from the native adapter/payment wire tests; not sandbox captures. */
export const fixture = {
    origin: 'https://b2b.mock.test',
    store: '0ZE000000000001',
    site: '0DM000000000001',
    cart: 'mock-cart',
    checkout: 'mock-checkout',
    group: 'mock-delivery',
    reference: 'MOCK-ORDER-001',
    account: 'acct_mockAccount',
    gateway: 'mock-gateway',
    methodSet: 'mock_checkout',
    amount: '275.00',
    contact: { firstName: 'Guest', lastName: 'Checkout', email: 'guest@example.com', phoneNumber: '+14155550100' },
    address: {
        name: 'Guest Checkout',
        street: '1 Market St',
        city: 'San Francisco',
        region: 'CA',
        postalCode: '94105',
        country: 'US',
        shipToPhoneNumber: '+14155550100',
    },
    method: { id: 'standard', name: 'Standard delivery', currencyIsoCode: 'USD', shippingFee: '25.00' },
    totals: {
        totalProductAmount: '250.00',
        totalChargeAmount: '25.00',
        totalTaxAmount: '0.00',
        grandTotalAmount: '275.00',
    },
};

export const capabilities = {
    defaultCurrency: 'USD',
    supportedCurrencies: ['USD'],
    shippingCountries: ['US', 'CA'],
    taxType: 'Net',
    cartCalculateEnabled: true,
    guestCartEnabled: true,
    guestCheckoutEnabled: true,
    placeOrderV2Enabled: false,
    checkoutSettings: {},
};

export const methodSet = {
    developerName: fixture.methodSet,
    countryCode: 'US',
    id: 'mock-method-set',
    merchantAccountId: 'mock-merchant',
    paymentMethods: [{ accountId: fixture.account, paymentMethodType: 'card', paymentModes: ['Multistep'] }],
    paymentMethodSetAccounts: [
        {
            accountId: fixture.account,
            gatewayId: fixture.gateway,
            vendor: 'Stripe',
            isLive: false,
            config: { key: 'pk_test_mock' },
        },
    ],
};

export const metadata = {
    paymentInstrumentTypes: {},
    savedPaymentMethodTypes: {},
    paymentMethodTypes: {},
    gateways: {},
};
export const scenarios = [
    'saves',
    'async',
    'lost-ack',
    'rejection',
    'mismatch',
    'reload',
    'purchase',
    'duplicate',
    'decline',
    'request-loss',
    'response-loss',
    'visitor',
    'next-cart',
    'next-cart-stale',
] as const;
export type MockScenario = (typeof scenarios)[number];
export type MockOperation =
    | 'contact'
    | 'address'
    | 'delivery'
    | 'intent'
    | 'confirm'
    | 'association'
    | 'order'
    | 'lookup'
    | 'checkout-read'
    | 'cart-read'
    | 'cart-add';
export interface Observation {
    operation: MockOperation;
    visitor: number;
    accepted: boolean;
    identity?: string;
}
export interface MockReport {
    scenario: MockScenario;
    observations: Observation[];
    failures: string[];
    pending: boolean;
    visitors: number;
}
