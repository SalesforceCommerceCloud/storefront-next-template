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
/** `requestSiteContext`: the site, locale and upper-cased currency of the request, and the errors when they are missing. */
import { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { describe, expect, test } from 'vitest';
import { requestSiteContext } from './site-context.server';

const routerContextWith = (resolved: unknown) => {
    const routerContext = new RouterContextProvider();
    routerContext.set(siteContext, resolved as never);
    return routerContext;
};

describe('requestSiteContext', () => {
    test("returns the request's site and locale and the trimmed, upper-cased currency", () => {
        const site = { id: 'EU' };
        const locale = { id: 'de-DE' };

        expect(requestSiteContext(routerContextWith({ site, locale, currency: ' eur ' }))).toEqual({
            site,
            locale,
            currency: 'EUR',
        });
    });

    test('refuses a router context without a site context', () => {
        expect(() => requestSiteContext(routerContextWith(null))).toThrow('Site context not initialized');
    });

    test.each([[undefined], [''], ['  ']])('refuses a site context whose currency is %j', (currency) => {
        expect(() =>
            requestSiteContext(routerContextWith({ site: { id: 'EU' }, locale: { id: 'de-DE' }, currency }))
        ).toThrow('Site context has no currency. Set defaultCurrency on the site.');
    });
});
