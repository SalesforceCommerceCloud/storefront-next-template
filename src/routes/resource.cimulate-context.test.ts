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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { getConfig } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { getAuth } from '@/middlewares/auth.server';
import {
    CIMULATE_RESTORE_SITE_PARAM,
    CIMULATE_RESTORE_LOCALE_PARAM,
    CIMULATE_RESTORE_NONCE_PARAM,
} from '@/lib/cimulate/restore-context.types';
import { resourceRoutes } from '@/route-paths';
import { action, loader } from './resource.cimulate-context';

vi.mock('@salesforce/storefront-next-runtime/config');
vi.mock('@/middlewares/auth.server');

const origin = 'https://store.example.com';
const mockGetConfig = vi.mocked(getConfig);
const mockGetAuth = vi.mocked(getAuth);
const agentConfig = {
    enabled: true,
    commerceClientScriptSourceUrl: 'https://cdn.search.cimulate.ai/copilot-widget/1.71.3/messaging.umd.js',
    scrt2Url: 'https://example.salesforce-scrt.com',
    salesforceOrgId: '00D000000000001',
    esDeveloperName: 'Commerce_Agent',
};
let context: RouterContextProvider;

function setSite(siteId = 'BeautyNext', localeId = 'en-US', currency = 'USD') {
    context.set(siteContext, { site: { id: siteId }, locale: { id: localeId }, currency } as never);
}

function request(params?: (params: URLSearchParams) => void, headers: HeadersInit = { Origin: origin }) {
    const url = new URL(resourceRoutes.cimulateContext, origin);
    url.searchParams.set(CIMULATE_RESTORE_SITE_PARAM, 'BeautyNext');
    url.searchParams.set(CIMULATE_RESTORE_LOCALE_PARAM, 'en-US');
    url.searchParams.set(CIMULATE_RESTORE_NONCE_PARAM, 'restore-123');
    params?.(url.searchParams);
    return new Request(url, { headers });
}

function callLoader(req = request()) {
    return loader({ request: req, context } as never);
}

async function json(response: Response) {
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Surrogate-Control')).toBe('no-store');
    expect(response.headers.get('Content-Type')).toContain('application/json');
    return response.json();
}

async function expectFailure(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(await json(response)).toEqual({ error: { code } });
}

describe('resource.cimulate-context', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        context = new RouterContextProvider();
        setSite();
        mockGetConfig.mockReturnValue({ commerce: { shopperAgent: agentConfig } } as never);
        mockGetAuth.mockReturnValue({
            userType: 'registered',
            authMode: 'shopper',
            customerId: 'current-customer',
            usid: 'current-usid',
            authGeneration: 'current-generation',
            encUserId: 'encoded-user',
            accessToken: 'private-access',
            refreshToken: 'private-refresh',
            idToken: 'private-id-token',
            idpAccessToken: 'private-idp-access',
            idpRefreshToken: 'private-idp-refresh',
            codeVerifier: 'private-verifier',
        });
    });

    it('returns canonical context, nonce and only audited public auth fields', async () => {
        const response = callLoader();
        expect(response.status).toBe(200);
        expect(await json(response)).toEqual({
            nonce: 'restore-123',
            storefrontContext: { siteId: 'BeautyNext', localeId: 'en-US', currency: 'USD' },
            clientAuth: {
                userType: 'registered',
                authMode: 'shopper',
                customerId: 'current-customer',
                usid: 'current-usid',
                authContextVersion: 'current-generation',
                encUserId: 'encoded-user',
            },
        });
    });

    it('reads current currency and session again rather than accepting requested auth or currency', async () => {
        await json(callLoader());
        setSite('BeautyNext', 'en-US', 'EUR');
        mockGetAuth.mockReturnValue({ userType: 'guest', authMode: 'shopper', usid: 'new-guest' });
        const response = callLoader(
            request((params) => {
                params.set(CIMULATE_RESTORE_NONCE_PARAM, 'restore-456');
                params.set('currency', 'USD');
                params.set('usid', 'old-guest');
                params.set('customerId', 'old-customer');
            })
        );
        expect(await json(response)).toEqual({
            nonce: 'restore-456',
            storefrontContext: { siteId: 'BeautyNext', localeId: 'en-US', currency: 'EUR' },
            clientAuth: { userType: 'guest', authMode: 'shopper', usid: 'new-guest' },
        });
    });

    it('keeps client-context-token credentials server-only through the audited serializer', async () => {
        mockGetAuth.mockReturnValue({
            authMode: 'client-context-token',
            userType: 'guest',
            customerId: 'private-cct-customer',
            usid: 'private-cct-usid',
            accessToken: 'private-cct-access',
        });
        const response = callLoader();
        expect((await json(response)).clientAuth).toEqual({ userType: 'guest' });
    });

    it.each([
        ['site', 'MarketStreet', 'en-US'],
        ['locale', 'BeautyNext', 'en-GB'],
    ])('rejects a resolved %s mismatch before reading auth', async (_label, siteId, localeId) => {
        setSite(siteId, localeId);
        await expectFailure(callLoader(), 409, 'CONTEXT_MISMATCH');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('requires canonical IDs rather than treating aliases as equivalent', async () => {
        await expectFailure(
            callLoader(request((params) => params.set(CIMULATE_RESTORE_LOCALE_PARAM, 'en_US'))),
            409,
            'CONTEXT_MISMATCH'
        );
    });

    it.each([
        CIMULATE_RESTORE_SITE_PARAM,
        CIMULATE_RESTORE_LOCALE_PARAM,
        CIMULATE_RESTORE_NONCE_PARAM,
    ])('rejects missing, duplicate, empty, whitespace, control and oversized %s', async (name) => {
        const requests = [
            request((params) => params.delete(name)),
            request((params) => params.append(name, params.get(name) ?? '')),
            ...['', ' ', 'x y', 'x\ny', 'x\u0000y', 'x'.repeat(257)].map((value) =>
                request((params) => params.set(name, value))
            ),
        ];
        for (const req of requests) {
            await expectFailure(callLoader(req), 400, 'INVALID_REQUEST');
        }
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('accepts the bounded canonical ID and nonce length', async () => {
        const value = 'x'.repeat(256);
        setSite(value, value);
        const response = callLoader(
            request((params) => {
                params.set(CIMULATE_RESTORE_SITE_PARAM, value);
                params.set(CIMULATE_RESTORE_LOCALE_PARAM, value);
                params.set(CIMULATE_RESTORE_NONCE_PARAM, value);
            })
        );
        expect(response.status).toBe(200);
        expect((await json(response)).nonce).toBe(value);
    });

    it.each([
        ['cross-origin', { Origin: 'https://untrusted.test' }],
        ['missing origin and referer', {}],
        ['cross-origin referer', { Referer: 'https://untrusted.test/BeautyNext/en-US/' }],
    ])('rejects %s requests without returning shopper data', async (_label, headers) => {
        await expectFailure(callLoader(request(undefined, headers)), 403, 'FORBIDDEN_ORIGIN');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('accepts a same-origin GET with only a referer', async () => {
        const response = callLoader(request(undefined, { Referer: `${origin}/BeautyNext/en-US/` }));
        expect(response.status).toBe(200);
        await json(response);
    });

    it.each([false, 'false'])('rejects disabled shopper-agent config %j', async (enabled) => {
        mockGetConfig.mockReturnValue({ commerce: { shopperAgent: { ...agentConfig, enabled } } } as never);
        await expectFailure(callLoader(), 404, 'FEATURE_DISABLED');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('rejects missing required shopper-agent connection fields', async () => {
        mockGetConfig.mockReturnValue({ cimulateAgent: { ...agentConfig, scrt2Url: '' } } as never);
        await expectFailure(callLoader(), 404, 'FEATURE_DISABLED');
    });

    it('accepts the legacy enabled shopper-agent config key', () => {
        mockGetConfig.mockReturnValue({ cimulateAgent: agentConfig } as never);
        expect(callLoader().status).toBe(200);
    });

    it('rejects unavailable site context without returning shopper data', async () => {
        context.set(siteContext, null);
        await expectFailure(callLoader(), 503, 'CONTEXT_UNAVAILABLE');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('rejects an unresolved currency without reading auth', async () => {
        setSite('BeautyNext', 'en-US', '');
        await expectFailure(callLoader(), 503, 'CONTEXT_UNAVAILABLE');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('sanitizes auth initialization failures', async () => {
        mockGetAuth.mockImplementation(() => {
            throw new Error('private session error');
        });
        await expectFailure(callLoader(), 401, 'SHOPPER_SESSION_REQUIRED');
    });

    it.each(['POST', 'PUT', 'HEAD'])('rejects loader method %s', async (method) => {
        const req = new Request(request(), { method });
        const response = callLoader(req);
        expect(response.headers.get('Allow')).toBe('GET');
        await expectFailure(response, 405, 'METHOD_NOT_ALLOWED');
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    it('returns 405 for actions with no-store and Allow GET', async () => {
        const response = action();
        expect(response.headers.get('Allow')).toBe('GET');
        await expectFailure(response, 405, 'METHOD_NOT_ALLOWED');
    });
});
