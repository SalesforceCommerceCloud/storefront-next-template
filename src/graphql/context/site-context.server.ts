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
/** `context.siteContext`: the site, locale and currency of the request. */
import type { RouterContextProvider } from 'react-router';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { GraphqlSiteContext } from './types';

/** The site, locale and currency the site context middleware resolved; the currency is trimmed and upper-cased. */
export function requestSiteContext(routerContext: Readonly<RouterContextProvider>): GraphqlSiteContext {
    const resolved = routerContext.get(siteContext);
    if (!resolved) throw new Error('Site context not initialized. Ensure site context middleware is configured.');
    const currency = typeof resolved.currency === 'string' ? resolved.currency.trim().toUpperCase() : '';
    if (!currency) throw new Error('Site context has no currency. Set defaultCurrency on the site.');
    return { site: resolved.site, locale: resolved.locale, currency };
}
