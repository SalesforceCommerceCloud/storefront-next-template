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
import { describe, expect, it } from 'vitest';
import { resolveTargetIdentity, type ResolveTargetIdentityInput } from './resolve-target-identity';

const sites = [
    {
        id: 'Global',
        defaultCurrency: 'PLN',
        defaultLocale: 'pl-PL',
        supportedCurrencies: ['PLN'],
        supportedLocales: [
            { id: 'pl-PL', preferredCurrency: 'PLN' },
            { id: 'en-GB', preferredCurrency: 'GBP' },
        ],
    },
    {
        id: 'US',
        defaultCurrency: 'USD',
        defaultLocale: 'en-US',
        supportedCurrencies: ['USD'],
        supportedLocales: [{ id: 'en-US', preferredCurrency: 'USD' }],
    },
];
const input: ResolveTargetIdentityInput = {
    pathname: '/checkout',
    search: '',
    urlConfig: { prefix: '/:siteId/:localeId', search: '?site=:siteId&lng=:localeId' },
    sites,
    siteAliasMap: { Global: 'global', US: 'us' },
    localeAliasMap: { 'pl-PL': 'polish', 'en-US': 'english' },
    current: { site: sites[0], locale: sites[0].supportedLocales[0] },
};

describe('resolveTargetIdentity', () => {
    it.each([
        {
            name: 'ordinary destination keeps current identity implicit',
            pathname: '/checkout',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'full aliased destination',
            pathname: '/us/english/checkout',
            want: { hasExplicitPrefix: true, params: { siteId: 'us', localeId: 'english' } },
        },
        {
            name: 'raw catalog IDs',
            pathname: '/Global/en-GB/checkout',
            want: { hasExplicitPrefix: true, params: { siteId: 'Global', localeId: 'en-GB' } },
        },
        {
            name: 'unknown site is functional path',
            pathname: '/unknown/polish/checkout',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'unsupported locale is functional path',
            pathname: '/global/en-US/checkout',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'known site with unknown locale is functional path',
            pathname: '/global/unknown/checkout',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'path-first wins conflict',
            pathname: '/global/polish/checkout',
            search: '?site=us&lng=english',
            want: { hasExplicitPrefix: true, params: { siteId: 'global', localeId: 'polish' } },
        },
        {
            name: 'configured query alternate site falls back to its default locale',
            search: '?site=us&lng=pl-PL',
            want: { hasExplicitPrefix: false, params: { siteId: 'us', localeId: 'english' } },
        },
        {
            name: 'invalid query identity has no override',
            search: '?site=unknown&lng=unknown',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'ordinary query data cannot select identity',
            search: '?campaign=us&language=en-GB',
            want: { hasExplicitPrefix: false, params: {} },
        },
        {
            name: 'query locale alone is a locale override',
            search: '?lng=en-GB',
            want: { hasExplicitPrefix: false, params: { localeId: 'en-GB' } },
        },
    ])('$name', ({ pathname = input.pathname, search = '', want }) => {
        expect(resolveTargetIdentity({ ...input, pathname, search })).toEqual(want);
    });

    it.each([
        {
            name: 'source site locale remains a full prefix',
            pathname: '/global/polish/checkout',
            search: '?site=us&lng=english',
            params: { siteId: 'us', localeId: 'english' },
            hasExplicitPrefix: true,
        },
        {
            name: 'selected site locale remains a full prefix',
            pathname: '/global/english/checkout',
            search: '?site=us&lng=english',
            params: { siteId: 'us', localeId: 'english' },
            hasExplicitPrefix: true,
        },
        {
            name: 'reverse source site locale remains a full prefix',
            pathname: '/us/en-US/checkout',
            search: '?site=global&lng=polish',
            params: { siteId: 'global', localeId: 'polish' },
            hasExplicitPrefix: true,
        },
        {
            name: 'unknown site never becomes a prefix',
            pathname: '/unknown/polish/checkout',
            search: '?site=us&lng=english',
            params: { siteId: 'us', localeId: 'english' },
            hasExplicitPrefix: false,
        },
        {
            name: 'unknown locale never becomes a prefix',
            pathname: '/global/unknown/checkout',
            search: '?site=us&lng=english',
            params: { siteId: 'us', localeId: 'english' },
            hasExplicitPrefix: false,
        },
    ])('query-first $name', ({ name: _name, pathname, search, ...want }) => {
        expect(
            resolveTargetIdentity({
                ...input,
                pathname,
                search,
                siteDetectionConfig: { order: ['querystring', 'path'] },
                localeDetectionConfig: { order: ['querystring', 'path'] },
            })
        ).toEqual(want);
    });

    it.each([
        { pathname: '/polish/checkout', hasExplicitPrefix: true },
        { pathname: '/english/checkout', hasExplicitPrefix: true },
        { pathname: '/unknown/checkout', hasExplicitPrefix: false },
    ])('recognizes only known locale-only prefix $pathname', ({ pathname, hasExplicitPrefix }) => {
        expect(
            resolveTargetIdentity({
                ...input,
                pathname,
                search: '?site=us&lng=english',
                urlConfig: { ...input.urlConfig, prefix: '/:localeId' },
                siteDetectionConfig: { order: ['querystring', 'path'] },
                localeDetectionConfig: { order: ['querystring', 'path'] },
            })
        ).toEqual({ hasExplicitPrefix, params: { siteId: 'us', localeId: 'english' } });
    });

    it('ignores query identity unless both configured and enabled for detection', () => {
        expect(
            resolveTargetIdentity({
                ...input,
                search: '?site=us&lng=en-GB',
                urlConfig: { prefix: '/' },
                siteDetectionConfig: { order: ['querystring'] },
            })
        ).toEqual({ hasExplicitPrefix: false, params: {} });
        expect(
            resolveTargetIdentity({
                ...input,
                search: '?site=us&lng=en-GB',
                siteDetectionConfig: { order: ['cookie', 'header'] },
                localeDetectionConfig: { order: ['cookie', 'header'] },
            })
        ).toEqual({ hasExplicitPrefix: false, params: {} });
        expect(
            resolveTargetIdentity({
                ...input,
                search: '?site=us&lng=en-GB',
                siteDetectionConfig: { order: ['querystring'], lookupQuerystring: 'other' },
                localeDetectionConfig: { order: ['querystring'], lookupQuerystring: 'other' },
            })
        ).toEqual({ hasExplicitPrefix: false, params: {} });
    });

    it('retains the current supported locale when selecting a site without an explicit locale', () => {
        expect(
            resolveTargetIdentity({
                ...input,
                search: '?site=global',
                current: { site: sites[0], locale: sites[0].supportedLocales[1] },
            })
        ).toEqual({ hasExplicitPrefix: false, params: { siteId: 'global', localeId: 'en-GB' } });
    });

    it('recognizes a site-only prefix and does not mutate input catalogs or detection order', () => {
        const before = structuredClone(input);
        expect(
            resolveTargetIdentity({ ...input, pathname: '/us/checkout', urlConfig: { prefix: '/:siteId' } })
        ).toEqual({ hasExplicitPrefix: true, params: { siteId: 'us', localeId: 'english' } });
        expect(input).toEqual(before);
    });
});
