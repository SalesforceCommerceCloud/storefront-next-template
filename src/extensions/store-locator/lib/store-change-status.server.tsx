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
import {
    withStoreChangeQuery,
    requestsStoreChangeDocument,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
import type { RouterContextProvider } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { getConfirmedStoreChangeConfig } from '@/extensions/store-locator/lib/confirmed-store-change.server';
import { getConfirmedStoreChangeStatusResponse } from '@/extensions/store-locator/lib/confirmed-store-change-status.server';
import { hasCurrentShopperSession } from '@/lib/auth/session-customer-id.server';
import { buildResourceUrlFromContext } from '@/lib/url.server';
import { resourceRoutes } from '@/route-paths';
import type { StoreChangeStatus } from '@/extensions/store-locator/lib/store-change';
import {
    getCurrentStoreReadbackResponse,
    requestsCurrentStoreReadback,
} from '@/extensions/store-locator/lib/store-change-readback.server';

/** Explicit current-state GETs are observations, separate from durable operation status. */
export function getStoreChangeDiagnosticResponse(
    request: Request,
    context: Readonly<RouterContextProvider>
): Response | Promise<Response> {
    if (getConfirmedStoreChangeConfig(context) && !requestsCurrentStoreReadback(request))
        return getConfirmedStoreChangeStatusResponse(request, context);
    return requestsCurrentStoreReadback(request)
        ? getCurrentStoreReadbackResponse(request, context)
        : getStoreChangeStatusResponse(request, context);
}

/**
 * Reachable while context reconciliation is blocked. This capability gate
 * performs no commerce read/write, cookie repair, authentication replay or basket
 * transfer. There is no operation ledger/producer yet, so every supplied operation
 * ID is absent (404), never an inferred completed or failed operation.
 */
export function getStoreChangeStatusResponse(request: Request, context: Readonly<RouterContextProvider>): Response {
    const headers = new Headers({
        'Cache-Control': 'private, no-store',
        Vary: 'Accept',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        headers.set('Allow', 'GET, HEAD');
        return Response.json({ code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers });
    }
    let status: number;
    let result: StoreChangeStatus;
    if (!hasCurrentShopperSession(context)) {
        status = 401;
        result = { status: 'unauthenticated', code: 'STORE_CONTEXT_AUTH_REQUIRED' };
    } else if (new URL(request.url).searchParams.has('operationId')) {
        status = 404;
        result = { status: 'not-found', code: 'STORE_CHANGE_OPERATION_NOT_FOUND' };
    } else {
        status = 503;
        result = { status: 'unsupported', code: 'STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', canMutate: false };
    }
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    if (!requestsStoreChangeDocument(request)) return Response.json(result, { status, headers });
    const { t, i18next } = getTranslation(context);
    // One document works without hydration or ordinary commerce providers. A
    // clean self-link drops tokens/query qualifiers rather than replaying them.
    const title = t('extStoreLocator:storeLocator.recovery.title');
    const message = t('extStoreLocator:storeLocator.recovery.unavailable');
    const checkAgain = t('extStoreLocator:storeLocator.recovery.checkAgain');
    headers.set('Content-Type', 'text/html; charset=utf-8');
    return new Response(
        `<!doctype html>${renderToStaticMarkup(
            <html lang={i18next.language}>
                <head>
                    <meta charSet="utf-8" />
                    <meta name="viewport" content="width=device-width, initial-scale=1" />
                    <title>{title}</title>
                </head>
                <body>
                    <main>
                        <h1>{title}</h1>
                        <p role="status">{message}</p>
                        <a
                            href={withStoreChangeQuery(
                                buildResourceUrlFromContext(resourceRoutes.storeChangeStatus, context),
                                'format',
                                'document'
                            )}>
                            {checkAgain}
                        </a>
                        <p>
                            <a
                                href={withStoreChangeQuery(
                                    withStoreChangeQuery(
                                        buildResourceUrlFromContext(resourceRoutes.storeChangeStatus, context),
                                        'format',
                                        'document'
                                    ),
                                    'view',
                                    'current'
                                )}>
                                {t('extStoreLocator:storeLocator.recovery.inspectCurrent')}
                            </a>
                        </p>
                    </main>
                </body>
            </html>
        )}`,
        { status, headers }
    );
}
