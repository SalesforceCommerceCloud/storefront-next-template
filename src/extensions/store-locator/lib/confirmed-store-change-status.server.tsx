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
import { randomUUID } from 'node:crypto';
import {
    withStoreChangeQuery,
    requestsStoreChangeDocument,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
import type { RouterContextProvider } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { bindAuthContext } from '@/lib/auth/context-binding';
import { authGenerationContext } from '@/lib/auth/auth-generation.server';
import { hasCurrentShopperSession } from '@/lib/auth/session-customer-id.server';
import {
    readInitialStoreChangeConsent,
    isStoreChangeOperationId,
} from '@/extensions/store-locator/lib/confirmed-store-change.server';
import { buildUrlFromContext, buildResourceUrlFromContext } from '@/lib/url.server';
import { resourceRoutes, routes } from '@/route-paths';
import type { StoreChangeStatus } from '@/extensions/store-locator/lib/store-change';

/** Explicitly configured status lookup. GET never calculates, repairs native state or resumes a write. */
export async function getConfirmedStoreChangeStatusResponse(
    request: Request,
    context: Readonly<RouterContextProvider>
): Promise<Response> {
    const headers = new Headers({
        'Cache-Control': 'private, no-store',
        Vary: 'Accept',
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
    });
    if (request.method !== 'GET' && request.method !== 'HEAD')
        return Response.json(
            { code: 'METHOD_NOT_ALLOWED' },
            { status: 405, headers: { ...Object.fromEntries(headers), Allow: 'GET, HEAD' } }
        );
    if (!hasCurrentShopperSession(context))
        return Response.json(
            { storeChange: { status: 'unauthenticated', code: 'STORE_CONTEXT_AUTH_REQUIRED' } },
            { status: 401, headers }
        );
    const requested = new URL(request.url).searchParams.get('operationId');
    if (requested !== null && !isStoreChangeOperationId(requested))
        return Response.json({ code: 'INVALID_OPERATION_ID' }, { status: 400, headers });
    // There is no persisted operation ledger. Historical IDs never attest completion.
    let result: { storeChange: StoreChangeStatus } = {
        storeChange: { status: 'not-found', code: 'STORE_CHANGE_OPERATION_NOT_FOUND' },
    };
    let status = 404;
    let consent: Awaited<ReturnType<typeof readInitialStoreChangeConsent>> = null;
    try {
        if (!requested && request.method === 'GET' && requestsStoreChangeDocument(request)) {
            consent = await readInitialStoreChangeConsent(request, context);
            if (consent) status = 200;
        }
    } catch (error) {
        if (request.signal.aborted) throw error;
        // Unknown/stale/native failures never reveal intent, eligibility or an unverified basket.
        result = {
            storeChange: { status: 'unsupported', code: 'STORE_CHANGE_WRITE_PROTECTION_UNAVAILABLE', canMutate: false },
        };
        status = 503;
    }
    if (request.method === 'HEAD') return new Response(null, { status, headers });
    if (!requestsStoreChangeDocument(request)) return Response.json(result, { status, headers });
    const { t, i18next } = getTranslation(context);
    const title = t('extStoreLocator:storeLocator.recovery.title');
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
                        <p role="alert">
                            {t(
                                consent
                                    ? 'extStoreLocator:storeLocator.recovery.chooseForExistingCart'
                                    : 'extStoreLocator:storeLocator.recovery.unavailable'
                            )}
                        </p>
                        {consent && (
                            <form
                                method="post"
                                action={bindAuthContext(
                                    withStoreChangeQuery(
                                        buildResourceUrlFromContext(resourceRoutes.setSelectedStore, context),
                                        'format',
                                        'document'
                                    ),
                                    context.get(authGenerationContext)?.current?.id
                                )}>
                                <input type="hidden" name="intent" value="set" />
                                <input type="hidden" name="operationId" value={randomUUID()} />
                                <input type="hidden" name="expectedRevision" value={consent.expectedRevision} />
                                <label htmlFor="store-choice">
                                    {t('extStoreLocator:storeLocator.entry.chooseStore')}
                                </label>
                                <select id="store-choice" name="storeId" required>
                                    {consent.stores.map((store) => (
                                        <option key={store.id} value={store.id}>
                                            {store.name}
                                        </option>
                                    ))}
                                </select>
                                <label htmlFor="mode-choice">
                                    {t('extStoreLocator:storeLocator.entry.chooseMode')}
                                </label>
                                <select id="mode-choice" name="fulfillmentMode" required>
                                    {consent.modes.map((mode) => (
                                        <option key={mode} value={mode}>
                                            {t(`extStoreLocator:storeLocator.entry.${mode}`)}
                                        </option>
                                    ))}
                                </select>
                                <button type="submit">
                                    {t('extStoreLocator:storeLocator.recovery.continueChange')}
                                </button>
                            </form>
                        )}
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

/** Render document-form failures as a recoverable page; fetchers retain their structured response. */
export function getStoreChangeFailureDocument(
    request: Request,
    context: Readonly<RouterContextProvider>,
    code: string,
    status: number,
    responseHeaders?: HeadersInit
): Response | null {
    if (!requestsStoreChangeDocument(request)) return null;
    const { t, i18next } = getTranslation(context);
    const headers = new Headers(responseHeaders);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Referrer-Policy', 'same-origin');
    headers.set('Vary', 'Accept');
    const title = t('extStoreLocator:storeLocator.recovery.title');
    const message =
        code === 'STORE_CHANGE_PAYMENT_BLOCKED'
            ? t('extStoreLocator:storeLocator.selection.paymentBlocked')
            : code === 'STORE_CHANGE_MULTIPLE_DELIVERY_GROUPS'
              ? t('extStoreLocator:storeLocator.selection.multipleDeliveryGroups')
              : t('extStoreLocator:storeLocator.recovery.retryMessage');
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
                        <p role="alert">{message}</p>
                        <p>
                            <a
                                href={withStoreChangeQuery(
                                    buildResourceUrlFromContext(resourceRoutes.storeChangeStatus, context),
                                    'format',
                                    'document'
                                )}>
                                {t('extStoreLocator:storeLocator.recovery.inspectCurrent')}
                            </a>
                        </p>
                        <p>
                            <a href={buildUrlFromContext(routes.checkout, context)}>
                                {t('extStoreLocator:storeLocator.selection.returnToCheckout')}
                            </a>
                        </p>
                    </main>
                </body>
            </html>
        )}`,
        { status, headers }
    );
}
