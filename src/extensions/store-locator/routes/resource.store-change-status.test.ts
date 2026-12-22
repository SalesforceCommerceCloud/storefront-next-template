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
import { createMemoryRouter, RouterContextProvider, type LoaderFunctionArgs } from 'react-router';
import i18next from 'i18next';
import french from '@/extensions/store-locator/locales/fr-FR/translations.json';
import british from '@/extensions/store-locator/locales/en-GB/translations.json';
import { getAuth } from '@/middlewares/auth.server';
import { loader, shouldRevalidate } from './resource.store-change-status';

vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: (path: string) => `/MarketStreet/${translations.language}${path}`,
    buildResourceUrlFromContext: (path: string) => `/MarketStreet/${translations.language}${path}`,
}));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({ i18next: translations, t: translations.t }),
}));
const translations = i18next.createInstance();
await translations.init({
    lng: 'fr-FR',
    fallbackLng: 'en-GB',
    resources: { 'fr-FR': { extStoreLocator: french }, 'en-GB': { extStoreLocator: british } },
});
// Status must never resolve, create, transfer, calculate, or publish commerce state.
vi.mock('@/lib/api-clients.server', () => ({
    createApiClients: () => {
        throw new Error('Unexpected commerce request');
    },
}));

function run(path = '', init: RequestInit = {}) {
    return loader({
        request: new Request(`https://shop.example/resource/store-change-status${path}`, init),
        context: new RouterContextProvider(),
        params: {},
        url: new URL(`https://shop.example/resource/store-change-status${path}`),
        pattern: '/resource/store-change-status',
    } as LoaderFunctionArgs);
}

beforeEach(async () => {
    await translations.changeLanguage('fr-FR');
    vi.mocked(getAuth).mockReturnValue({
        accessToken: 'token',
        accessTokenExpiry: Date.now() + 60000,
        customerId: 'customer',
        usid: 'usid',
        userType: 'registered',
    } as ReturnType<typeof getAuth>);
});

it('requires a usable authenticated session and never exposes a result', async () => {
    vi.mocked(getAuth).mockReturnValue({} as ReturnType<typeof getAuth>);
    const response = await run();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ status: 'unauthenticated', code: 'STORE_CONTEXT_AUTH_REQUIRED' });
});

it.each([
    'guest',
    'registered',
] as const)('reports unsupported apply truthfully for %s without publishing a basket', async (userType) => {
    vi.mocked(getAuth).mockReturnValue({
        accessToken: 'token',
        accessTokenExpiry: Date.now() + 60000,
        customerId: 'customer',
        usid: 'changed-usid',
        userType,
    } as ReturnType<typeof getAuth>);
    const response = await run('?storeId=forged&basketId=forged&sourceBasketId=forged', {
        headers: { Cookie: 'selectedStoreInfo=forged;storeChoiceRecord=forged' },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await response.json()).toEqual({
        status: 'unsupported',
        code: 'STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE',
        canMutate: false,
    });
});

it('does not invent durable operations or disclose whether another shopper owns an ID', async () => {
    const response = await run('?operationId=another-shoppers-operation');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ status: 'not-found', code: 'STORE_CHANGE_OPERATION_NOT_FOUND' });
});

it('renders fallback labels in a French-locale document without unsafe recovery actions', async () => {
    const response = await run('?code=consumed-secret&storeId=forged', { headers: { Accept: 'text/html' } });
    const html = await response.text();
    expect(response.status).toBe(503);
    expect(response.headers.get('Content-Type')).toContain('text/html');
    expect(html).toContain('lang="fr-FR"');
    expect(html).toContain('<main');
    expect(html).toContain('role="status"');
    expect(html).toContain(british.storeLocator.recovery.title);
    expect(html).toContain('/MarketStreet/fr-FR/resource/store-change-status');
    expect(html).not.toContain('consumed-secret');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('basketId');
});

it.each(['fr-FR', 'en-GB'])('has localized recovery document markup for %s', async (locale) => {
    await translations.changeLanguage(locale);
    const html = await (await run('', { headers: { Accept: 'text/html' } })).text();
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toMatchSnapshot();
});

it('supports bodyless HEAD and rejects mutations', async () => {
    expect(await (await run('', { method: 'HEAD' })).text()).toBe('');
    const response = await run('', { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, HEAD');
});

it('loads fresh observations explicitly without revalidating them after the confirmed mutation', async () => {
    const inspect = vi.fn(() => ({ status: 'observed' }));
    const apply = vi.fn(() => ({ success: true }));
    const router = createMemoryRouter([
        { id: 'home', path: '/' },
        { id: 'inspection', path: '/inspect', loader: inspect, shouldRevalidate },
        { id: 'apply', path: '/apply', action: apply },
    ]);
    try {
        router.getFetcher('inspection');
        await router.fetch('inspection', 'home', '/inspect');
        expect(inspect).toHaveBeenCalledTimes(1);
        await router.fetch('apply', 'home', '/apply', { formMethod: 'post', formData: new FormData() });
        expect(apply).toHaveBeenCalledTimes(1);
        expect(inspect).toHaveBeenCalledTimes(1);
        await router.fetch('inspection', 'home', '/inspect');
        expect(inspect).toHaveBeenCalledTimes(2);
    } finally {
        router.dispose();
    }
});

it('accepts CCT guest identity without claiming operation support or completion', async () => {
    vi.mocked(getAuth).mockReturnValue({
        authMode: 'client-context-token',
        usid: 'verified-session',
        userType: 'guest',
    } as ReturnType<typeof getAuth>);
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: 'unsupported' });
});
