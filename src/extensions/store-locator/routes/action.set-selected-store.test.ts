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
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { mockConfig } from '@/test-utils/config';
import { RouterContextProvider } from 'react-router';
import { ApiError, AuthTokenInvalidError } from '@/scapi';
import { action } from './action.set-selected-store';
import { applyConfirmedStoreChange } from '@/extensions/store-locator/lib/confirmed-store-change.server';
import { StoreCartError } from '@/lib/cart/store-cart/assessment';
import { StoreChangePaymentResetRequired } from '@/lib/cart/store-change-payment.server';
import type { Route } from './+types/action.set-selected-store';
import { createActionArgs } from '@/lib/test-utils';
import {
    selectStore,
    validateSelectedStore,
    StoreSelectionError,
} from '@/extensions/store-locator/lib/store-selection.server';
import { updatePreferredStoreId } from '@/extensions/store-locator/lib/api/preferred-store.server';
import { getAuth } from '@/middlewares/auth.server';
import {
    invalidateSelectedStoreResolution,
    resolveSelectedStore,
} from '@/extensions/store-locator/lib/resolve-selected-store.server';

vi.mock('@/extensions/store-locator/lib/store-selection.server', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/extensions/store-locator/lib/store-selection.server')>()),
    selectStore: vi.fn(),
    validateSelectedStore: vi.fn(),
    getReconciledStoreSelectionEffects: () => ({ storeSelection: 'reconciled', nativeContext: 'reconciled' }),
}));
vi.mock('@/extensions/store-locator/lib/resolve-selected-store.server', () => ({
    resolveSelectedStore: vi.fn(),
    invalidateSelectedStoreResolution: vi.fn(),
}));
vi.mock('@/extensions/store-locator/lib/api/preferred-store.server', () => ({ updatePreferredStoreId: vi.fn() }));
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/lib/logger.server', () => ({
    getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

vi.mock('@/extensions/store-locator/lib/confirmed-store-change.server', async (original) => ({
    ...(await original<typeof import('@/extensions/store-locator/lib/confirmed-store-change.server')>()),
    applyConfirmedStoreChange: vi.fn(),
}));
/** Route-level contract. Selection, reconciliation and persistence semantics live in `store-selection.server.test.ts`. */
describe('set-selected-store action', () => {
    let context: RouterContextProvider;
    const form = (fields: Record<string, string> = {}) => {
        const body = new FormData();
        for (const [key, value] of Object.entries(fields)) body.set(key, value);
        return body;
    };
    const args = (body: FormData, headers: HeadersInit = { Origin: 'https://example.com' }, method = 'POST') =>
        createActionArgs<Route.ActionArgs>(
            new Request('https://example.com/action/set-selected-store', {
                method,
                headers,
                ...(method === 'GET' ? {} : { body }),
            }),
            context,
            { pattern: '' }
        );

    beforeEach(() => {
        vi.resetAllMocks();
        context = new RouterContextProvider();
        context.set(appConfigContext, mockConfig);
        vi.mocked(selectStore).mockResolvedValue({ success: true, selectedStoreInfo: { id: 'Store-1' } } as never);
        vi.mocked(resolveSelectedStore).mockResolvedValue({ selectedStoreInfo: { id: 'Store-1' } } as never);
        vi.mocked(getAuth).mockReturnValue({ userType: 'guest' } as never);
    });

    const enablePaymentConfirmation = () => {
        context.set(appConfigContext, {
            ...mockConfig,
            pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
            features: {
                ...mockConfig.features,
                storeEntry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
                localInventory: { ...mockConfig.features.localInventory, enabled: true },
                shopperContext: {
                    ...mockConfig.features.shopperContext,
                    enabled: true,
                    storeSelectionEnabled: true,
                    storeSelection: {
                        qualifierKeys: ['store'],
                        storesBySite: {},
                        cleanup: false,
                        confirmedChanges: { strategy: 'sequential', shippingMethodsByCurrency: {} },
                    },
                },
            },
        });
        vi.mocked(selectStore).mockResolvedValue({
            success: false,
            code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
            current: null,
            candidate: null,
        });
    };
    const confirmationForm = () =>
        form({
            intent: 'set',
            storeId: 'Store-2',
            fulfillmentMode: 'pickup',
            operationId: 'f927d701-46ca-4dde-a980-a86d275ed641',
            expectedRevision: 'old',
            paymentResetConfirmed: 'true',
            paymentResetVersion: 'reviewed-native-version',
        });
    test.each([
        'duplicate-ack',
        'duplicate-version',
        'false',
        'missing-ack',
        'missing-version',
        'empty-version',
        'file',
        'long-version',
    ])('rejects malformed payment acknowledgement before the writer (%s)', async (kind) => {
        enablePaymentConfirmation();
        const body = confirmationForm();
        if (kind === 'duplicate-ack') body.append('paymentResetConfirmed', 'true');
        if (kind === 'duplicate-version') body.append('paymentResetVersion', 'another');
        if (kind === 'false') body.set('paymentResetConfirmed', 'false');
        if (kind === 'missing-ack') body.delete('paymentResetConfirmed');
        if (kind === 'missing-version') body.delete('paymentResetVersion');
        if (kind === 'empty-version') body.set('paymentResetVersion', '');
        if (kind === 'long-version') body.set('paymentResetVersion', 'x'.repeat(257));
        if (kind === 'file') body.set('paymentResetVersion', new File(['x'], 'version'));
        const actionArgs = args(body);
        if (kind === 'file') vi.spyOn(actionArgs.request, 'formData').mockResolvedValueOnce(body);
        const result = await action(actionArgs);
        expect(result.init?.status).toBe(400);
        expect(result.data).toMatchObject({ code: 'INVALID_PAYMENT_CONFIRMATION' });
        expect(applyConfirmedStoreChange).not.toHaveBeenCalled();
    });
    test('honors explicit document responses without forwarded browser negotiation headers', async () => {
        const request = new Request('https://example.com/action/set-selected-store?format=document', {
            method: 'POST',
            headers: { Origin: 'https://example.com' },
            body: form({ intent: 'set', storeId: 'B' }),
        });
        const response = await action(createActionArgs<Route.ActionArgs>(request, context, { pattern: '' })).catch(
            (error: unknown) => error
        );
        expect(response).toBeInstanceOf(Response);
        expect((response as Response).status).toBe(303);
        expect((response as Response).headers.get('Location')).toContain('/cart');
    });
    test('renders a document error without admitting a null-origin form post', async () => {
        const result = await action(
            args(form({ intent: 'set', storeId: 'B' }), {
                Origin: 'null',
                Accept: 'text/html',
                'Sec-Fetch-Dest': 'document',
            })
        ).catch((error: unknown) => error);
        expect(result).toBeInstanceOf(Response);
        const response = result as Response;
        expect(response.status).toBe(403);
        expect(response.headers.get('Content-Type')).toContain('text/html');
        expect(await response.text()).toContain('<a ');
        expect(selectStore).not.toHaveBeenCalled();
    });
    test('forwards acknowledgement and reviewed version but never browser payment IDs or totals', async () => {
        enablePaymentConfirmation();
        vi.mocked(applyConfirmedStoreChange).mockRejectedValue(
            new StoreChangePaymentResetRequired('fresh-version', 'Store 2')
        );
        const body = confirmationForm();
        body.set('paymentInstrumentId', 'foreign-card');
        body.set('amount', '0');
        const result = await action(args(body));
        expect(applyConfirmedStoreChange).toHaveBeenCalledWith(
            expect.any(Request),
            context,
            expect.objectContaining({
                paymentResetConfirmed: true,
                paymentResetVersion: 'reviewed-native-version',
                candidate: { id: 'Store-2', fulfillmentMode: 'pickup' },
            })
        );
        const writtenInput = vi.mocked(applyConfirmedStoreChange).mock.calls[0][2];
        expect(writtenInput).not.toHaveProperty('paymentInstrumentId');
        expect(writtenInput).not.toHaveProperty('amount');
        expect(result.data).toMatchObject({ paymentReset: { version: 'fresh-version', storeName: 'Store 2' } });
        expect(result.data).not.toHaveProperty('paymentReset.token');
    });
    test('rejects a cross-origin payment acknowledgement before selection or any writer', async () => {
        enablePaymentConfirmation();
        const result = await action(args(confirmationForm(), { Origin: 'https://other.example' }));
        expect(result.init?.status).toBe(403);
        expect(selectStore).not.toHaveBeenCalled();
        expect(applyConfirmedStoreChange).not.toHaveBeenCalled();
    });
    test.each([
        false,
        true,
    ])('distinguishes stale preflight from a failure after dispatch (write attempted: %s)', async (attempted) => {
        context.set(appConfigContext, {
            ...mockConfig,
            pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
            features: {
                ...mockConfig.features,
                storeEntry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
                localInventory: { ...mockConfig.features.localInventory, enabled: true },
                shopperContext: {
                    ...mockConfig.features.shopperContext,
                    enabled: true,
                    storeSelectionEnabled: true,
                    storeSelection: {
                        qualifierKeys: ['store'],
                        storesBySite: {},
                        cleanup: false,
                        confirmedChanges: { strategy: 'sequential', shippingMethodsByCurrency: {} },
                    },
                },
            },
        });
        vi.mocked(selectStore).mockResolvedValue({
            success: false,
            code: 'STORE_CHANGE_CONFIRMATION_REQUIRED',
            current: null,
            candidate: null,
        });
        vi.mocked(applyConfirmedStoreChange).mockImplementation(async (_request, _context, input) => {
            await Promise.resolve();
            if (attempted) input.onWriteAttempt?.();
            throw new StoreCartError('STORE_CART_STALE', 409);
        });
        const result = await action(
            args(
                form({
                    intent: 'set',
                    storeId: 'Store-2',
                    fulfillmentMode: 'pickup',
                    operationId: 'f927d701-46ca-4dde-a980-a86d275ed641',
                    expectedRevision: 'old',
                })
            )
        );
        expect(result.init?.status).toBe(409);
        expect(result.data).toMatchObject({ success: false, code: 'STORE_CART_STALE' });
        if (attempted) expect(result.data).toMatchObject({ outcome: 'unknown', storeChange: { status: 'recovering' } });
        else {
            expect(result.data).not.toHaveProperty('outcome');
            expect(result.data).not.toHaveProperty('storeChange');
            expect(result.data).toHaveProperty('effects', { storeSelection: 'unchanged', nativeContext: 'unchanged' });
        }
    });
    it('validates a pickup target without changing native context or preferred store', async () => {
        vi.mocked(validateSelectedStore).mockResolvedValue({
            id: 'Store-2',
            inventoryId: 'inventory-2',
            name: 'Store 2',
        });
        const result = await action(args(form({ intent: 'choose-pickup', storeId: 'Store-2' })));
        expect(result.data).toMatchObject({
            success: true,
            pickupChoice: { id: 'Store-2', inventoryId: 'inventory-2' },
        });
        expect(validateSelectedStore).toHaveBeenCalledWith(context, { id: 'Store-2' }, { readCache: 'bypass' });
        expect(selectStore).not.toHaveBeenCalled();
        expect(updatePreferredStoreId).not.toHaveBeenCalled();
        expect(invalidateSelectedStoreResolution).not.toHaveBeenCalled();
    });
    it('rejects mode injection on a read-only pickup target', async () => {
        const result = await action(
            args(form({ intent: 'choose-pickup', storeId: 'Store-2', fulfillmentMode: 'delivery' }))
        );
        expect(result.init?.status).toBe(400);
        expect(validateSelectedStore).not.toHaveBeenCalled();
        expect(selectStore).not.toHaveBeenCalled();
    });

    test('rejects unsupported intents before any selection read or write', async () => {
        context.set(appConfigContext, {
            ...mockConfig,
            pages: { ...mockConfig.pages, cart: { ...mockConfig.pages.cart, allowMixedFulfillment: false } },
            features: {
                ...mockConfig.features,
                storeEntry: {
                    ...mockConfig.features.storeEntry,
                    enabled: true,
                    fulfillmentModes: ['pickup', 'delivery'],
                },
                localInventory: { ...mockConfig.features.localInventory, enabled: true },
                shopperContext: {
                    ...mockConfig.features.shopperContext,
                    enabled: true,
                    storeSelectionEnabled: true,
                    storeSelection: {
                        qualifierKeys: ['store'],
                        storesBySite: {},
                        cleanup: false,
                        confirmedChanges: { strategy: 'sequential', shippingMethodsByCurrency: {} },
                    },
                },
            },
        });
        const result = await action(args(form({ intent: 'resume' })));
        expect(result.init?.status).toBe(400);
        expect(result.data).toMatchObject({ success: false, code: 'INVALID_INTENT' });
        expect(selectStore).not.toHaveBeenCalled();
        expect(validateSelectedStore).not.toHaveBeenCalled();
        expect(resolveSelectedStore).not.toHaveBeenCalled();
        expect(updatePreferredStoreId).not.toHaveBeenCalled();
    });

    describe('account default', () => {
        beforeEach(() => {
            vi.mocked(getAuth).mockReturnValue({ userType: 'registered' } as never);
        });

        test.each([
            ['set', { intent: 'set', storeId: 'Store-1' }],
            ['clear', { intent: 'clear' }],
        ])('registered %s never writes the account default', async (_name, fields) => {
            const result = await action(args(form(fields)));
            expect(updatePreferredStoreId).not.toHaveBeenCalled();
            expect(result.init?.status).toBe(200);
        });
    });

    test.each([
        {},
        { Origin: 'null' },
        { Origin: 'malformed' },
        { Origin: 'https://foreign.example' },
        { Origin: 'https://sibling.example.com' },
        { Referer: 'malformed' },
        { Origin: 'https://foreign.example', 'x-forwarded-host': 'foreign.example' },
    ])('rejects direct POST headers %j before any read or write', async (headers) => {
        for (const fields of [
            { intent: 'set', storeId: 'Store-1' },
            { intent: 'clear' },
            { intent: 'reconcile' },
        ] as Record<string, string>[]) {
            const result = await action(args(form(fields), headers as HeadersInit));
            expect(result.init?.status).toBe(403);
            expect(result.data).toMatchObject({ success: false, code: 'FORBIDDEN_ORIGIN' });
        }
        expect(selectStore).not.toHaveBeenCalled();
        expect(resolveSelectedStore).not.toHaveBeenCalled();
    });

    test('passes fulfillment with the opaque ID and requires it only when entry is enabled', async () => {
        context.set(appConfigContext, {
            ...mockConfig,
            features: {
                ...mockConfig.features,
                storeEntry: { enabled: true, fulfillmentModes: ['pickup', 'delivery'] },
            },
        });
        const missing = await action(args(form({ intent: 'set', storeId: 'Store-1' })));
        expect(missing.data).toMatchObject({ success: false, code: 'FULFILLMENT_MODE_REQUIRED' });
        expect(selectStore).not.toHaveBeenCalled();
        await action(args(form({ intent: 'set', storeId: 'Store-1', fulfillmentMode: 'delivery' })));
        expect(selectStore).toHaveBeenCalledWith(context, { id: 'Store-1', fulfillmentMode: 'delivery' });
        const invalid = await action(args(form({ intent: 'set', storeId: 'Store-1', fulfillmentMode: 'invalid' })));
        expect(invalid.data).toMatchObject({ success: false, code: 'INVALID_FULFILLMENT_MODE' });
    });

    test('accepts a same-origin Referer fallback', async () => {
        const result = await action(
            args(form({ intent: 'set', storeId: 'Store-1' }), { Referer: 'https://example.com/account' })
        );
        expect(result.data.success).toBe(true);
    });

    test.each(['GET', 'PUT', 'PATCH', 'DELETE'])('rejects %s with Allow POST', async (method) => {
        const result = await action(args(form(), undefined, method));
        expect(result.init?.status).toBe(405);
        expect(new Headers(result.init?.headers).get('Allow')).toBe('POST');
        expect(selectStore).not.toHaveBeenCalled();
    });

    test('set passes an opaque store ID to the shared service and invalidates the resolution', async () => {
        const result = await action(args(form({ intent: 'set', storeId: 'Store-1' })));
        expect(selectStore).toHaveBeenCalledWith(context, { id: 'Store-1' });
        expect(invalidateSelectedStoreResolution).toHaveBeenCalledWith(context);
        expect(result.init?.status).toBe(200);
        expect(result.data).toEqual({
            success: true,
            selectedStoreInfo: { id: 'Store-1' },
            shoppingContext: null,
            effects: { storeSelection: 'unchanged', nativeContext: 'unchanged' },
        });
    });

    test('clear passes null to the shared service', async () => {
        await action(args(form({ intent: 'clear' })));
        expect(selectStore).toHaveBeenCalledWith(context, null);
    });

    test('reconcile re-resolves without writing', async () => {
        const result = await action(args(form({ intent: 'reconcile' })));
        expect(selectStore).not.toHaveBeenCalled();
        expect(invalidateSelectedStoreResolution).toHaveBeenCalledWith(context);
        expect(result.data).toEqual({
            success: true,
            selectedStoreInfo: { id: 'Store-1' },
            effects: { storeSelection: 'reconciled', nativeContext: 'reconciled' },
            shoppingContext: null,
        });
    });

    test.each([{ error: 'x' }, { authError: true }])('reconcile maps a failed resolution %j to 503', async (failed) => {
        vi.mocked(resolveSelectedStore).mockResolvedValue(failed as never);
        const result = await action(args(form({ intent: 'reconcile' })));
        expect(result.init?.status).toBe(503);
        expect(result.data).toMatchObject({ success: false, code: 'RESOLUTION_FAILED' });
    });

    test('answers a change needing confirmation with 409 and the service result', async () => {
        const refused = { success: false, code: 'STORE_CHANGE_CONFIRMATION_REQUIRED' };
        vi.mocked(selectStore).mockResolvedValue(refused as never);
        const result = await action(args(form({ intent: 'set', storeId: 'Store-2' })));
        expect(result.init?.status).toBe(409);
        expect(result.data).toEqual({
            ...refused,
            effects: { storeSelection: 'unchanged', nativeContext: 'unchanged' },
        });
    });

    test.each([
        ['missing', undefined],
        ['blank', '  '],
        ['list', 'a,b'],
        ['control character', 'a\nb'],
        ['too long', 'x'.repeat(257)],
    ])('rejects a %s store ID before any write', async (_name, id) => {
        const result = await action(args(form({ intent: 'set', ...(id === undefined ? {} : { storeId: id }) })));
        expect(result.init?.status).toBe(400);
        expect(result.data).toMatchObject({ success: false, code: 'INVALID_STORE_ID' });
        expect(selectStore).not.toHaveBeenCalled();
    });

    test('accepts an exact 256-character ID', async () => {
        const id = 'x'.repeat(256);
        await action(args(form({ intent: 'set', storeId: id })));
        expect(selectStore).toHaveBeenCalledWith(context, { id });
    });

    test.each([
        ['unknown intent', { intent: 'delete' }],
        ['clear with an ID', { intent: 'clear', storeId: 'Store-1' }],
        ['reconcile with an ID', { intent: 'reconcile', storeId: 'Store-1' }],
    ])('rejects %s', async (_name, fields) => {
        const result = await action(args(form(fields)));
        expect(result.init?.status).toBe(400);
        expect(selectStore).not.toHaveBeenCalled();
    });

    test('rejects duplicate intents', async () => {
        const body = form({ intent: 'set', storeId: 'Store-1' });
        body.append('intent', 'clear');
        expect((await action(args(body))).init?.status).toBe(400);
        expect(selectStore).not.toHaveBeenCalled();
    });

    test('routes the legacy storeInfo field through the same service', async () => {
        await action(args(form({ storeInfo: JSON.stringify({ id: 'Store-1', inventoryId: 'inv-1' }) })));
        expect(selectStore).toHaveBeenCalledWith(context, { id: 'Store-1', inventoryId: 'inv-1' });
        await action(args(form({ storeInfo: '' })));
        expect(selectStore).toHaveBeenLastCalledWith(context, null);
    });

    test.each([
        ['malformed JSON', '{', 'INVALID_STORE_INFO', 400],
        ['invalid store', JSON.stringify({ id: ' ' }), 'INVALID_STORE', undefined],
        [
            'non-string inventory',
            JSON.stringify({ id: 'Store-1', inventoryId: 1 }),
            'INVALID_STORE_INVENTORY',
            undefined,
        ],
    ])('rejects legacy storeInfo with %s', async (_name, storeInfo, code, status) => {
        const result = await action(args(form({ storeInfo })));
        expect(result.data).toMatchObject({ success: false, code });
        if (status) expect(result.init?.status).toBe(status);
        expect(selectStore).not.toHaveBeenCalled();
    });

    test.each([
        [new StoreSelectionError('INVALID_STORE'), 'INVALID_STORE'],
        [
            new ApiError({
                status: 503,
                statusText: 'Service Unavailable',
                headers: new Headers(),
                body: {},
                rawBody: '',
                url: 'https://example.com',
            } as never),
            'STORE_CONTEXT_UNAVAILABLE',
        ],
        [new Error('boom'), 'STORE_SELECTION_FAILED'],
    ])('maps a service failure to a classified code', async (error, code) => {
        vi.mocked(selectStore).mockRejectedValue(error);
        const result = await action(args(form({ intent: 'set', storeId: 'Store-1' })));
        expect(result.data).toMatchObject({ success: false, code, error: code });
    });

    test('rethrows token invalidation so the auth middleware can recover', async () => {
        vi.mocked(selectStore).mockRejectedValue(new AuthTokenInvalidError());
        await expect(action(args(form({ intent: 'set', storeId: 'Store-1' })))).rejects.toBeInstanceOf(
            AuthTokenInvalidError
        );
    });
});

test('does not expose private context or write the profile after registered selection', async () => {
    vi.resetAllMocks();
    const context = new RouterContextProvider();
    context.set(appConfigContext, mockConfig);
    vi.mocked(getAuth).mockReturnValue({ userType: 'registered' } as never);
    vi.mocked(selectStore).mockResolvedValue({
        success: true,
        selectedStoreInfo: { id: 'B', inventoryId: 'IB' },
        shoppingContext: {
            siteId: 'site',
            preparingStoreId: 'B',
            contextRevision: 'revision',
            selectionOrigin: 'explicit',
            committedAt: 'now',
            explicitChoiceSessionId: 'private-session',
            identityEpoch: 'private-identity',
        },
    });
    vi.mocked(updatePreferredStoreId).mockRejectedValue(new Error('Selection must not write the profile'));
    const body = new FormData();
    body.set('intent', 'set');
    body.set('storeId', 'B');
    const result = await action(
        createActionArgs<Route.ActionArgs>(
            new Request('https://example.com/action/set-selected-store', {
                method: 'POST',
                headers: { Origin: 'https://example.com' },
                body,
            }),
            context,
            { pattern: '' }
        )
    );
    expect(result.init?.status).toBe(200);
    expect(updatePreferredStoreId).not.toHaveBeenCalled();
    expect(JSON.stringify(result.data)).not.toContain('private-');
    expect(result.data).toMatchObject({
        selectedStoreInfo: { id: 'B' },
        shoppingContext: { contextRevision: 'revision' },
        effects: { storeSelection: 'unchanged', nativeContext: 'unchanged' },
    });
});
