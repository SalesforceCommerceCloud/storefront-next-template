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
import { getLogger } from '@/lib/logger.server';
import {
    withStoreChangeQuery,
    requestsStoreChangeDocument,
} from '@/extensions/store-locator/lib/store-change-recovery-path';
import type { RouterContextProvider } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { readNativeStoreCartState } from '@/lib/cart/store-cart/assessment.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getTranslation } from '@salesforce/storefront-next-runtime/i18n';
import { createApiClients } from '@/lib/api-clients.server';
import { getAuth } from '@/middlewares/auth.server';
import { getSessionCustomerId, hasCurrentShopperSession } from '@/lib/auth/session-customer-id.server';
import { getBasket, basketMetadataContext } from '@/middlewares/basket.server';
import { isBasketAssignedToStore } from '@/lib/cart/local-inventory';
import { buildResourceUrlFromContext } from '@/lib/url.server';
import { resourceRoutes } from '@/route-paths';
import {
    resolveConfirmedStoreChangePolicy,
    isStoreCartFulfillmentMode,
} from '@/lib/shopper-context/store-change-policy';
import { readInitialStoreChangeConsent } from '@/extensions/store-locator/lib/confirmed-store-change.server';
import type { StoreChangeInspection } from '@/extensions/store-locator/lib/store-change';

type Context = Readonly<RouterContextProvider>;
export function requestsCurrentStoreReadback(request: Request): boolean {
    const url = new URL(request.url);
    return (
        request.method === 'GET' && url.searchParams.get('view') === 'current' && !url.searchParams.has('operationId')
    );
}
/** Explicit readback while ordinary reconciliation is blocked. Never publish a completion, trust a
 * cookie as native selection, replay a write, restore A, calculate money or reveal eligibility/payment identifiers.
 */
export async function getCurrentStoreReadbackResponse(request: Request, context: Context): Promise<Response> {
    const headers = new Headers({
        'Cache-Control': 'private, no-store',
        Vary: 'Accept',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
    });
    if (request.method !== 'GET') {
        headers.set('Allow', 'GET');
        return Response.json({ code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers });
    }
    const choiceUrl = withStoreChangeQuery(
        buildResourceUrlFromContext(resourceRoutes.storeChangeStatus, context),
        'format',
        'document'
    );
    const url = withStoreChangeQuery(choiceUrl, 'view', 'current');
    if (!hasCurrentShopperSession(context))
        return Response.json(
            {
                status: 'unauthenticated',
                code: 'STORE_CONTEXT_AUTH_REQUIRED',
                calculation: 'unverified',
                checkoutReady: false,
                canMutate: false,
            } satisfies StoreChangeInspection,
            { status: 401, headers }
        );
    let status = 200;
    let result: StoreChangeInspection;
    try {
        const clients = createApiClients(context, { readCache: 'bypass' });
        const resource = await getBasket(context, { ensureBasket: false });
        const basketId =
            resource.current?.basketId ??
            resource.snapshot?.basketId ??
            context.get(basketMetadataContext)?.lookupBasketId;
        const snapshot = await readNativeStoreCartState({
            basketId,
            clients,
            logger: getLogger(context),
            signal: request.signal,
            readIdentity: () => {
                const current = getAuth(context);
                return {
                    siteId: context.get(siteContext)?.site.id ?? '',
                    customerId: getSessionCustomerId(context, clients) ?? '',
                    usid: current.usid ?? '',
                    userType: current.userType ?? '',
                    authMode: current.authMode,
                };
            },
        });
        const config = getConfig(context).features.shopperContext.storeSelection;
        const siteId = context.get(siteContext)?.site.id;
        const mappings = siteId && config?.storesBySite?.[siteId];
        const keys = config?.qualifierKeys ?? [];
        const native = snapshot.nativeContext;
        const matches =
            mappings && keys.length
                ? Object.entries(mappings).filter(([, mapping]) =>
                      keys.every(
                          (key) =>
                              !!mapping.assignmentQualifiers[key] &&
                              native?.assignmentQualifiers?.[key] === mapping.assignmentQualifiers[key]
                      )
                  )
                : [];
        let store: { id: string; name: string; inventoryId: string } | null = null;
        if (matches.length > 1) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
        if (matches.length === 1) {
            const [id, mapping] = matches[0];
            const { data } = await clients.shopperStores.getStores({
                params: { query: { ids: id } },
                signal: request.signal,
            });
            const found = data.data?.find(
                (candidate) => candidate.id === id && candidate.inventoryId === mapping.inventoryId
            );
            if (!found) throw new StoreCartError('STORE_CART_UNVERIFIED', 503);
            store = { id, inventoryId: mapping.inventoryId, name: found.name || id };
        }
        result = {
            status: 'observed',
            observationId: snapshot.version,
            nativeStore: store,
            nativeStoreState: store ? 'mapped' : native === null ? 'missing' : 'unmapped',
            lineCount: snapshot.basket?.productItems?.length ?? 0,
            assignmentsMatch: store && snapshot.basket ? isBasketAssignedToStore(snapshot.basket, store) : null,
            calculation: 'unverified',
            checkoutReady: false,
            canMutate: false,
        };
        if (new URL(request.url).searchParams.get('choices') === '1') {
            let mode: StoreChangeInspection['fulfillmentMode'];
            try {
                const metadata = JSON.parse(native?.customQualifiers?.sfnextStoreSelection ?? 'null') as {
                    storeId?: string;
                    fulfillmentMode?: unknown;
                } | null;
                if (store && metadata?.storeId === store.id && isStoreCartFulfillmentMode(metadata.fulfillmentMode))
                    mode = metadata.fulfillmentMode;
            } catch {
                /* Invalid metadata requires an explicit mode choice. */
            }
            const lines = snapshot.basket?.productItems ?? [];
            result.fulfillmentMode = mode;
            result.shipmentAssignmentsMatch =
                store && mode && snapshot.basket
                    ? lines.every((line) => {
                          const shipment = snapshot.basket?.shipments?.find(
                              (group) => group.shipmentId === line.shipmentId
                          );
                          return (
                              !!shipment &&
                              (mode === 'pickup' ? shipment.c_fromStoreId === store.id : !shipment.c_fromStoreId)
                          );
                      })
                    : null;
            // Different inventory can be a deliberately retained unavailable family. Do not call it a failed move.
            result.retainedLineCount = store
                ? lines.filter((line) => !isBasketAssignedToStore({ productItems: [line] }, store)).length
                : undefined;
            result.paymentSelection = snapshot.basket?.paymentInstruments?.length ? 'present' : 'none';
            result.choices = await readInitialStoreChangeConsent(request, context, snapshot);
        }
    } catch (error) {
        if (request.signal.aborted) throw error;
        status = error instanceof StoreCartError ? error.status : 503;
        result = {
            status: 'unverified',
            code: error instanceof StoreCartError ? error.code : 'STORE_CART_UNVERIFIED',
            calculation: 'unverified',
            checkoutReady: false,
            canMutate: false,
        };
    }
    if (!requestsStoreChangeDocument(request)) return Response.json(result, { status, headers });
    const { t, i18next } = getTranslation(context);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    const title = t('extStoreLocator:storeLocator.recovery.readbackTitle');
    const canChooseStore =
        resolveConfirmedStoreChangePolicy(getConfig(context), context.get(siteContext)?.currency) !== null;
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
                        <p role="status">{t('extStoreLocator:storeLocator.recovery.readbackPending')}</p>
                        {result.status === 'observed' ? (
                            <dl>
                                <dt>{t('extStoreLocator:storeLocator.recovery.readbackStore')}</dt>
                                <dd>
                                    {result.nativeStore?.name ??
                                        t('extStoreLocator:storeLocator.recovery.readbackUnknown')}
                                </dd>
                                <dt>{t('extStoreLocator:storeLocator.recovery.readbackItems')}</dt>
                                <dd>{new Intl.NumberFormat(i18next.language).format(result.lineCount ?? 0)}</dd>
                                <dt>{t('extStoreLocator:storeLocator.recovery.readbackAssignments')}</dt>
                                <dd>
                                    {t(
                                        result.assignmentsMatch === true
                                            ? 'extStoreLocator:storeLocator.recovery.readbackMatch'
                                            : 'extStoreLocator:storeLocator.recovery.readbackNeedsUpdate'
                                    )}
                                </dd>
                            </dl>
                        ) : (
                            <p role="alert">{t('extStoreLocator:storeLocator.recovery.unavailable')}</p>
                        )}
                        <a href={url}>{t('extStoreLocator:storeLocator.recovery.checkAgain')}</a>
                        {canChooseStore && (
                            <p>
                                <a href={choiceUrl}>{t('extStoreLocator:storeLocator.entry.chooseStore')}</a>
                            </p>
                        )}
                    </main>
                </body>
            </html>
        )}`,
        { status, headers }
    );
}
