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
import { beforeEach, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getAuth } from '@/middlewares/auth.server';
import { authGenerationContext, authMutationFailure } from '@/lib/auth/auth-generation.server';
import { readInitialStoreChangeConsent } from '@/extensions/store-locator/lib/confirmed-store-change.server';
import {
    getConfirmedStoreChangeStatusResponse,
    getStoreChangeFailureDocument,
} from './confirmed-store-change-status.server';
vi.mock('@/middlewares/auth.server', () => ({ getAuth: vi.fn() }));
vi.mock('@/extensions/store-locator/lib/confirmed-store-change.server', () => ({
    readInitialStoreChangeConsent: vi.fn().mockResolvedValue(null),
    isStoreChangeOperationId: (value: unknown) => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value),
}));
vi.mock('@/lib/url.server', () => ({
    buildUrlFromContext: (path: string) => `${path}?siteId=GroceryNext&localeId=fr-FR`,
    buildResourceUrlFromContext: (path: string) => `${path}?siteId=GroceryNext&localeId=fr-FR`,
}));
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: () => ({ i18next: { language: 'fr-FR' }, t: (key: string) => key.split('.').at(-1) ?? key }),
}));
const operationId = 'f927d701-46ca-4dde-a980-a86d275ed641';
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuth).mockReturnValue({
        accessToken: 'token',
        accessTokenExpiry: Date.now() + 60000,
        customerId: 'customer',
        usid: 'session',
        userType: 'registered',
    } as ReturnType<typeof getAuth>);
    vi.mocked(readInitialStoreChangeConsent).mockResolvedValue(null);
});
it('renders fresh consent with the current auth boundary without resuming an uncertain request', async () => {
    vi.mocked(readInitialStoreChangeConsent).mockResolvedValue({
        expectedRevision: 'fresh-observation',
        stores: [{ id: 'B', name: 'Store B' }],
        modes: ['delivery'],
    });
    const ctx = new RouterContextProvider();
    ctx.set(authGenerationContext, {
        initialized: true,
        startedAt: Date.now(),
        required: true,
        invalid: false,
        reset: false,
        hadFence: true,
        maximum: 1,
        current: { id: 'current-auth-version', sequence: 1, mode: 'shopper' },
        known: [],
    });
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request('https://shop.example/resource/store-change-status?view=current', {
            headers: { Accept: 'text/html' },
        }),
        ctx
    );
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    const form = html.querySelector('form');
    if (!form) throw new Error('Expected recovery form');
    const action = new URL(form.getAttribute('action') ?? '', 'https://shop.example');
    expect(action.searchParams.get('siteId')).toBe('GroceryNext');
    expect(action.searchParams.get('localeId')).toBe('fr-FR');
    expect(action.searchParams.get('__authContext')).toBe('current-auth-version');
    expect(authMutationFailure(new Request(action, { method: 'POST' }), ctx)).toBeUndefined();
    expect(html.querySelector('input[name="operationId"]')?.getAttribute('value')).not.toBe(operationId);
    expect(html.querySelector('input[name="intent"]')?.getAttribute('value')).toBe('set');
    expect(html.querySelector('input[name="expectedRevision"]')?.getAttribute('value')).toBe('fresh-observation');
    expect(html.querySelector('html')?.lang).toBe('fr-FR');
    expect(html.querySelector('main h1')).not.toBeNull();
    expect(form.querySelector('button[type="submit"]')).not.toBeNull();
});
it('does not reveal native failures or issue mutation/recalculation on status reads', async () => {
    vi.mocked(readInitialStoreChangeConsent).mockRejectedValueOnce(new Error('private-journal-and-eligibility'));
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request('https://shop.example/resource/store-change-status', { headers: { Accept: 'text/html' } }),
        new RouterContextProvider()
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('private-journal');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
});
it('rejects missing sessions, malformed IDs and mutation methods before native status access', async () => {
    const ctx = new RouterContextProvider();
    expect(
        (
            await getConfirmedStoreChangeStatusResponse(
                new Request('https://shop.example/resource/store-change-status?operationId=forged'),
                ctx
            )
        ).status
    ).toBe(400);
    expect(
        (
            await getConfirmedStoreChangeStatusResponse(
                new Request('https://shop.example/resource/store-change-status', { method: 'POST' }),
                ctx
            )
        ).status
    ).toBe(405);
    vi.mocked(getAuth).mockReturnValue({} as ReturnType<typeof getAuth>);
    expect(
        (
            await getConfirmedStoreChangeStatusResponse(
                new Request('https://shop.example/resource/store-change-status'),
                ctx
            )
        ).status
    ).toBe(401);
    expect(readInitialStoreChangeConsent).not.toHaveBeenCalled();
});

it('offers fresh server-bound consent for an existing legacy cart only on its unscoped HTML status page', async () => {
    vi.mocked(readInitialStoreChangeConsent).mockResolvedValue({
        expectedRevision: 'native-observation',
        stores: [{ id: 'B', name: 'Store B' }],
        modes: ['pickup'],
    });
    const ctx = new RouterContextProvider();
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request('https://shop.example/resource/store-change-status', { headers: { Accept: 'text/html' } }),
        ctx
    );
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(response.status).toBe(200);
    expect(response.headers.get('Referrer-Policy')).toBe('same-origin');
    expect(html.querySelector('input[name="expectedRevision"]')?.getAttribute('value')).toBe('native-observation');
    expect(html.querySelector('select[name="storeId"] option')?.textContent).toBe('Store B');
    expect(html.querySelector('input[name="intent"]')?.getAttribute('value')).toBe('set');
    vi.mocked(readInitialStoreChangeConsent).mockClear();
    const missing = await getConfirmedStoreChangeStatusResponse(
        new Request(`https://shop.example/resource/store-change-status?operationId=${operationId}`, {
            headers: { Accept: 'text/html' },
        }),
        ctx
    );
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain('native-observation');
    expect(readInitialStoreChangeConsent).not.toHaveBeenCalled();
});

it.each([
    'GET',
    'HEAD',
])('never attests completion or reads commerce state for a historical operation on %s', async (method) => {
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request(`https://shop.example/resource/store-change-status?operationId=${operationId}`, { method }),
        new RouterContextProvider()
    );
    expect(response.status).toBe(404);
    expect(readInitialStoreChangeConsent).not.toHaveBeenCalled();
    if (method === 'HEAD') expect(await response.text()).toBe('');
    else
        expect(await response.json()).toEqual({
            storeChange: { status: 'not-found', code: 'STORE_CHANGE_OPERATION_NOT_FOUND' },
        });
});

it('accepts a middleware-verified CCT guest without SLAS shopper-token fields', async () => {
    vi.mocked(getAuth).mockReturnValue({
        authMode: 'client-context-token',
        usid: 'verified-session',
        userType: 'guest',
    } as ReturnType<typeof getAuth>);
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request('https://shop.example/resource/store-change-status'),
        new RouterContextProvider()
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ storeChange: { status: 'not-found' } });
});

it('keeps document-form failures readable and provides a fresh inspection link without replay', async () => {
    const response = getStoreChangeFailureDocument(
        new Request('https://shop.example/action/set-selected-store', {
            method: 'POST',
            headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'document' },
        }),
        new RouterContextProvider(),
        'STORE_CHANGE_PAYMENT_BLOCKED',
        409
    );
    expect(response?.status).toBe(409);
    expect(response?.headers.get('Content-Type')).toContain('text/html');
    expect(response?.headers.get('Referrer-Policy')).toBe('same-origin');
    if (!response) throw new Error('Missing document response');
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(html.querySelector('[role="alert"]')?.textContent).toBe('paymentBlocked');
    expect(html.querySelector('a')?.getAttribute('href')).toContain('/resource/store-change-status');
    expect(html.querySelector('form')).toBeNull();
});
it('leaves structured fetcher failures to the action', () => {
    expect(
        getStoreChangeFailureDocument(
            new Request('https://shop.example/action/set-selected-store'),
            new RouterContextProvider(),
            'STORE_CART_STALE',
            409
        )
    ).toBeNull();
});

it('renders consent and posts the explicit document format when the host drops Accept', async () => {
    vi.mocked(readInitialStoreChangeConsent).mockResolvedValue({
        expectedRevision: 'fresh',
        stores: [{ id: 'B', name: 'Store B' }],
        modes: ['pickup'],
    });
    const response = await getConfirmedStoreChangeStatusResponse(
        new Request('https://shop.example/resource/store-change-status?format=document'),
        new RouterContextProvider()
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/html');
    const html = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(html.querySelector('form')?.getAttribute('action')).toContain('format=document');
    const failure = getStoreChangeFailureDocument(
        new Request('https://shop.example/action/set-selected-store?format=document', { method: 'POST' }),
        new RouterContextProvider(),
        'STORE_CART_STALE',
        409
    );
    expect(failure?.headers.get('Content-Type')).toContain('text/html');
});
