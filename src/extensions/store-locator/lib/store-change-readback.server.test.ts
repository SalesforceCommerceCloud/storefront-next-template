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
/** @sfdc-extension-file SFDC_EXT_STORE_LOCATOR */
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { createInstance } from 'i18next';
import { siteContext, type SiteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { readNativeStoreCartState } from '@/lib/cart/store-cart/assessment.server';
import { getAuth } from '@/middlewares/auth.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { createApiClients } from '@/lib/api-clients.server';
import en from '@/extensions/store-locator/locales/en-GB/translations.json';
import fr from '@/extensions/store-locator/locales/fr-FR/translations.json';
import { getCurrentStoreReadbackResponse, requestsCurrentStoreReadback } from './store-change-readback.server';
import { getConfirmedStoreChangeStatusResponse } from './confirmed-store-change-status.server';
vi.mock('@/lib/cart/store-cart/assessment.server', async (original) => ({
    ...(await original<typeof import('@/lib/cart/store-cart/assessment.server')>()),
    readNativeStoreCartState: vi.fn(),
}));
vi.mock('@salesforce/storefront-next-runtime/config', async (original) => ({
    ...(await original<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(),
}));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/middlewares/basket.server', async (original) => ({
    ...(await original<typeof import('@/middlewares/basket.server')>()),
    getBasket: vi.fn(),
}));
vi.mock('@/lib/api-clients.server', () => ({ createApiClients: vi.fn() }));
vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: (path: string) => `${path}?siteId=GroceryNext&localeId=fr-FR`,
    buildResourceUrlFromContext: (path: string) => `${path}?siteId=GroceryNext&localeId=fr-FR`,
}));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({ t: translations.t, i18next: translations }),
}));
const translations = createInstance();
await translations.init({
    lng: 'fr-FR',
    fallbackLng: 'en-GB',
    resources: { 'en-GB': { extStoreLocator: en }, 'fr-FR': { extStoreLocator: fr } },
});
const getStores = vi.fn();
const base = {
    nativeContext: { assignmentQualifiers: { store: 'B' }, customerGroupIds: ['private-native-benefit'] },
    basket: {
        basketId: 'private-basket',
        customerInfo: { customerId: 'private-shopper', email: 'shopper@example.test' },
        productItems: [{ itemId: 'line', productId: 'sku', quantity: 1, inventoryId: 'inventory-a' }],
    },
    version: 'observation-only',
};
function setup() {
    const context = new RouterContextProvider();
    context.set(siteContext, { site: { id: 'GroceryNext' }, locale: { id: 'fr-FR' }, currency: 'GBP' } as SiteContext);
    return context;
}
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({
        accessToken: 'token',
        accessTokenExpiry: Date.now() + 60000,
        customerId: 'private-shopper',
        usid: 'private-session',
        userType: 'registered',
    } as ReturnType<typeof getAuth>);
    vi.mocked(getConfig).mockReturnValue({
        features: {
            shopperContext: {
                storeSelection: {
                    qualifierKeys: ['store'],
                    storesBySite: {
                        GroceryNext: { B: { inventoryId: 'inventory-b', assignmentQualifiers: { store: 'B' } } },
                    },
                },
            },
        },
    } as unknown as ReturnType<typeof getConfig>);
    vi.mocked(createApiClients).mockReturnValue({ shopperStores: { getStores } } as unknown as ReturnType<
        typeof createApiClients
    >);
    vi.mocked(getBasket).mockResolvedValue({
        current: null,
        snapshot: { basketId: 'private-basket' },
        hydrated: false,
    } as Awaited<ReturnType<typeof getBasket>>);
    vi.mocked(readNativeStoreCartState).mockResolvedValue(structuredClone(base));
    getStores.mockResolvedValue({ data: { data: [{ id: 'B', name: 'Store B', inventoryId: 'inventory-b' }] } });
});
const request = (extra = '', headers?: HeadersInit) =>
    new Request(`https://shop.example/resource/store-change-status?view=current${extra}`, { headers });
it('returns observed B with unfinished basket assignments, never completion or a write plan', async () => {
    const ctx = setup();
    const response = await getCurrentStoreReadbackResponse(request('&storeId=forged&basketId=forged'), ctx);
    const text = await response.text();
    const result = JSON.parse(text);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(result).toMatchObject({
        status: 'observed',
        nativeStore: { id: 'B', inventoryId: 'inventory-b' },
        assignmentsMatch: false,
        calculation: 'unverified',
        checkoutReady: false,
        canMutate: false,
    });
    for (const value of ['private-native-benefit', 'private-shopper', 'private-session', 'private-basket', 'forged'])
        expect(text).not.toContain(value);
    expect(result).not.toHaveProperty('operationId');
    expect(result).not.toHaveProperty('basket');
    expect(createApiClients).toHaveBeenCalledWith(ctx, { readCache: 'bypass' });
});
it('does not equate matching inventory with verified native calculation', async () => {
    const state = structuredClone(base);
    state.basket.productItems[0].inventoryId = 'inventory-b';
    vi.mocked(readNativeStoreCartState).mockResolvedValue(state);
    const result = await (await getCurrentStoreReadbackResponse(request(), setup())).json();
    expect(result.assignmentsMatch).toBe(true);
    expect(result.checkoutReady).toBe(false);
    expect(result.calculation).toBe('unverified');
});
it('shows missing context without falling back to a remembered or account-default store', async () => {
    vi.mocked(readNativeStoreCartState).mockResolvedValue({
        nativeContext: null,
        basket: base.basket,
        version: 'missing',
    });
    const result = await (await getCurrentStoreReadbackResponse(request('&storeId=B'), setup())).json();
    expect(result.nativeStore).toBeNull();
    expect(result.nativeStoreState).toBe('missing');
    expect(getStores).not.toHaveBeenCalled();
});
it('does not launder unknown-operation status into a current-state read', () => {
    expect(requestsCurrentStoreReadback(request('&operationId=unknown'))).toBe(false);
    expect(requestsCurrentStoreReadback(request())).toBe(true);
});
it('fails closed on invalid native store/inventory mapping and redacts upstream errors', async () => {
    getStores.mockResolvedValueOnce({ data: { data: [{ id: 'B', inventoryId: 'other' }] } });
    expect((await getCurrentStoreReadbackResponse(request(), setup())).status).toBe(503);
    vi.mocked(readNativeStoreCartState).mockRejectedValueOnce(
        new Error('private-native-benefit token-sensitive-detail')
    );
    const response = await getCurrentStoreReadbackResponse(request(), setup());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('token-sensitive-detail');
});
it('requires authentication and permits no mutation method', async () => {
    vi.mocked(getAuth).mockReturnValue({} as ReturnType<typeof getAuth>);
    expect((await getCurrentStoreReadbackResponse(request(), setup())).status).toBe(401);
    expect(
        (
            await getCurrentStoreReadbackResponse(
                new Request('https://shop.example/resource/store-change-status', { method: 'POST' }),
                setup()
            )
        ).status
    ).toBe(405);
    expect(readNativeStoreCartState).not.toHaveBeenCalled();
});
it('renders accessible English-fallback readback in the requested French locale without unsafe actions', async () => {
    const response = await getCurrentStoreReadbackResponse(
        request('&token=never-repeat', { Accept: 'text/html' }),
        setup()
    );
    const html = await response.text();
    expect(html).toContain('lang="fr-FR"');
    expect(html).toContain('Current store and basket');
    expect(html).toContain('<dl>');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('never-repeat');
    expect(html).not.toContain('private-native-benefit');
});

it('links read-only current observation to fresh store consent without a Resume action', async () => {
    const current = getConfig(setup());
    vi.mocked(getConfig).mockReturnValue({
        ...current,
        commerce: { api: { organizationId: 'org' } },
        pages: { cart: { allowMixedFulfillment: false } },
        features: {
            ...current.features,
            storeEntry: { enabled: true, fulfillmentModes: ['pickup'] },
            localInventory: { enabled: true, inventoryListsBySite: { GroceryNext: ['inventory-b'] } },
            shopperContext: {
                ...current.features.shopperContext,
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: {
                    ...current.features.shopperContext.storeSelection,
                    confirmedChanges: {
                        strategy: 'sequential',
                        shippingMethodsByCurrency: { GBP: { pickup: 'pickup' } },
                    },
                },
            },
        },
    } as unknown as ReturnType<typeof getConfig>);
    // The status consent reader uses the current native basket currency, without mutating it.
    vi.mocked(readNativeStoreCartState).mockResolvedValue({
        ...structuredClone(base),
        basket: { ...structuredClone(base.basket), currency: 'GBP' },
    });
    const observed = await getCurrentStoreReadbackResponse(
        request('&token=never-repeat', { Accept: 'text/html' }),
        setup()
    );
    const html = new DOMParser().parseFromString(await observed.text(), 'text/html');
    const choose = [...html.querySelectorAll('a')].find((link) => link.textContent === 'Choose store');
    if (!choose) throw new Error('Expected fresh store-choice link');
    const target = new URL(choose.getAttribute('href') ?? '', 'https://shop.example');
    expect(target.pathname).toBe('/resource/store-change-status');
    expect(target.searchParams.get('siteId')).toBe('GroceryNext');
    expect(target.searchParams.get('localeId')).toBe('fr-FR');
    expect(target.searchParams.has('operationId')).toBe(false);
    expect(target.searchParams.has('view')).toBe(false);
    expect(target.searchParams.has('token')).toBe(false);
    expect(html.querySelector('form')).toBeNull();
    expect(html.body.textContent).not.toMatch(/resume/i);
    expect(observed.headers.has('Set-Cookie')).toBe(false);
    const consent = await getConfirmedStoreChangeStatusResponse(
        new Request(target, { headers: { Accept: 'text/html' } }),
        setup()
    );
    const choice = new DOMParser().parseFromString(await consent.text(), 'text/html');
    expect(consent.status).toBe(200);
    expect(choice.querySelector('input[name="intent"]')?.getAttribute('value')).toBe('set');
    expect(choice.querySelector('input[name="expectedRevision"]')?.getAttribute('value')).toBe('observation-only');
    expect(choice.querySelector('input[name="intent"][value="resume"]')).toBeNull();
    expect(readNativeStoreCartState).toHaveBeenCalledTimes(2);
});
it('does not advertise fresh store mutation consent without the explicit whole-basket policy', async () => {
    const response = await getCurrentStoreReadbackResponse(request('', { Accept: 'text/html' }), setup());
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect([...html.querySelectorAll('a')].map((link) => link.textContent)).not.toContain('Choose store');
});

it('offers choices bound to the same snapshot and separates retained inventory from native group assignments', async () => {
    const ctx = setup();
    const config = getConfig(ctx);
    vi.mocked(getConfig).mockReturnValue({
        ...config,
        commerce: { api: { organizationId: 'org' } },
        pages: { cart: { allowMixedFulfillment: false } },
        features: {
            ...config.features,
            storeEntry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
            localInventory: { enabled: true, inventoryListsBySite: { GroceryNext: ['inventory-b'] } },
            shopperContext: {
                ...config.features.shopperContext,
                enabled: true,
                storeSelectionEnabled: true,
                storeSelection: {
                    ...config.features.shopperContext.storeSelection,
                    confirmedChanges: {
                        strategy: 'sequential',
                        shippingMethodsByCurrency: { GBP: { pickup: 'native-pickup', delivery: 'native-delivery' } },
                    },
                },
            },
        },
    } as never);
    vi.mocked(readNativeStoreCartState).mockResolvedValue({
        ...structuredClone(base),
        nativeContext: {
            ...base.nativeContext,
            customQualifiers: { sfnextStoreSelection: JSON.stringify({ storeId: 'B', fulfillmentMode: 'pickup' }) },
        },
        basket: {
            ...base.basket,
            currency: 'GBP',
            shipments: [{ shipmentId: 'pickup-b', c_fromStoreId: 'B' }],
            productItems: [{ ...base.basket.productItems[0], shipmentId: 'pickup-b' }],
            paymentInstruments: [{ paymentInstrumentId: 'private-payment-selection' }],
        },
    });
    const response = await getCurrentStoreReadbackResponse(request('&choices=1'), ctx);
    const result = await response.json();
    expect(result).toMatchObject({
        status: 'observed',
        observationId: 'observation-only',
        fulfillmentMode: 'pickup',
        assignmentsMatch: false,
        shipmentAssignmentsMatch: true,
        retainedLineCount: 1,
        paymentSelection: 'present',
        choices: {
            expectedRevision: 'observation-only',
            stores: [{ id: 'B', name: 'Store B' }],
            modes: ['pickup', 'delivery'],
        },
        checkoutReady: false,
        canMutate: false,
    });
    expect(JSON.stringify(result)).not.toContain('private-payment-selection');
    expect(readNativeStoreCartState).toHaveBeenCalledOnce();
    expect(response.headers.has('Set-Cookie')).toBe(false);
});

it('uses the normalized CCT customer and the server session basket instead of request parameters', async () => {
    const ctx = setup();
    vi.mocked(getAuth).mockReturnValue({
        authMode: 'client-context-token',
        usid: 'cct-session',
        userType: 'guest',
    } as ReturnType<typeof getAuth>);
    const normalizeUUID = vi.fn(() => 'normalized-cct-customer');
    vi.mocked(createApiClients).mockReturnValue({
        shopperStores: { getStores },
        auth: { normalizeUUID },
    } as unknown as ReturnType<typeof createApiClients>);
    expect((await getCurrentStoreReadbackResponse(request('&basketId=forged'), ctx)).status).toBe(200);
    const options = vi.mocked(readNativeStoreCartState).mock.calls[0]?.[0];
    expect(options?.basketId).toBe('private-basket');
    expect(options?.readIdentity()).toMatchObject({
        customerId: 'normalized-cct-customer',
        usid: 'cct-session',
        authMode: 'client-context-token',
    });
    expect(normalizeUUID).toHaveBeenCalledWith('cct-session');
});
it('uses the middleware lookup when the session snapshot has no basket yet', async () => {
    const ctx = setup();
    ctx.set(basketMetadataContext, {
        lookupBasketId: 'session-lookup',
        currency: 'GBP',
        basketMarkedForDeletion: false,
    });
    vi.mocked(getBasket).mockResolvedValue({ current: null, snapshot: null, hydrated: false });
    await getCurrentStoreReadbackResponse(request(), ctx);
    expect(vi.mocked(readNativeStoreCartState).mock.calls[0]?.[0].basketId).toBe('session-lookup');
});

it.each([
    { authMode: 'client-context-token', userType: 'guest' },
    { authMode: 'client-context-token', userType: 'registered', usid: 'unsupported' },
    { accessToken: 'expired', accessTokenExpiry: 0, customerId: 'shopper', usid: 'session' },
])('rejects incomplete, unsupported or expired sessions before native inspection: %j', async (auth) => {
    vi.mocked(getAuth).mockReturnValue(auth as ReturnType<typeof getAuth>);
    expect((await getCurrentStoreReadbackResponse(request(), setup())).status).toBe(401);
    expect(readNativeStoreCartState).not.toHaveBeenCalled();
});
