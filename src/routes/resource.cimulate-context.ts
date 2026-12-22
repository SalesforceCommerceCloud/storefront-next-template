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
import type { Route } from './+types/resource.cimulate-context';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { isCimulateEnabled, resolveShopperAgentConfig } from '@/components/cimulate/cimulate.utils';
import {
    CIMULATE_RESTORE_SITE_PARAM,
    CIMULATE_RESTORE_LOCALE_PARAM,
    CIMULATE_RESTORE_NONCE_PARAM,
    type CimulateRestoreContextResponse,
} from '@/lib/cimulate/restore-context.types';
import { isSameOrigin } from '@/lib/origin';
import { getAuth } from '@/middlewares/auth.server';
import { getPublicSessionData } from '@/middlewares/auth.utils';

const NO_STORE_HEADERS = {
    'Cache-Control': 'private, no-store',
    'CDN-Cache-Control': 'no-store',
    'Surrogate-Control': 'no-store',
} as const;

type ErrorCode =
    | 'METHOD_NOT_ALLOWED'
    | 'FORBIDDEN_ORIGIN'
    | 'FEATURE_DISABLED'
    | 'INVALID_REQUEST'
    | 'CONTEXT_MISMATCH'
    | 'CONTEXT_UNAVAILABLE'
    | 'SHOPPER_SESSION_REQUIRED';

function failure(code: ErrorCode, status: number): Response {
    return Response.json(
        { error: { code } },
        { status, headers: { ...NO_STORE_HEADERS, ...(status === 405 && { Allow: 'GET' }) } }
    );
}

function isBoundedValue(value: string | undefined): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\p{Cc}\s]/u.test(value);
}

function singleValue(params: URLSearchParams, name: string): string | undefined {
    const values = params.getAll(name);
    return values.length === 1 && isBoundedValue(values[0]) ? values[0] : undefined;
}

/**
 * Rechecks a BFCache document against the current server context and public shopper session.
 * Detection hints select the requested site and locale through the normal middleware; the reserved
 * expectations prevent a default or stale cookie from silently validating a different context.
 */
export function loader({ request, context }: Route.LoaderArgs): Response {
    if (request.method !== 'GET') return failure('METHOD_NOT_ALLOWED', 405);
    if (!isSameOrigin(request)) return failure('FORBIDDEN_ORIGIN', 403);
    const shopperAgent = resolveShopperAgentConfig(getConfig(context));
    if (!isCimulateEnabled(shopperAgent?.enabled)) return failure('FEATURE_DISABLED', 404);

    const params = new URL(request.url).searchParams;
    const expectedSite = singleValue(params, CIMULATE_RESTORE_SITE_PARAM);
    const expectedLocale = singleValue(params, CIMULATE_RESTORE_LOCALE_PARAM);
    const nonce = singleValue(params, CIMULATE_RESTORE_NONCE_PARAM);
    if (!expectedSite || !expectedLocale || !nonce) return failure('INVALID_REQUEST', 400);

    const resolved = context.get(siteContext);
    if (
        !resolved ||
        !isBoundedValue(resolved.site.id) ||
        !isBoundedValue(resolved.locale.id) ||
        !isBoundedValue(resolved.currency)
    ) {
        return failure('CONTEXT_UNAVAILABLE', 503);
    }
    if (resolved.site.id !== expectedSite || resolved.locale.id !== expectedLocale) {
        return failure('CONTEXT_MISMATCH', 409);
    }

    let clientAuth: CimulateRestoreContextResponse['clientAuth'];
    try {
        clientAuth = getPublicSessionData(getAuth(context));
    } catch {
        return failure('SHOPPER_SESSION_REQUIRED', 401);
    }

    const body: CimulateRestoreContextResponse = {
        nonce,
        storefrontContext: {
            siteId: resolved.site.id,
            localeId: resolved.locale.id,
            currency: resolved.currency,
        },
        clientAuth,
    };
    return Response.json(body, { headers: NO_STORE_HEADERS });
}

export function action(): Response {
    return failure('METHOD_NOT_ALLOWED', 405);
}
