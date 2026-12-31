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
 * A native app signs in through `/api/v1/oauth/*`. The routes run unmocked on the real SCAPI clients; only the network
 * is replaced, by a fake SLAS that records what it receives.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createSessionContext, removeNetwork } from '@/test-utils/headless-session-network';
import { GUEST_TOKEN, GUEST_USID, guestJwt, installBasketTenant } from '@/test-utils/headless-basket-tenant';
import {
    CHALLENGE,
    REDIRECT_URI,
    VERIFIER,
    authorizeParams,
    formRequest,
} from '@/extensions/graphql-transport-http/test-utils/oauth';
import {
    finishOAuthPasswordLogin,
    finishOAuthWithTokens,
    readPendingOAuthRequest,
} from '@/extensions/graphql-transport-http/lib/oauth/finish-login.server';
import { loader as authorize } from './api.v1.oauth.authorize';
import { action as token } from './api.v1.oauth.token';
import { action as guestContext } from './api.v1.oauth.guest-context';
import { action as bootstrap } from './api.v1.oauth.bootstrap';
import { openGuestOAuthContext } from '@/extensions/graphql-transport-http/lib/oauth/guest-context.server';
import { openSlasCode, sealSlasCode } from '@/extensions/graphql-transport-http/lib/oauth/fallback-code.server';
import { getLogger } from '@/lib/logger.server';

vi.mock('@salesforce/storefront-next-runtime/config', async (importOriginal) => {
    const { sessionTestConfig: config } = await import('@/test-utils/headless-session-config');
    return {
        ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/config')>()),
        getConfig: vi.fn(() => ({
            ...config({}),
            security: {
                oauth: {
                    enabled: true,
                    schemePrefixes: ['com.acme'],
                    clients: [
                        {
                            clientId: 'app',
                            name: 'Acme',
                            redirectUris: ['com.acme.app://callback', 'com.acme.app://other'],
                        },
                        { clientId: 'other-app', name: 'Other', redirectUris: ['com.acme.app://callback'] },
                    ],
                },
            },
        })),
    };
});
vi.mock('@salesforce/storefront-next-runtime/i18n', () => ({
    getTranslation: vi.fn(() => ({ i18next: { language: 'en-US' } })),
}));
vi.mock('@/lib/origin', () => ({ getAppOrigin: vi.fn(() => 'https://storefront.example.com') }));
vi.mock('@/lib/url.server', () => ({ buildUrlFromContext: (path: string) => path }));

const BASE = 'https://storefront.example.com/api/v1/oauth';
const grant = (fields: Record<string, string>) => ({
    request: formRequest(`${BASE}/token`, fields),
    context: createSessionContext(),
    params: {},
});

describe('OAuth sign-in for an app (real SCAPI clients)', () => {
    let tenant: ReturnType<typeof installBasketTenant>;

    beforeEach(() => {
        vi.stubEnv('SFNEXT_OAUTH_CODE_SECRET', 'test-only-oauth-code-secret-at-least-32-characters');
        tenant = installBasketTenant();
    });
    afterEach(() => {
        removeNetwork();
        vi.unstubAllEnvs();
    });

    test('redeeming a guest-bound authorization code merges using the registered bearer', async () => {
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ basket_id: 'basket-1', basket_merge_status: 'merged' });
        expect(tenant.transfers()).toHaveLength(1);
        expect(tenant.transfers()[0].authorization).toBe('Bearer registered-access-token');
    });

    test('merge failure retains authenticated tokens and returns a warning', async () => {
        tenant.setTransfer(() => Response.json({ title: 'unavailable' }, { status: 503 }));
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            access_token: 'registered-access-token',
            basket_merge_status: 'failed',
        });
        expect(tenant.transfers()).toHaveLength(1);
    });

    test('a replay rejected by SLAS never repeats the basket transfer', async () => {
        tenant.rejectReplayedCodes();
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const fields = {
            grant_type: 'authorization_code',
            client_id: 'app',
            code,
            code_verifier: VERIFIER,
            redirect_uri: REDIRECT_URI,
        };
        expect((await token(grant(fields) as never)).status).toBe(200);
        expect((await token(grant(fields) as never)).status).toBe(400);
        expect(tenant.transfers()).toHaveLength(1);
    });

    test('concurrent redemptions in separate contexts transfer at most once when upstream atomically rejects reuse', async () => {
        tenant.rejectReplayedCodes();
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const fields = {
            grant_type: 'authorization_code',
            client_id: 'app',
            code,
            code_verifier: VERIFIER,
            redirect_uri: REDIRECT_URI,
        };
        const first = grant(fields);
        const second = grant(fields);
        expect(first.context).not.toBe(second.context);
        const responses = await Promise.all([token(first as never), token(second as never)]);
        expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
        expect(tenant.transfers()).toHaveLength(1);
    });

    test('failed code verification makes no upstream request or basket transfer', async () => {
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: 'x'.repeat(43),
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(response.status).toBe(400);
        expect(tenant.slasCalls()).toHaveLength(0);
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('unavailable guest context authenticates without a transfer and reports the warning', async () => {
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', undefined, 'unavailable');
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            access_token: 'registered-access-token',
            basket_id: null,
            basket_merge_status: 'failed',
        });
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('returns an empty result when neither shopper has a basket', async () => {
        tenant.setTransfer(() => new Response(null, { status: 204 }));
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected pending request');
        const code = await sealSlasCode(context, pending.request, 'auth-code', GUEST_USID, 'pending');
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ basket_id: null, basket_merge_status: 'empty' });
        expect(tenant.transfers()).toHaveLength(1);
    });

    test('guest context is prepared only after SCAPI verifies the guest bearer, without exposing it', async () => {
        const context = createSessionContext();
        const auditWarn = vi.spyOn(getLogger(context), 'warn');
        const fields = Object.fromEntries(authorizeParams());
        const response = await guestContext({
            request: formRequest(`${BASE}/guest-context`, { ...fields, guestAccessToken: GUEST_TOKEN }),
            context,
            params: {},
        } as never);
        expect(response.status).toBe(200);
        expect(auditWarn).toHaveBeenCalledWith(
            'Auth audit',
            expect.objectContaining({
                category: 'auth-audit',
                actor: 'guest-shopper',
                action: 'oauth-guest-context',
                target: 'oauth-guest-context',
                outcome: 'success',
                timestamp: expect.any(String),
            })
        );
        expect(response.headers.get('Cache-Control')).toContain('no-store');
        const body = await response.json();
        expect(body.guest_context).toBeTypeOf('string');
        expect(body.guest_context).not.toContain(GUEST_TOKEN);
        expect(JSON.stringify(body)).not.toContain(GUEST_USID);
        expect(await openGuestOAuthContext(context, body.guest_context)).toMatchObject({
            usid: GUEST_USID,
            clientId: 'app',
            redirectUri: REDIRECT_URI,
            codeChallenge: CHALLENGE,
            state: 'xyz',
        });
        expect(
            tenant.requests.some(
                (r) => r.authorization === `Bearer ${GUEST_TOKEN}` && r.url.pathname.endsWith('/baskets')
            )
        ).toBe(true);
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('prepared context expires no later than the verified guest token', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const expiry = JSON.parse(Buffer.from(GUEST_TOKEN.split('.')[1], 'base64url').toString()).exp as number;
            vi.setSystemTime((expiry - 120) * 1000);
            const context = createSessionContext();
            const response = await guestContext({
                request: formRequest(`${BASE}/guest-context`, {
                    ...Object.fromEntries(authorizeParams()),
                    guestAccessToken: GUEST_TOKEN,
                }),
                context,
                params: {},
            } as never);
            expect(response.status).toBe(200);
            const { guest_context } = await response.json();
            expect((await openGuestOAuthContext(context, guest_context))?.exp).toBe(expiry);
        } finally {
            vi.useRealTimers();
        }
    });

    test('rejects a forged guest JWT and does not issue context', async () => {
        const response = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: guestJwt('forged'),
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toEqual({
            error: 'invalid_grant',
            error_description: 'Guest session has expired or was rejected',
        });
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('returns an OAuth error with an actionable status for an expired guest JWT', async () => {
        const response = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: guestJwt('', -10),
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toEqual({
            error: 'invalid_grant',
            error_description: 'Guest session has expired or was rejected',
        });
        expect(tenant.requests).toHaveLength(0);
    });

    test('rejects repeated form parameters before issuing context', async () => {
        const form = authorizeParams();
        form.set('guestAccessToken', GUEST_TOKEN);
        form.append('client_id', 'other-app');
        const response = await guestContext({
            request: new Request(`${BASE}/guest-context`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: form,
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(response.status).toBe(400);
        expect(tenant.requests).toHaveLength(0);
    });

    test('abandoning an attempt after bootstrap does not transfer a basket', async () => {
        const prepared = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: GUEST_TOKEN,
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        const { guest_context } = await prepared.json();
        const boot = await bootstrap({
            request: new Request(`${BASE}/bootstrap?${authorizeParams()}`, {
                method: 'POST',
                headers: {
                    Origin: 'https://storefront.example.com',
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({ guest_context }),
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(boot.status).toBe(303);
        expect(tenant.slasCalls()).toHaveLength(0);
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('verified guest context reaches password code issuance and the sealed token-exchange marker', async () => {
        const prepared = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: GUEST_TOKEN,
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        const { guest_context } = await prepared.json();
        const bootstrapRequest = new Request(`${BASE}/bootstrap?${authorizeParams()}`, {
            method: 'POST',
            headers: { Origin: 'https://storefront.example.com', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ guest_context }),
        });
        const boot = await bootstrap({
            request: bootstrapRequest,
            context: createSessionContext(),
            params: {},
        } as never);
        const cookie = boot.headers.getSetCookie()[0]?.split(';')[0];
        expect(cookie).toBeTruthy();
        const authorizeUrl = new URL(boot.headers.get('Location') as string, 'https://storefront.example.com');
        const start = await authorize({
            request: new Request(authorizeUrl),
            context: createSessionContext(),
            params: {},
        } as never);
        const login = new URL(start.headers.get('Location') as string, 'https://storefront.example.com');
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, login.searchParams.get('returnUrl'));
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const redirect = new URL(
            await finishOAuthPasswordLogin(
                context,
                pending.request,
                { email: 'a@b.c', password: 'pw' },
                new Request('https://storefront.example.com/login', { headers: { Cookie: cookie as string } })
            )
        );
        const loginCall = tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'));
        expect(loginCall?.body.get('usid')).toBe(GUEST_USID);
        const bound = await openSlasCode(context, redirect.searchParams.get('code') as string);
        expect(bound).toMatchObject({ usid: GUEST_USID, guestBasket: 'pending' });
        expect(tenant.transfers()).toHaveLength(0);
    });

    async function issueCodesForOneGuest(): Promise<string[]> {
        tenant.issueDistinctCodes();
        tenant.rejectReplayedCodes();
        const prepared = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: GUEST_TOKEN,
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        const { guest_context } = await prepared.json();
        const boot = await bootstrap({
            request: new Request(`${BASE}/bootstrap?${authorizeParams()}`, {
                method: 'POST',
                headers: {
                    Origin: 'https://storefront.example.com',
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({ guest_context }),
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(boot.status).toBe(303);
        const cookie = boot.headers.getSetCookie()[0]?.split(';')[0];
        const start = await authorize({
            request: new Request(new URL(boot.headers.get('Location') as string, 'https://storefront.example.com')),
            context: createSessionContext(),
            params: {},
        } as never);
        const login = new URL(start.headers.get('Location') as string, 'https://storefront.example.com');
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, login.searchParams.get('returnUrl'));
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const codes = [];
        for (let i = 0; i < 2; i++) {
            const redirect = new URL(
                await finishOAuthPasswordLogin(
                    context,
                    pending.request,
                    { email: 'a@b.c', password: 'pw' },
                    new Request('https://storefront.example.com/login', { headers: { Cookie: cookie as string } })
                )
            );
            codes.push(redirect.searchParams.get('code') as string);
        }
        const upstream = await Promise.all(codes.map((code) => openSlasCode(context, code)));
        expect(upstream.map((value) => value?.code)).toEqual(['auth-code-1', 'auth-code-2']);
        return codes;
    }

    test('one guest context supports distinct sequential codes with the fake tenant', async () => {
        const codes = await issueCodesForOneGuest();
        for (const code of codes) {
            const response = await token(
                grant({
                    grant_type: 'authorization_code',
                    client_id: 'app',
                    code,
                    code_verifier: VERIFIER,
                    redirect_uri: REDIRECT_URI,
                }) as never
            );
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ basket_merge_status: 'merged' });
        }
        expect(tenant.slasCalls().filter((r) => r.url.pathname.endsWith('/oauth2/login'))).toHaveLength(2);
        const exchangedCodes = tenant
            .slasCalls()
            .filter((r) => r.url.pathname.endsWith('/oauth2/token'))
            .map((r) => r.body.get('code'));
        expect(exchangedCodes.sort()).toEqual(['auth-code-1', 'auth-code-2']);
        expect(tenant.transfers()).toHaveLength(2);
        expect(tenant.transfers().map((r) => r.authorization)).toEqual([
            'Bearer registered-access-token',
            'Bearer registered-access-token',
        ]);
    });

    test('one guest context supports concurrent distinct codes only with the matching verifier', async () => {
        const codes = await issueCodesForOneGuest();
        const invalid = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code: codes[0],
                code_verifier: 'x'.repeat(43),
                redirect_uri: REDIRECT_URI,
            }) as never
        );
        expect(invalid.status).toBe(400);
        expect((await invalid.json()).error).toBe('invalid_grant');
        expect(tenant.slasCalls().filter((r) => r.url.pathname.endsWith('/oauth2/token'))).toHaveLength(0);
        expect(tenant.transfers()).toHaveLength(0);
        const requests = codes.map((code) =>
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            })
        );
        const responses = await Promise.all(requests.map((request) => token(request as never)));
        expect(responses.map((response) => response.status)).toEqual([200, 200]);
        const bodies = await Promise.all(responses.map((response) => response.json()));
        expect(bodies.map((body) => body.basket_merge_status)).toEqual(['merged', 'merged']);
        expect(tenant.slasCalls().filter((r) => r.url.pathname.endsWith('/oauth2/login'))).toHaveLength(2);
        const exchangedCodes = tenant
            .slasCalls()
            .filter((r) => r.url.pathname.endsWith('/oauth2/token'))
            .map((r) => r.body.get('code'));
        expect(exchangedCodes.sort()).toEqual(['auth-code-1', 'auth-code-2']);
        expect(tenant.transfers()).toHaveLength(2);
        expect(tenant.transfers().map((r) => r.authorization)).toEqual([
            'Bearer registered-access-token',
            'Bearer registered-access-token',
        ]);
    });

    test('SLAS returning a different USID preserves authentication and marks basket unavailable', async () => {
        tenant.setLoginUsid('different-usid');
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(
            context,
            `/api/v1/oauth/authorize?${authorizeParams({ guest: '1' })}`
        );
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const { sealGuestOAuthContext } = await import(
            '@/extensions/graphql-transport-http/lib/oauth/guest-context.server'
        );
        const { guestContextCookie } = await import(
            '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server'
        );
        const sealed = await sealGuestOAuthContext(context, {
            usid: GUEST_USID,
            clientId: pending.request.client.clientId,
            redirectUri: pending.request.redirectUri,
            codeChallenge: pending.request.codeChallenge,
            state: 'xyz',
        });
        const cookie = await guestContextCookie(context, 'xyz', pending.request.codeChallenge, true);
        const header = (await cookie.serialize(sealed)).split(';')[0];
        const redirect = new URL(
            await finishOAuthPasswordLogin(
                context,
                pending.request,
                { email: 'a@b.c', password: 'pw' },
                new Request('https://storefront.example.com/login', { headers: { Cookie: header } })
            )
        );
        expect(tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'))?.body.get('usid')).toBe(
            GUEST_USID
        );
        expect(await openSlasCode(context, redirect.searchParams.get('code') as string)).toMatchObject({
            usid: 'different-usid',
            guestBasket: 'unavailable',
        });
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('expired guest context preserves authentication without forwarding its USID', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const context = createSessionContext();
            const pending = await readPendingOAuthRequest(
                context,
                `/api/v1/oauth/authorize?${authorizeParams({ guest: '1' })}`
            );
            if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
            const { sealGuestOAuthContext } = await import(
                '@/extensions/graphql-transport-http/lib/oauth/guest-context.server'
            );
            const { guestContextCookie } = await import(
                '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server'
            );
            const sealed = await sealGuestOAuthContext(context, {
                usid: GUEST_USID,
                clientId: pending.request.client.clientId,
                redirectUri: pending.request.redirectUri,
                codeChallenge: pending.request.codeChallenge,
                state: 'xyz',
            });
            const cookie = await guestContextCookie(context, 'xyz', pending.request.codeChallenge, true);
            const header = (await cookie.serialize(sealed)).split(';')[0];
            vi.setSystemTime(Date.now() + 601_000);
            const redirect = new URL(
                await finishOAuthPasswordLogin(
                    context,
                    pending.request,
                    { email: 'a@b.c', password: 'pw' },
                    new Request('https://storefront.example.com/login', { headers: { Cookie: header } })
                )
            );
            expect(tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'))?.body.get('usid')).toBeNull();
            expect(await openSlasCode(context, redirect.searchParams.get('code') as string)).toMatchObject({
                guestBasket: 'unavailable',
            });
        } finally {
            vi.useRealTimers();
        }
    });

    test.each([
        'forged',
        'missing',
    ])('%s guest context never supplies a USID but preserves authentication', async (kind) => {
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(
            context,
            `/api/v1/oauth/authorize?${authorizeParams({ guest: '1' })}`
        );
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const { guestContextCookie } = await import(
            '@/extensions/graphql-transport-http/lib/oauth/guest-cookie.server'
        );
        const cookie = await guestContextCookie(context, 'xyz', pending.request.codeChallenge, true);
        const header = kind === 'forged' ? (await cookie.serialize('forged')).split(';')[0] : '';
        const redirect = new URL(
            await finishOAuthPasswordLogin(
                context,
                pending.request,
                { email: 'a@b.c', password: 'pw' },
                new Request('https://storefront.example.com/login', { headers: { Cookie: header } })
            )
        );
        expect(tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'))?.body.get('usid')).toBeNull();
        expect(await openSlasCode(context, redirect.searchParams.get('code') as string)).toMatchObject({
            guestBasket: 'unavailable',
        });
        expect(tenant.transfers()).toHaveLength(0);
    });

    test.each([
        ['missing guest token', { guestAccessToken: '' }],
        ['missing state', { state: '' }],
        ['unknown client', { client_id: 'unregistered' }],
        ['wrong redirect', { redirect_uri: 'com.acme.app://wrong' }],
        ['invalid challenge', { code_challenge: 'short' }],
    ])('rejects %s before issuing guest context', async (_name, override) => {
        const response = await guestContext({
            request: formRequest(`${BASE}/guest-context`, {
                ...Object.fromEntries(authorizeParams()),
                guestAccessToken: GUEST_TOKEN,
                ...override,
            }),
            context: createSessionContext(),
            params: {},
        } as never);
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain('guest_context');
        expect(tenant.transfers()).toHaveLength(0);
    });

    test('authorize, password login, token, refresh: the SLAS code reaches the app unredeemed and the app redeems it', async () => {
        // 1. The app opens /authorize; the browser lands on the login page with the request as returnUrl.
        const start = await authorize({
            request: new Request(`${BASE}/authorize?${authorizeParams()}`),
            context: createSessionContext(),
            params: {},
        } as never);
        const login = new URL(start.headers.get('Location') as string, 'https://storefront.example.com');
        const returnUrl = login.searchParams.get('returnUrl') as string;

        // 2. The shopper signs in: SLAS issues a code bound to the app's challenge; nothing is redeemed.
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, returnUrl);
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const redirect = new URL(
            await finishOAuthPasswordLogin(context, pending.request, { email: 'a@b.c', password: 'pw' })
        );
        const loginCall = tenant.requests.find((r) => r.url.pathname.endsWith('/oauth2/login'));
        expect(loginCall?.body.get('code_challenge')).toBe(CHALLENGE);
        expect(tenant.requests.some((r) => r.url.pathname.endsWith('/oauth2/token'))).toBe(false);
        expect(`${redirect.protocol}//${redirect.host}`).toBe(REDIRECT_URI);
        expect(redirect.searchParams.get('state')).toBe('xyz');
        expect(redirect.searchParams.get('iss')).toBe('https://storefront.example.com');

        // 3. The app redeems the code with its verifier.
        const tokens = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code: redirect.searchParams.get('code') as string,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
                usid: redirect.searchParams.get('usid') as string,
            }) as never
        );
        expect(tokens.status).toBe(200);
        const body = await tokens.json();
        expect(body).toMatchObject({ token_type: 'Bearer', refresh_token: 'registered-refresh-token' });
        const redeem = tenant.requests.filter((r) => r.url.pathname.endsWith('/oauth2/token')).at(-1);
        expect(redeem?.body.get('code_verifier')).toBe(VERIFIER);
        expect(redeem?.body.get('code')).toBe('auth-code');

        // 4. The app refreshes.
        const refreshed = await token(
            grant({ grant_type: 'refresh_token', client_id: 'app', refresh_token: body.refresh_token }) as never
        );
        expect(refreshed.status).toBe(200);
        expect(tenant.requests.at(-1)?.body.get('grant_type')).toBe('refresh_token');
    });

    test.each([
        ['password', 'second registered redirect', { redirect_uri: 'com.acme.app://other' }],
        ['password', 'second registered client', { client_id: 'other-app' }],
        ['tokens', 'second registered redirect', { redirect_uri: 'com.acme.app://other' }],
        ['tokens', 'second registered client', { client_id: 'other-app' }],
    ])('rejects %s code redemption with a %s before forwarding upstream', async (kind, _name, override) => {
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'client-secret');
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');
        const redirect = new URL(
            kind === 'password'
                ? await finishOAuthPasswordLogin(context, pending.request, { email: 'a@b.c', password: 'pw' })
                : await finishOAuthWithTokens(context, pending.request, { refresh_token: 'registered-refresh-token' })
        );
        const before = tenant.requests.length;
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code: redirect.searchParams.get('code') as string,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
                ...override,
            }) as never
        );
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('invalid_grant');
        expect(tenant.requests).toHaveLength(before);
    });

    test('a token-only sign-in ends with a sealed code the token endpoint redeems by rotating the refresh token', async () => {
        vi.stubEnv('COMMERCE_API_SLAS_SECRET', 'client-secret');
        const context = createSessionContext();
        const pending = await readPendingOAuthRequest(context, `/api/v1/oauth/authorize?${authorizeParams()}`);
        if (!pending || !('request' in pending)) throw new Error('expected a valid pending request');

        const redirect = new URL(
            await finishOAuthWithTokens(context, pending.request, { refresh_token: 'registered-refresh-token' })
        );
        const response = await token(
            grant({
                grant_type: 'authorization_code',
                client_id: 'app',
                code: redirect.searchParams.get('code') as string,
                code_verifier: VERIFIER,
                redirect_uri: REDIRECT_URI,
            }) as never
        );

        expect(response.status).toBe(200);
        expect(tenant.requests.at(-1)?.body.get('refresh_token')).toBe('registered-refresh-token');
    });
});
