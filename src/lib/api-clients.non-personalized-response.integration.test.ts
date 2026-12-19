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
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Middleware } from '@/scapi';
import { authContext, authStorageContext } from '@/middlewares/auth.utils';
import { loggerContext } from '@/lib/logger.server';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import type { Logger } from '@/lib/logger';
import type { NonPersonalizedResponseClassifier } from '@/lib/scapi/non-personalized-response.server';
import { setContextDegraded } from '@/lib/auth/context-readiness.server';
import { createApiClients } from './api-clients.server';

type TestClientEntry = {
    key: string;
    basePath: string;
    ops: Record<string, { m: string; b: string; s: string }>;
    locale: boolean;
    orgPrefix: boolean;
};

const mocks = vi.hoisted(() => ({
    customClients: [] as TestClientEntry[],
    classifier: vi.fn<NonPersonalizedResponseClassifier>(),
    defaultClassifier: undefined as NonPersonalizedResponseClassifier | undefined,
    builtInUseSpies: [] as Array<ReturnType<typeof vi.spyOn>>,
    customUseSpies: [] as Array<ReturnType<typeof vi.spyOn>>,
    classificationMiddlewares: [] as Middleware[],
}));

vi.mock('@/scapi/custom-clients', () => ({
    customClients: mocks.customClients,
}));

vi.mock('@/lib/scapi/non-personalized-response-policy.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/scapi/non-personalized-response-policy.server')>();
    mocks.defaultClassifier = actual.defaultNonPersonalizedResponseClassifier;
    return { ...actual, defaultNonPersonalizedResponseClassifier: mocks.classifier };
});

vi.mock('@/lib/scapi/non-personalized-response.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/scapi/non-personalized-response.server')>();
    return {
        ...actual,
        createNonPersonalizedResponseMiddleware: vi.fn((options) => {
            const middleware = actual.createNonPersonalizedResponseMiddleware(options);
            mocks.classificationMiddlewares.push(middleware);
            return middleware;
        }),
    };
});

vi.mock('@salesforce/storefront-next-runtime/scapi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/scapi')>();
    return {
        ...actual,
        createCommerceApiClients: vi.fn((config) => {
            const clients = actual.createCommerceApiClients(config);
            mocks.builtInUseSpies = Object.keys(actual.BUILT_IN_CLIENT_DEFAULTS).map((key) =>
                vi.spyOn(clients[key as keyof typeof actual.BUILT_IN_CLIENT_DEFAULTS], 'use')
            );
            const createSCAPIClient = clients.createSCAPIClient;
            clients.createSCAPIClient = ((...args) => {
                const client = createSCAPIClient(...args);
                mocks.customUseSpies.push(vi.spyOn(client, 'use'));
                return client;
            }) as typeof clients.createSCAPIClient;
            return clients;
        }),
    };
});

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>();
    return {
        ...actual,
        getConfig: vi.fn(() => ({
            auth: { clientContextTokenEnabled: false },
            commerce: {
                api: {
                    shortCode: 'short-code',
                    clientId: 'client-id',
                    organizationId: 'organization-id',
                    callback: '/callback',
                },
            },
            i18n: { fallbackLng: 'en-US' },
        })),
    };
});

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://storefront.example.com'),
}));

const createContext = (logger?: Logger) => {
    const context = new RouterContextProvider();
    context.set(siteContext, {
        site: { id: 'site-id' },
        locale: { id: 'en-US' },
    } as never);
    context.set(authContext, {
        ref: Promise.resolve({ accessToken: 'access-token', userType: 'guest' as const }),
    });
    context.set(
        authStorageContext,
        new Map([
            ['accessToken', 'access-token'],
            ['userType', 'guest'],
        ])
    );
    context.set(maintenanceContext, createMaintenance());
    context.set(
        loggerContext,
        logger ??
            ({
                debug: vi.fn(),
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            } as unknown as Logger)
    );
    return context;
};

const shopperProductsOverride = (): TestClientEntry => ({
    key: 'shopperProducts',
    basePath: '/product/shopper-products/v1',
    ops: {
        getCategory: { m: 'GET', b: '/organizations/{organizationId}/categories', s: '/{id}' },
    },
    locale: true,
    orgPrefix: false,
});

const loyaltyClient = (): TestClientEntry => ({
    key: 'loyalty',
    basePath: '/custom/loyalty/v1',
    ops: { getOffers: { m: 'GET', b: '', s: '/offers' } },
    locale: false,
    orgPrefix: true,
});

const shopperBasketsOverride = (): TestClientEntry => ({
    key: 'shopperBasketsV2',
    basePath: '/checkout/shopper-baskets/v2',
    ops: {
        createBasket: { m: 'POST', b: '/organizations/{organizationId}/baskets', s: '' },
        getBasket: { m: 'GET', b: '/organizations/{organizationId}/baskets', s: '/{basketId}' },
    },
    locale: false,
    orgPrefix: false,
});

describe('API client non-personalized response integration', () => {
    let requests: Request[];

    beforeEach(() => {
        requests = [];
        mocks.customClients.length = 0;
        mocks.builtInUseSpies = [];
        mocks.customUseSpies = [];
        mocks.classificationMiddlewares = [];
        mocks.classifier.mockImplementation((input) => mocks.defaultClassifier?.(input) ?? false);
        vi.stubGlobal('window', undefined);
        vi.stubGlobal(
            'fetch',
            vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
                requests.push(input instanceof Request ? input : new Request(input, init));
                return Promise.resolve(Response.json({ basketId: 'basket-id' }));
            })
        );
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('classifies reviewed built-ins once and preserves explicit and non-GET requests', async () => {
        const debug = vi.fn();
        const logger = { debug, info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
        const clients = createApiClients(createContext(logger));

        expect(mocks.builtInUseSpies).not.toHaveLength(0);
        expect(
            mocks.builtInUseSpies.every(
                (spy) =>
                    spy.mock.calls.filter(([middleware]: [Middleware]) =>
                        mocks.classificationMiddlewares.includes(middleware)
                    ).length === 1
            )
        ).toBe(true);

        await clients.shopperProducts.getCategory({ params: { path: { id: 'category-id' } } });
        await clients.shopperCustomers.getCustomer({ params: { path: { customerId: 'customer-id' } } });
        await clients.shopperProducts.getCategory({
            params: { path: { id: 'explicit-category' }, query: { personalized: 'none' } },
        });
        await clients.shopperBasketsV2.createBasket({
            params: { query: {} },
            body: { currency: 'USD' },
        });

        expect(new URL(requests[0].url).searchParams.get('personalized')).toBe('none');
        expect(new URL(requests[1].url).searchParams.has('personalized')).toBe(false);
        expect(new URL(requests[2].url).searchParams.get('personalized')).toBe('none');
        expect(requests[3].method).toBe('POST');
        expect(new URL(requests[3].url).searchParams.has('personalized')).toBe(false);
        expect(mocks.classifier).toHaveBeenCalledTimes(2);
        expect(debug.mock.calls.map(([, metadata]) => metadata?.personalizationMode)).toEqual([
            'automatic-none',
            'absent',
            'explicit',
            'absent',
        ]);
    });

    it.each([
        ['override', shopperProductsOverride(), 'getCategory', { params: { path: { id: 'category-id' } } }],
        ['custom', loyaltyClient(), 'getOffers', {}],
    ])('keeps a %s client false by default and permits an exact customer opt-in', async (_kind, entry, method, options) => {
        mocks.customClients.push(entry);
        const clients = createApiClients(createContext()) as unknown as Record<
            string,
            Record<string, (requestOptions: unknown) => Promise<unknown>>
        >;

        await clients[entry.key][method](options);
        expect(new URL(requests.at(-1)?.url ?? '').searchParams.has('personalized')).toBe(false);

        mocks.classifier.mockImplementation(
            (input) =>
                input.client === entry.key &&
                input.provenance === _kind &&
                input.clientBasePath === entry.basePath &&
                input.schemaPath === Object.values(entry.ops)[0].b + Object.values(entry.ops)[0].s
        );
        await clients[entry.key][method](options);

        expect(new URL(requests.at(-1)?.url ?? '').searchParams.get('personalized')).toBe('none');
        expect(mocks.customUseSpies).toHaveLength(1);
        expect(mocks.customUseSpies[0]).toHaveBeenCalledTimes(6);
    });

    it('routes rebuilt basket helpers through the active override middleware', async () => {
        mocks.customClients.push(shopperBasketsOverride());
        mocks.classifier.mockImplementation(
            (input) =>
                input.client === 'shopperBasketsV2' &&
                input.provenance === 'override' &&
                input.schemaPath === '/organizations/{organizationId}/baskets/{basketId}'
        );
        const clients = createApiClients(createContext());

        await clients.basket.getOrCreateBasket({
            params: { path: { basketId: 'basket-id' } },
            body: { currency: 'USD' },
        });

        expect(requests).toHaveLength(1);
        expect(requests[0].url).toContain(
            '/checkout/shopper-baskets/v2/organizations/organization-id/baskets/basket-id'
        );
        expect(new URL(requests[0].url).searchParams.get('personalized')).toBe('none');
    });

    describe('while native context reconciliation is unavailable', () => {
        const degradedContext = () => {
            const context = createContext();
            setContextDegraded(context, { status: 'degraded', kind: 'transient', code: 'STORE_CONTEXT_UNAVAILABLE' });
            return context;
        };

        it('serves classified catalog GETs with personalized=none', async () => {
            const clients = createApiClients(degradedContext());

            await clients.shopperProducts.getCategory({ params: { path: { id: 'category-id' } } });

            expect(requests).toHaveLength(1);
            expect(new URL(requests[0].url).searchParams.get('personalized')).toBe('none');
        });

        it('allows the navigation category read that explicitly sends personalized=none', async () => {
            const clients = createApiClients(degradedContext());

            await clients.shopperProducts.getCategory({
                params: { path: { id: 'root' }, query: { levels: 2, personalized: 'none' } },
            });

            expect(requests).toHaveLength(1);
        });

        it('refuses the explicit category read through a Shopper Products override', async () => {
            mocks.customClients.push(shopperProductsOverride());
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperProducts.getCategory({
                    params: { path: { id: 'root' }, query: { levels: 2, personalized: 'none' } },
                })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED', status: 503 });
            expect(requests).toHaveLength(0);
        });

        it('refuses a caller-supplied personalized=none on other reads because it bypasses classification', async () => {
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperProducts.getProduct({
                    params: { path: { id: 'product-id' }, query: { personalized: 'none' } },
                })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED', status: 503 });
            expect(requests).toHaveLength(0);
        });

        it.each([
            'availability',
            'shipping_methods',
            'recommendations',
            'images,availability',
        ])('refuses a reviewed product read that expands store-dependent data (%s)', async (expand) => {
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperProducts.getProduct({
                    params: { path: { id: 'product-id' }, query: { expand: expand.split(',') as never } },
                })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED', status: 503 });
            expect(requests).toHaveLength(0);
        });

        it('refuses search suggestions that a healthy page started before reconciliation failed', async () => {
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperSearch.getSearchSuggestions({
                    params: { query: { q: 'shirt', expand: ['images', 'prices', 'custom_product_properties'] } },
                })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED', status: 503 });
            expect(requests).toHaveLength(0);
        });

        it('serves search suggestions while the context is ready', async () => {
            const clients = createApiClients(createContext());

            await clients.shopperSearch.getSearchSuggestions({
                params: { query: { q: 'shirt', expand: ['prices'] } },
            });

            expect(requests).toHaveLength(1);
        });

        it('serves a product read that expands only safe data', async () => {
            const clients = createApiClients(degradedContext());

            await clients.shopperProducts.getProduct({
                params: { path: { id: 'product-id' }, query: { expand: ['images', 'variations'] } },
            });

            expect(requests).toHaveLength(1);
        });

        it('still allows store-dependent expansions while the context is ready', async () => {
            const clients = createApiClients(createContext());

            await clients.shopperProducts.getProduct({
                params: { path: { id: 'product-id' }, query: { expand: ['availability'] } },
            });

            expect(requests).toHaveLength(1);
        });

        it('refuses unclassified reads, baskets and writes before any request is sent', async () => {
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperCustomers.getCustomer({ params: { path: { customerId: 'customer-id' } } })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED' });
            await expect(
                clients.shopperBasketsV2.createBasket({ params: { query: {} }, body: { currency: 'USD' } })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED' });
            expect(requests).toHaveLength(0);
        });

        it('refuses a catalog read the classifier does not approve', async () => {
            mocks.classifier.mockReturnValue(false);
            const clients = createApiClients(degradedContext());

            await expect(
                clients.shopperProducts.getCategory({ params: { path: { id: 'category-id' } } })
            ).rejects.toMatchObject({ code: 'CONTEXT_DEGRADED' });
            expect(requests).toHaveLength(0);
        });

        it('leaves a ready context unchanged', async () => {
            const clients = createApiClients(createContext());

            await clients.shopperCustomers.getCustomer({ params: { path: { customerId: 'customer-id' } } });

            expect(requests).toHaveLength(1);
        });
    });

    it('treats a call that the network rejects like any failed fetch for the maintenance gate', async () => {
        const rejection = new Error('network down');
        const context = createContext();
        vi.stubGlobal('fetch', () => Promise.reject(rejection));
        const clients = createApiClients(context);

        await expect(clients.shopperProducts.getCategory({ params: { path: { id: 'category-id' } } })).rejects.toBe(
            rejection
        );

        expect(requests).toHaveLength(0);
        // The gate reports the original error, not a 503 `Response`, so the route middleware does not redirect to the
        // maintenance page.
        await expect(context.get(maintenanceContext).promise).rejects.toBe(rejection);
    });

    describe('maintenance detection', () => {
        const respond =
            (headers: Record<string, string> = {}) =>
            () =>
                Promise.resolve(new Response('{}', { status: headers.sfdc_maintenance ? 503 : 200, headers }));
        const getCategory = (clients: ReturnType<typeof createApiClients>) =>
            clients.shopperProducts.getCategory({ params: { path: { id: 'category-id' } } }).catch(() => undefined);

        it.each([
            'system',
            'site',
        ])('remembers on the request that the first response reports %s maintenance, after the gate locked', async (kind) => {
            const context = createContext();
            vi.stubGlobal('fetch', respond({ sfdc_maintenance: kind }));
            const clients = createApiClients(context);

            await getCategory(clients);

            expect(context.get(maintenanceContext).detected).toBe(true);
            // The lock is the reason the flag exists: the signal is gone from `promise` once the response arrived.
            await expect(context.get(maintenanceContext).promise).resolves.toBe(false);
        });

        it('does not flag a response without the maintenance header', async () => {
            const context = createContext();
            vi.stubGlobal('fetch', respond());

            await getCategory(createApiClients(context));

            expect(context.get(maintenanceContext).detected).toBe(false);
        });

        it('does not flag a maintenance header on a response after the first one', async () => {
            const context = createContext();
            vi.stubGlobal('fetch', respond());
            await getCategory(createApiClients(context));

            vi.stubGlobal('fetch', respond({ sfdc_maintenance: 'system' }));
            await getCategory(createApiClients(context));

            expect(context.get(maintenanceContext).detected).toBe(false);
        });
    });
});
