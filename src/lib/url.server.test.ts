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
import { redirect, RouterContextProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSiteSettings, resolveSiteContext, siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import type { AppConfig } from '@/types/config';

import { createTestContext } from '@/lib/test-utils';
import {
    buildUrlFromContext,
    buildResourceUrlFromContext,
    stripMrtBasePathFromUrl,
    toRouterReturnUrl,
} from './url.server';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

function createUrlContext(siteAlias = 'global'): RouterContextProvider {
    const context = createTestContext({
        locale: 'en-US',
        appConfig: { url: { prefix: '/:siteId/:localeId' } },
    }) as RouterContextProvider;
    const currentSiteContext = context.get(siteContext);
    if (!currentSiteContext) throw new Error('Expected site context');
    context.set(siteContext, {
        ...currentSiteContext,
        site: { ...currentSiteContext.site, alias: siteAlias },
    });
    return context;
}

describe('buildUrlFromContext', () => {
    it.each([
        '/login',
        '/c/50%-off?coupon=20%25#summary',
    ])('preserves site, locale, and base path when redirecting to %s', (target) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const response = redirect(buildUrlFromContext(target, createUrlContext()));
        expect(response.headers.get('Location')).toBe(`/shop/global/en-US${target}`);
    });

    it.each([
        [
            '/global/pl-PL/checkout?offer=20%25&label=a%20b#payment',
            '/global/pl-PL/checkout?offer=20%25&label=a%20b#payment',
        ],
        ['/global/en-GB/checkout', '/global/en-GB/checkout'],
        ['/RefArchGlobal/en-GB/checkout', '/RefArchGlobal/en-GB/checkout'],
        ['/us/en-US/checkout', '/us/en-US/checkout'],
        ['/global/en-US/checkout', '/global/pl-PL/global/en-US/checkout'],
        ['/unknown/en-GB/checkout', '/global/pl-PL/unknown/en-GB/checkout'],
        ['/checkout/summary', '/global/pl-PL/checkout/summary'],
        ['/checkout?label=a%20b&coupon=20%25#payment', '/global/pl-PL/checkout?label=a%20b&coupon=20%25#payment'],
    ])('resolves only configured explicit destinations for %s', (target, expected) => {
        const context = createTestContext({ locale: 'pl-PL', appConfig: { url: { prefix: '/:siteId/:localeId' } } });
        expect(buildUrlFromContext(target, context)).toBe(expected);
    });

    it('preserves raw unrelated query fields when configured identity is rewritten', () => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: { url: { prefix: '/:siteId/:localeId', search: '?locale=:localeId' } },
        });
        expect(
            buildUrlFromContext(
                '/us/en-US/checkout?label=a%20b&label=a+b&escape=%2f%25&flag&locale=old&locale=duplicate#pay?x#tail',
                context
            )
        ).toBe('/us/en-US/checkout?label=a%20b&label=a+b&escape=%2f%25&flag&locale=en-US#pay?x#tail');
    });

    it('applies configured query locale parameters for an explicit alternate site', () => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: { url: { prefix: '/:siteId/:localeId', search: '?locale=:localeId&channel=web' } },
        });
        expect(buildUrlFromContext('/us/en-US/checkout?source=signup#payment', context)).toBe(
            '/us/en-US/checkout?source=signup&locale=en-US&channel=web#payment'
        );
    });

    it.each([
        {
            prefix: '/:siteId',
            search: '?locale=:localeId',
            target: '/global/checkout?locale=en-GB#payment',
            expected: '/global/checkout?locale=en-GB#payment',
        },
        {
            prefix: '/:localeId',
            search: '?site=:siteId',
            target: '/en-US/checkout?site=us#payment',
            expected: '/en-US/checkout?site=us#payment',
        },
        {
            prefix: '/:localeId',
            search: '?site=:siteId',
            target: '/english/checkout?site=us#payment',
            expected: '/english/checkout?site=us#payment',
        },
        {
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            target: '/checkout?site=us&locale=en-US#payment',
            expected: '/checkout?site=us&locale=en-US#payment',
        },
        {
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            target: '/checkout?site=us&locale=english#payment',
            expected: '/checkout?site=us&locale=english#payment',
        },
        {
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            target: '/checkout?site=us&locale=pl-PL#payment',
            expected: '/checkout?site=us&locale=english#payment',
        },
        {
            prefix: '/',
            search: '?site=:siteId&locale=:localeId',
            target: '/checkout?site=unknown&locale=unknown#payment',
            expected: '/checkout?site=global&locale=pl-PL#payment',
        },
        {
            prefix: '/:siteId',
            search: '?locale=:localeId',
            target: '/global/checkout?campaign=en-GB#payment',
            expected: '/global/checkout?campaign=en-GB&locale=pl-PL#payment',
        },
        {
            prefix: '/:siteId/:localeId',
            search: '?locale=:localeId',
            target: '/global/pl-PL/checkout?locale=en-GB#payment',
            expected: '/global/pl-PL/checkout?locale=pl-PL#payment',
        },
    ])('honors configured query identity for $target with prefix $prefix', ({ prefix, search, target, expected }) => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix, search },
                localeAliasMap: { 'en-US': 'english' },
                siteDetectionConfig: { order: ['path', 'querystring', 'cookie', 'header'], lookupQuerystring: 'site' },
                localeDetectionConfig: {
                    order: ['path', 'querystring', 'cookie', 'header'],
                    lookupQuerystring: 'locale',
                    lookupFromPathIndex: prefix === '/:localeId' ? 0 : 1,
                },
            },
        });
        expect(buildUrlFromContext(target, context)).toBe(expected);
    });

    it('honors query-first locale detection when path and query identities conflict', () => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix: '/:siteId/:localeId', search: '?locale=:localeId' },
                localeDetectionConfig: { order: ['querystring', 'path'], lookupQuerystring: 'locale' },
            },
        });
        expect(buildUrlFromContext('/global/pl-PL/checkout?locale=en-GB#payment', context)).toBe(
            '/global/pl-PL/checkout?locale=en-GB#payment'
        );
    });

    it.each([
        {
            name: 'query-first global path and US query',
            target: '/global/pl-PL/checkout?site=us&lng=en-US#payment',
            expected: '/global/pl-PL/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
        },
        {
            name: 'query-first US path and global query',
            target: '/us/en-US/checkout?site=global&lng=pl-PL#payment',
            expected: '/us/en-US/checkout?site=global&lng=pl-PL#payment',
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
        },
        {
            name: 'query-first raw site IDs',
            target: '/RefArchGlobal/pl-PL/checkout?site=RefArch&lng=en-US#payment',
            expected: '/RefArchGlobal/pl-PL/checkout?site=RefArch&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
        },
        {
            name: 'query-first locale aliases with MRT',
            target: '/global/polish/checkout?site=us&lng=english#payment',
            expected: '/shop/global/polish/checkout?site=us&lng=english#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
            basePath: '/shop',
        },
        {
            name: 'default path-first detection',
            target: '/global/pl-PL/checkout?site=us&lng=en-US#payment',
            expected: '/global/pl-PL/checkout?site=global&lng=pl-PL#payment',
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
            pathFirst: true,
        },
        {
            name: 'locale-only path selected by query site',
            target: '/english/checkout?site=us&lng=english#payment',
            expected: '/english/checkout?site=us&lng=english#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
            prefix: '/:localeId',
        },
        {
            name: 'locale-only global path and US query',
            target: '/pl-PL/checkout?site=us&lng=en-US#payment',
            expected: '/pl-PL/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
            prefix: '/:localeId',
        },
        {
            name: 'locale-only US path and global query',
            target: '/en-US/checkout?site=global&lng=pl-PL#payment',
            expected: '/en-US/checkout?site=global&lng=pl-PL#payment',
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
            prefix: '/:localeId',
        },
        {
            name: 'locale-only global alias and US query with MRT',
            target: '/polish/checkout?site=us&lng=english#payment',
            expected: '/shop/polish/checkout?site=us&lng=english#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
            prefix: '/:localeId',
            basePath: '/shop',
        },
        {
            name: 'locale-only US alias and global query with MRT',
            target: '/english/checkout?site=global&lng=polish#payment',
            expected: '/shop/english/checkout?site=global&lng=polish#payment',
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
            prefix: '/:localeId',
            basePath: '/shop',
        },
        {
            name: 'unknown locale-only prefix remains an application path',
            target: '/unknown/checkout?site=us&lng=en-US#payment',
            expected: '/en-US/unknown/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
            prefix: '/:localeId',
        },
        {
            name: 'query-selected US locale in a known global prefix',
            target: '/global/en-US/checkout?site=us&lng=en-US#payment',
            expected: '/global/en-US/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
        },
        {
            name: 'query-selected global locale in a known US prefix',
            target: '/us/pl-PL/checkout?site=global&lng=pl-PL#payment',
            expected: '/us/pl-PL/checkout?site=global&lng=pl-PL#payment',
            siteId: 'RefArchGlobal',
            localeId: 'pl-PL',
        },
        {
            name: 'unsupported pathname locale remains an application path',
            target: '/global/unknown/checkout?site=us&lng=en-US#payment',
            expected: '/us/en-US/global/unknown/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
        },
        {
            name: 'unknown pathname site remains an application path',
            target: '/unknown/pl-PL/checkout?site=us&lng=en-US#payment',
            expected: '/us/en-US/unknown/pl-PL/checkout?site=us&lng=en-US#payment',
            siteId: 'RefArch',
            localeId: 'en-US',
        },
    ])('preserves the functional destination with $name', async ({
        target,
        expected,
        siteId,
        localeId,
        basePath = '',
        pathFirst = false,
        prefix = '/:siteId/:localeId',
    }) => {
        // A configured pathname locale remains a prefix even when another site's query identity wins.
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', basePath);
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: {
                url: { prefix, search: '?site=:siteId&lng=:localeId' },
                localeAliasMap: { 'pl-PL': 'polish', 'en-US': 'english' },
                ...(pathFirst
                    ? {}
                    : {
                          siteDetectionConfig: { order: ['querystring', 'path'] },
                          localeDetectionConfig: {
                              order: ['querystring', 'path'],
                              lookupFromPathIndex: prefix === '/:localeId' ? 0 : 1,
                          },
                      }),
            },
        });
        const config = getConfig<AppConfig>(context);
        const settings = createSiteSettings({
            sites: config.commerce.sites.map((site) => ({
                ...site,
                alias: config.siteAliasMap?.[site.id],
                supportedLocales: site.supportedLocales.map((locale) => ({
                    ...locale,
                    alias: config.localeAliasMap?.[locale.id],
                })),
            })),
            defaultSiteId: config.defaultSiteId,
            defaultLocale: 'en-US',
            siteDetectionConfig: config.siteDetectionConfig,
            localeDetectionConfig: config.localeDetectionConfig,
        });
        const incomingIdentity = await resolveSiteContext(
            new Request(`http://localhost${basePath}${target}`),
            settings
        );
        expect(incomingIdentity).toMatchObject({ site: { id: siteId }, locale: { id: localeId } });
        const destination = buildUrlFromContext(target, context);
        expect(destination).toBe(expected);
        const destinationIdentity = await resolveSiteContext(
            new Request(new URL(destination, 'http://localhost')),
            settings
        );
        expect(destinationIdentity).toMatchObject({ site: { id: siteId }, locale: { id: localeId } });
    });

    it('preserves explicit locale aliases with the deployment basename', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: { url: { prefix: '/:siteId/:localeId' }, localeAliasMap: { 'en-GB': 'uk', 'pl-PL': 'pl' } },
        });
        expect(buildUrlFromContext('/global/uk/checkout?source=signup#payment', context)).toBe(
            '/shop/global/uk/checkout?source=signup#payment'
        );
    });

    it('keeps the MRT base path when the site alias matches it', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(buildUrlFromContext('/login', createUrlContext('shop'))).toBe('/shop/shop/en-US/login');
    });

    it.each([
        ['/shop', '/shop/global/en-US/shop'],
        ['/shop/sale', '/shop/global/en-US/shop/sale'],
    ])('keeps the MRT base path when the application route %s collides with it', (to, expected) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(buildUrlFromContext(to, createUrlContext())).toBe(expected);
    });

    it('applies the MRT base path to the application root', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(buildUrlFromContext('/', createUrlContext())).toBe('/shop/global/en-US/');
    });

    it.each([
        ['/', '/global/en-US/'],
        ['/?source=signup', '/global/en-US/?source=signup'],
        ['/#welcome', '/global/en-US/#welcome'],
        ['/?source=signup#welcome', '/global/en-US/?source=signup#welcome'],
    ])('preserves the current site and locale for home destination %s', (target, expected) => {
        expect(buildUrlFromContext(target, createUrlContext())).toBe(expected);
    });

    it('uses site and locale aliases when building the homepage', () => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: { url: { prefix: '/:siteId/:localeId' }, localeAliasMap: { 'pl-PL': 'pl' } },
        });

        expect(buildUrlFromContext('/', context)).toBe('/global/pl/');
    });

    it('applies configured query parameters to the homepage', () => {
        const context = createTestContext({
            locale: 'pl-PL',
            appConfig: { url: { prefix: '/:siteId', search: '?locale=:localeId' } },
        });

        expect(buildUrlFromContext('/?source=signup#welcome', context)).toBe(
            '/global/?source=signup&locale=pl-PL#welcome'
        );
    });

    it.each(['', '/'])('leaves the homepage unprefixed for URL prefix %j', (prefix) => {
        const context = createTestContext({ appConfig: { url: { prefix } } });

        expect(buildUrlFromContext('/', context)).toBe('/');
        expect(buildUrlFromContext('/?source=signup#welcome', context)).toBe('/?source=signup#welcome');
    });

    it('keeps home destinations usable without site context', () => {
        const context = createUrlContext();
        context.set(siteContext, null);

        expect(buildUrlFromContext('/?source=signup#welcome', context)).toBe('/?source=signup#welcome');
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        expect(buildUrlFromContext('/', context)).toBe('/shop/');
    });

    it.each([
        'https://example.com/sale',
        '//example.com/sale',
    ])('does not apply the MRT base path to external target %s', (to) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(buildUrlFromContext(to, createUrlContext())).toBe(to);
    });
});

describe('toRouterReturnUrl', () => {
    it.each([
        [
            '/shop',
            '/',
            '?site=:siteId&locale=:localeId',
            '/shop/checkout?coupon=a%2Fb#payment',
            '/shop/checkout?coupon=a%2Fb&site=global&locale=pl-PL#payment',
        ],
        [
            '/store/shop',
            '/:siteId',
            '?locale=:localeId',
            '/store/shop/cart?x=1#section',
            '/global/store/shop/cart?x=1&locale=pl-PL#section',
        ],
    ])('retains a functional path equal to basename %s', (base, prefix, search, target, expected) => {
        vi.stubGlobal('window', { _BASE_PATH: base });
        const context = createTestContext({ locale: 'pl-PL', appConfig: { url: { prefix, search } } });
        expect(toRouterReturnUrl(target, context)).toBe(expected);
    });

    it('validates unsafe targets before contextualizing them', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        expect(toRouterReturnUrl('//evil.example', createUrlContext())).toBe('/global/en-US/');
    });
});

describe('stripMrtBasePathFromUrl', () => {
    it.each([
        '/shop//evil.example',
        '/shop/.//evil.example',
        '/shop/\\\\evil.example',
    ])('rejects destinations made unsafe by removing the MRT prefix: %s', (target) => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        expect(stripMrtBasePathFromUrl(target)).toBe('/');
    });

    it('removes an MRT base path while preserving query parameters and fragments', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(stripMrtBasePathFromUrl('/shop/cart?coupon=fall#summary')).toBe('/cart?coupon=fall#summary');
    });

    it('normalizes the exact MRT base path to the application root', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(stripMrtBasePathFromUrl('/shop?source=login')).toBe('/?source=login');
    });

    it('leaves unrelated and external URLs unchanged', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');

        expect(stripMrtBasePathFromUrl('/shopping/cart')).toBe('/shopping/cart');
        expect(stripMrtBasePathFromUrl('https://example.com/shop/cart')).toBe('https://example.com/shop/cart');
        expect(stripMrtBasePathFromUrl('//example.com/shop/cart')).toBe('//example.com/shop/cart');
    });
});

describe('buildResourceUrlFromContext', () => {
    it('excludes action/resource prefixes while retaining a deployment basename and page routing', () => {
        vi.stubGlobal('window', undefined);
        vi.stubEnv('MRT_ENV_BASE_PATH', '/shop');
        const context = createTestContext({
            locale: 'en-US',
            appConfig: {
                url: {
                    prefix: '/:siteId/:localeId',
                    excludeRoutes: ['/action/**', '/resource/**'],
                },
            },
        }) as RouterContextProvider;
        expect(buildResourceUrlFromContext('/action/set-selected-store', context)).toBe(
            '/shop/action/set-selected-store'
        );
        expect(buildResourceUrlFromContext('/resource/store-change-status', context)).toBe(
            '/shop/resource/store-change-status'
        );
        expect(buildUrlFromContext('/cart', context)).toContain('/en-US/cart');
    });
});
