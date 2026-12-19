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
import { data, redirect } from 'react-router';
import { requestsStoreChangeDocument } from '@/extensions/store-locator/lib/store-change-recovery-path';
import { getStoreChangeFailureDocument } from '@/extensions/store-locator/lib/confirmed-store-change-status.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { ApiError } from '@/scapi';
import { StoreChangePaymentResetRequired, StoreChangePaymentBlocked } from '@/lib/cart/store-change-payment.server';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { isFulfillmentMode } from '@/extensions/store-locator/lib/store-entry';
import { containMutationTransport } from '@/lib/mutation-transport';
import { getLogger } from '@/lib/logger.server';
import type { Route } from './+types/action.set-selected-store';
import {
    getStoreSelectionEffects,
    shoppingContext,
    getReconciledStoreSelectionEffects,
    parseSelectedStore,
    getStoreSelectionFailure,
    selectStore,
    validateSelectedStore,
    StoreSelectionError,
} from '@/extensions/store-locator/lib/store-selection.server';
import {
    invalidateSelectedStoreResolution,
    resolveSelectedStore,
} from '@/extensions/store-locator/lib/resolve-selected-store.server';
import { toPublicShoppingContext, toPublicStoreChangeResult } from '@/extensions/store-locator/lib/public-selection';
import { isTrustedSameOrigin, isValidStoreId } from '@/extensions/store-locator/lib/trusted-same-origin.server';
import {
    applyConfirmedStoreChange,
    getConfirmedStoreChangeConfig,
    isStoreChangeOperationId,
} from '@/extensions/store-locator/lib/confirmed-store-change.server';
import { buildUrlFromContext } from '@/lib/url.server';
import { routes } from '@/route-paths';
import type { SelectedStoreInfo } from '@/extensions/store-locator/stores/store-locator-store';

// oxlint-disable-next-line no-restricted-exports -- AGENTS.md permits this single-call transport-only boundary.
export const clientAction = ({ serverAction }: Route.ClientActionArgs) => containMutationTransport(serverAction);

/**
 * POST an explicit `intent`: `set` (one opaque `storeId`), `clear`, or read-only `reconcile`.
 * Display/inventory metadata always come from the server. Set and clear go through the shared
 * `selectStore` service, so a change that needs shopper confirmation (basket has items) is
 * handed to the configured confirmed writer or answered with 409 when it is disabled. The legacy `storeInfo` JSON field is
 * still accepted and routed through the same service. Selection lives only in the selected-store
 * cookie (and native Shopper Context when enabled); it never writes the customer profile.
 */
export const action = async ({ request, context }: Route.ActionArgs) => {
    const documentFailure = (code: string, status: number, headers?: HeadersInit) => {
        const document = getStoreChangeFailureDocument(request, context, code, status, headers);
        if (document) throw document;
        return undefined;
    };
    const failure = (code: string, status: number, headers?: HeadersInit) => {
        documentFailure(code, status, headers);
        const effects = getStoreSelectionEffects(context);
        return data(
            {
                success: false as const,
                code,
                error: code,
                effects,
                ...(effects.storeSelection === 'unknown' || effects.nativeContext === 'unknown'
                    ? { outcome: 'unknown' as const }
                    : {}),
            },
            { status, headers }
        );
    };
    if (request.method !== 'POST') {
        return failure('METHOD_NOT_ALLOWED', 405, { Allow: 'POST' });
    }
    if (!isTrustedSameOrigin(request)) return failure('FORBIDDEN_ORIGIN', 403);
    let formData: FormData;
    try {
        formData = await request.formData();
    } catch {
        return failure('INVALID_FORM', 400);
    }
    const confirmed = async (candidate?: SelectedStoreInfo) => {
        const ids = formData.getAll('operationId');
        const revisions = formData.getAll('expectedRevision');
        const paymentConfirmation = formData.getAll('paymentResetConfirmed');
        const paymentVersions = formData.getAll('paymentResetVersion');
        if (
            paymentConfirmation.length > 1 ||
            paymentVersions.length > 1 ||
            paymentConfirmation.length !== paymentVersions.length ||
            (paymentConfirmation.length === 1 && paymentConfirmation[0] !== 'true') ||
            (paymentVersions.length === 1 &&
                (typeof paymentVersions[0] !== 'string' || !paymentVersions[0] || paymentVersions[0].length > 256))
        )
            return failure('INVALID_PAYMENT_CONFIRMATION', 400);
        if (
            ids.length !== 1 ||
            !isStoreChangeOperationId(ids[0]) ||
            revisions.length > 1 ||
            (revisions.length === 1 && (typeof revisions[0] !== 'string' || revisions[0].length > 256))
        )
            return failure('INVALID_OPERATION_ID', 400);
        const operationId = ids[0];
        let writeAttempted = false;
        try {
            const { cookie, ...result } = await applyConfirmedStoreChange(request, context, {
                operationId,
                onWriteAttempt: () => {
                    writeAttempted = true;
                },
                paymentResetConfirmed: paymentConfirmation[0] === 'true',
                paymentResetVersion: typeof paymentVersions[0] === 'string' ? paymentVersions[0] : undefined,
                candidate,
                expectedRevision: typeof revisions[0] === 'string' ? revisions[0] : undefined,
            });
            invalidateSelectedStoreResolution(context);
            const headers = cookie ? { 'Set-Cookie': cookie } : undefined;
            if (requestsStoreChangeDocument(request))
                throw redirect(buildUrlFromContext(routes.cart, context), { status: 303, headers });
            return data(result, { headers });
        } catch (error) {
            if (error instanceof StoreChangePaymentBlocked) return failure('STORE_CHANGE_PAYMENT_BLOCKED', 409);
            if (error instanceof StoreChangePaymentResetRequired)
                return (
                    documentFailure('STORE_CHANGE_PAYMENT_RESET_REQUIRED', 409) ??
                    data(
                        {
                            success: false as const,
                            code: 'STORE_CHANGE_PAYMENT_RESET_REQUIRED',
                            paymentReset: { version: error.version, storeName: error.storeName },
                        },
                        { status: 409, headers: { 'Cache-Control': 'private, no-store' } }
                    )
                );
            if (error instanceof Response) throw error;
            if (error instanceof Error && error.name === 'AuthTokenInvalidError') throw error;
            const classified =
                error instanceof StoreCartError
                    ? { code: error.code, status: error.status, headers: {} }
                    : getStoreSelectionFailure(error);
            getLogger(context).error('Store change failed', {
                code: classified.code,
                status: classified.status,
                errorType: error instanceof Error ? error.name : typeof error,
                ...(error instanceof ApiError
                    ? {
                          upstreamStatus: error.status,
                          upstreamMethod: error.method,
                      }
                    : {}),
            });
            // A failed preflight has no uncertain writes to recover. Preserve any middleware effects.
            if (!writeAttempted) return failure(classified.code, classified.status, classified.headers);
            // Never infer historical completion from GET or replay a missing response.
            return (
                documentFailure(classified.code, classified.status) ??
                data(
                    {
                        success: false as const,
                        code: classified.code,
                        outcome: 'unknown' as const,
                        storeChange: { status: 'recovering' as const, operationId },
                        effects: { storeSelection: 'unknown' as const, nativeContext: 'unknown' as const },
                    },
                    { status: classified.status }
                )
            );
        }
    };
    const intents = formData.getAll('intent');
    const ids = formData.getAll('storeId');
    const legacy = formData.get('storeInfo');
    try {
        if (intents.length === 1 && intents[0] === 'choose-pickup') {
            if (getConfirmedStoreChangeConfig(context)) return failure('STORE_CHANGE_CONFIRMATION_REQUIRED', 409);
            if (ids.length !== 1 || !isValidStoreId(ids[0]) || formData.has('fulfillmentMode') || legacy !== null)
                return failure('INVALID_STORE_ID', 400);
            const pickupChoice = await validateSelectedStore(
                context,
                { id: ids[0] as string },
                { readCache: 'bypass' }
            );
            if (!pickupChoice.inventoryId) return failure('STORE_NOT_ELIGIBLE', 422);
            return data(
                { success: true as const, pickupChoice },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
        }
        let candidate: SelectedStoreInfo | null;
        if (intents.length === 0 && typeof legacy === 'string') {
            candidate = null;
            if (legacy) {
                const parsed: unknown = JSON.parse(legacy);
                candidate = parseSelectedStore(parsed);
                if (!candidate) throw new StoreSelectionError('INVALID_STORE');
                // Reject a submitted mismatched inventory instead of silently trusting it.
                if (parsed && typeof parsed === 'object' && 'inventoryId' in parsed) {
                    if (typeof parsed.inventoryId !== 'string') {
                        throw new StoreSelectionError('INVALID_STORE_INVENTORY');
                    }
                    candidate.inventoryId = parsed.inventoryId;
                }
            }
        } else {
            const intent = intents[0];
            if (intents.length !== 1 || (intent !== 'set' && intent !== 'clear' && intent !== 'reconcile')) {
                return failure('INVALID_INTENT', 400);
            }
            if (intent !== 'set' && ids.length !== 0) return failure('INVALID_STORE_ID', 400);
            if (intent === 'reconcile') {
                invalidateSelectedStoreResolution(context);
                const result = await resolveSelectedStore(context);
                if (result.error || result.authError) return failure('RESOLUTION_FAILED', 503);
                return data({
                    success: true as const,
                    selectedStoreInfo: result.selectedStoreInfo,
                    shoppingContext: toPublicShoppingContext(context.get(shoppingContext)),
                    effects: getReconciledStoreSelectionEffects(context, result.selectedStoreInfo),
                });
            }
            if (intent === 'set' && (ids.length !== 1 || !isValidStoreId(ids[0]))) {
                return failure('INVALID_STORE_ID', 400);
            }
            candidate = intent === 'set' ? { id: ids[0] as string } : null;
            const modes = formData.getAll('fulfillmentMode');
            if (modes.length > 1 || (modes.length === 1 && !isFulfillmentMode(modes[0])))
                return failure('INVALID_FULFILLMENT_MODE', 400);
            if (candidate && isFulfillmentMode(modes[0])) candidate.fulfillmentMode = modes[0];
        }
        if (getConfig(context).features.storeEntry?.enabled && candidate && !candidate.fulfillmentMode) {
            return failure('FULFILLMENT_MODE_REQUIRED', 400);
        }
        const selected = await selectStore(context, candidate);
        if (
            !selected.success &&
            selected.code === 'STORE_CHANGE_CONFIRMATION_REQUIRED' &&
            candidate &&
            getConfirmedStoreChangeConfig(context)
        )
            return confirmed(candidate);
        const result = toPublicStoreChangeResult(selected);
        invalidateSelectedStoreResolution(context);
        if (!result.success) {
            const document = getStoreChangeFailureDocument(request, context, result.code, 409);
            if (document) throw document;
        } else if (requestsStoreChangeDocument(request)) {
            throw redirect(buildUrlFromContext(routes.cart, context), { status: 303 });
        }
        return data({ ...result, effects: getStoreSelectionEffects(context) }, { status: result.success ? 200 : 409 });
    } catch (error) {
        if (error instanceof Response) throw error;
        // The SDK also records a request-local auth error. Keep both recovery signals intact.
        if (error instanceof Error && error.name === 'AuthTokenInvalidError') throw error;
        const code = getStoreSelectionFailure(error);
        getLogger(context).error('Store selection failed', { error, code: code.code });
        return failure(code.code, code.status, code.headers);
    }
};
