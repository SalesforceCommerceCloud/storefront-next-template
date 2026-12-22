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
import { afterEach, expect, it, vi } from 'vitest';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { createTestContext } from '@/lib/test-utils';
import { createSessionExpiredRedirect } from './session-expiry.server';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

function context(search = '') {
    const result = createTestContext({ locale: 'en-US', appConfig: { url: { prefix: '/:siteId/:localeId', search } } });
    const site = result.get(siteContext);
    if (!site) throw new Error('Expected site context');
    result.set(siteContext, { ...site, site: { ...site.site, alias: 'global' } });
    return result;
}

function location(response: Response) {
    return new URL(response.headers.get('Location') ?? '', 'https://shop.example');
}

it.each(['GET', 'HEAD'])('builds a site-aware %s redirect with the deployment base path applied once', (method) => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
    const request = new Request('https://shop.example/shop/global/en-US/search?q=shirt', { method });

    const response = createSessionExpiredRedirect(request, context());

    expect(response.status).toBe(307);
    expect(location(response).pathname).toBe('/shop/global/en-US/login');
    expect(location(response).searchParams.get('returnUrl')).toBe('/global/en-US/search');
    expect(location(response).searchParams.get('error')).toBe('session_expired');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
    expect(response.headers.getSetCookie()).toEqual([]);
});

it('sends a mutation to login with 303 and an application-root return URL', () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
    const request = new Request('https://shop.example/shop/action/cart-item-add', { method: 'POST' });

    const response = createSessionExpiredRedirect(request, context());

    expect(response.status).toBe(303);
    expect(location(response).pathname).toBe('/shop/global/en-US/login');
    expect(location(response).searchParams.get('returnUrl')).toBe('/');
});

it('preserves the query of a validated document destination without double-encoding it', () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
    const request = new Request('https://shop.example/shop/action/set-selected-store', { method: 'POST' });

    const response = createSessionExpiredRedirect(request, context(), {
        returnTo: '/shop/global/en-US/search?q=shirt%20dress&sort=price',
    });

    expect(response.status).toBe(303);
    expect(location(response).searchParams.get('returnUrl')).toBe('/global/en-US/search?q=shirt%20dress&sort=price');
});

it('removes only the deployment prefix when it has the same name as the site alias', () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/global');
    const request = new Request('https://shop.example/global/global/en-US/search');

    const response = createSessionExpiredRedirect(request, context());

    expect(location(response).pathname).toBe('/global/global/en-US/login');
    expect(location(response).searchParams.get('returnUrl')).toBe('/global/en-US/search');
});

it('preserves a provider-selected 307 and the query of its validated document destination', () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

    const response = createSessionExpiredRedirect(
        new Request('https://shop.example/shop/resource/basket-refresh.data'),
        context(),
        { returnTo: '/shop/global/en-US/p/necklace?pid=sku', status: 307 }
    );

    expect(response.status).toBe(307);
    expect(location(response).pathname).toBe('/shop/global/en-US/login');
    expect(location(response).searchParams.get('returnUrl')).toBe('/global/en-US/p/necklace?pid=sku');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('x-sfnext-auth-recovery')).toBe('1');
    expect(response.headers.getSetCookie()).toEqual([]);
});

it('builds an unprefixed login URL when site context is unavailable', () => {
    const withoutSite = context();
    withoutSite.set(siteContext, null);

    const response = createSessionExpiredRedirect(new Request('https://shop.example/account'), withoutSite);

    expect(location(response).pathname).toBe('/login');
    expect(location(response).searchParams.get('returnUrl')).toBe('/account');
});

it('retains configured login query parameters alongside the recovery parameters', () => {
    const response = createSessionExpiredRedirect(
        new Request('https://shop.example/global/en-US/account'),
        context('?locale=:localeId')
    );

    expect(location(response).searchParams.get('locale')).toBe('en-US');
    expect(location(response).searchParams.get('returnUrl')).toBe('/global/en-US/account');
    expect(location(response).searchParams.get('error')).toBe('session_expired');
});
