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
/**
 * The `Authorization` header the real SCAPI clients put on the wire: the SDK sets the session's token, a bearer
 * source replaces it, and an anonymous source sends none.
 */
import { RouterContextProvider } from 'react-router';
import { registerRuntime } from '@salesforce/storefront-next-runtime/runtime';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApiClients } from '@/lib/api-clients.server';
import { loggerContext } from '@/lib/logger.server';
import { createMaintenance, maintenanceContext } from '@/lib/maintenance';
import type { Logger } from '@/lib/logger';
import {
    authContext,
    authDataFromAccessToken,
    authStorageContext,
    publishRequestAuth,
    scapiAuthenticationContext,
} from '@/middlewares/auth.utils';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
    getConfig: vi.fn(() => ({
        commerce: {
            api: {
                shortCode: 'short-code',
                clientId: 'client-id',
                organizationId: 'organization-id',
                callback: '/callback',
            },
        },
        i18n: { fallbackLng: 'en-US' },
    })),
}));

vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));

vi.mock('@/lib/origin', () => ({
    getAppOrigin: vi.fn(() => 'https://storefront.example.com'),
}));

const createContext = () => {
    const context = new RouterContextProvider();
    context.set(siteContext, { site: { id: 'site-id' }, locale: { id: 'en-US' } } as never);
    context.set(authContext, {
        ref: Promise.resolve({ accessToken: 'access-token', userType: 'guest' as const }),
    });
    context.set(
        authStorageContext,
        new Map([
            ['accessToken', 'access-token'],
            ['userType', 'guest'],
        ])
    );
    context.set(maintenanceContext, createMaintenance());
    context.set(loggerContext, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger);
    return context;
};

describe('Authorization of the SCAPI clients', () => {
    const network = vi.fn((_input: unknown, _init?: unknown) => Promise.resolve(Response.json({ id: 'category' })));
    beforeEach(() => {
        network.mockClear();
        vi.stubGlobal('window', undefined);
        vi.stubGlobal('fetch', network);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        registerRuntime(undefined);
    });
    const sent = () => {
        const [input, init] = network.mock.calls[0] as [Request | string, RequestInit | undefined];
        return input instanceof Request ? input.headers : new Headers(init?.headers);
    };
    const call = (clients: ReturnType<typeof createApiClients>) =>
        clients.shopperProducts.getCategory({ params: { path: { id: 'a' } } });

    test('sends the session token by default', async () => {
        await call(createApiClients(createContext()));
        expect(sent().get('authorization')).toBe('Bearer access-token');
    });
    test('sends the bearer token instead of the session token when the request published it as its source', async () => {
        const context = createContext();
        context.set(scapiAuthenticationContext, { type: 'bearer', token: 'client-token' });
        await call(createApiClients(context));
        expect(sent().get('authorization')).toBe('Bearer client-token');
    });

    /** A SLAS-shaped access token: the claims `authDataFromAccessToken` reads, an unverified signature. */
    const slasToken = (claims: Record<string, unknown>) =>
        ['{"alg":"none"}', JSON.stringify(claims), 'sig']
            .map((part) => Buffer.from(part).toString('base64url'))
            .join('.');
    const guestToken = slasToken({
        exp: Math.floor(Date.now() / 1000) + 600,
        sub: 'cc-slas::t::usid:usid-1',
        isb: 'uido:slas::gcid:guest-1',
    });

    /** What the session API and the GraphQL guard do with a bearer token before any client is created. */
    const publishBearer = (
        context: ReturnType<typeof createContext>,
        token: string,
        authentication?: Parameters<typeof publishRequestAuth>[2]
    ) => {
        const result = authDataFromAccessToken(token);
        if ('error' in result) throw new Error(result.error);
        publishRequestAuth(context, result.authData, authentication);
    };

    test('bridges the DWSID of a cookie session next to its token', async () => {
        const context = createContext();
        context.set(authContext, {
            ref: Promise.resolve({ accessToken: 'access-token', userType: 'guest' as const, dwsid: 'dwsid-1' }),
        });

        await call(createApiClients(context));

        expect(sent().get('authorization')).toBe('Bearer access-token');
        expect(sent().get('sfdc_dwsid')).toBe('dwsid-1');
    });

    test('sends the token the session API adopted from its Authorization header, with the default authentication', async () => {
        const context = createContext();
        publishBearer(context, guestToken);

        await call(createApiClients(context));

        expect(sent().get('authorization')).toBe(`Bearer ${guestToken}`);
        expect(sent().get('sfdc_dwsid')).toBeNull();
    });

    test('sends the bearer token and its context headers of a GraphQL request, never the session DWSID', async () => {
        const context = createContext();
        publishBearer(context, guestToken, {
            type: 'bearer',
            token: guestToken,
            contextHeaders: { sfdc_usid: 'usid-1' },
        });
        context.set(authContext, {
            ref: Promise.resolve({ accessToken: guestToken, userType: 'guest' as const, dwsid: 'cookie-dwsid' }),
        });

        await call(createApiClients(context));

        expect(sent().get('authorization')).toBe(`Bearer ${guestToken}`);
        expect(sent().get('sfdc_usid')).toBe('usid-1');
        expect(sent().get('sfdc_dwsid')).toBeNull();
    });

    test('reaches SLAS with a credential login of a bearer request, without the bearer token or the session DWSID', async () => {
        const context = createContext();
        publishBearer(context, guestToken, {
            type: 'bearer',
            token: guestToken,
            contextHeaders: { sfdc_usid: 'usid-1' },
        });
        context.set(authContext, {
            ref: Promise.resolve({ accessToken: guestToken, userType: 'guest' as const, dwsid: 'cookie-dwsid' }),
        });

        // Only whether the request leaves the client matters here: the fake network does not speak SLAS.
        await createApiClients(context)
            .auth.loginWithCredentials({ username: 'shopper@example.com', password: 'secret' })
            .catch(() => undefined);

        expect(network).toHaveBeenCalled();
        for (const [input, init] of network.mock.calls as [Request | string, RequestInit | undefined][]) {
            const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
            expect(headers.get('authorization') ?? '').not.toContain(guestToken);
            expect(headers.get('sfdc_dwsid')).toBeNull();
            expect(headers.get('sfdc_usid')).toBeNull();
        }
    });
});
