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
import type { RouterContextProvider } from 'react-router';
import { getSessionExpiredReturn } from '@salesforce/storefront-next-runtime/auth/session-expiry';
import { buildUrlFromContext, stripMrtBasePathFromUrl } from '@/lib/url.server';
import { routes } from '@/route-paths';
import { getSafeReturnUrl } from '@/lib/utils';

/**
 * Build the storefront's expired-session redirect using the provider-independent SDK policy.
 * Auth providers retain ownership of cookies, credentials and recovery-loop guards.
 * @param options.returnTo - Optional document destination already validated by the caller.
 * @param options.status - Optional redirect status selected by the provider for that destination.
 * @environment MRT_ENV_BASE_PATH - Optional deployment basename, e.g. `/shop`; removed from
 * the return URL and applied once to the site/locale-aware login URL by the URL helpers.
 */
export function createSessionExpiredRedirect(
    request: Request,
    context: Readonly<RouterContextProvider>,
    options: { returnTo?: string | null; status?: 303 | 307 } = {}
): Response {
    const { path, status } = getSessionExpiredReturn(request, options);
    const returnUrl = stripMrtBasePathFromUrl(path);
    const loginUrl = buildUrlFromContext(routes.login, context);
    const params = new URLSearchParams({ returnUrl, error: 'session_expired' });

    return new Response(null, {
        status: options.status ?? status,
        headers: {
            Location: getSafeReturnUrl(`${loginUrl}${loginUrl.includes('?') ? '&' : '?'}${params.toString()}`),
            'Cache-Control': 'no-store',
            'x-sfnext-auth-recovery': '1',
        },
    });
}
