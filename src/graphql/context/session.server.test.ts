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
/** The router-context session: basket and customer come from the request's auth and basket state. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { RouterContextProvider } from 'react-router';
import { loginRegisteredUser, updateAuth } from '@/middlewares/auth.server';
import {
    authContext,
    deriveUserTypeFromClaims,
    getCustomerIdFromClaims,
    getSLASAccessTokenClaims,
    publishRequestAuth,
} from '@/middlewares/auth.utils';
import { basketMetadataContext, basketResourceContext } from '@/middlewares/basket.server';
import { createBearerSession, createRouterSession, toSessionTokens } from './session.server';

vi.mock('@/middlewares/auth.server', () => ({ loginRegisteredUser: vi.fn(), updateAuth: vi.fn() }));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const REGISTERED_TOKEN = `${encode({ alg: 'none' })}.${encode({
    isb: 'uido:ecom::upn:jane@example.com::uidn:Jane Doe::gcid:guest-1::rcid:customer-1::chid:site',
})}.signature`;

const signal = new AbortController().signal;

function sessionFor(auth: object | undefined) {
    const routerContext = new RouterContextProvider();
    routerContext.set(authContext, { ref: Promise.resolve(auth as never) });
    routerContext.set(basketResourceContext, undefined);
    routerContext.set(basketMetadataContext, undefined);
    return { routerContext, session: createRouterSession(routerContext, signal) };
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('basket', () => {
    test('is empty until a basket is set, then tracks it, then clears', () => {
        const { session } = sessionFor(undefined);

        expect(session.basketId()).toBeNull();
        session.setBasket({ basketId: 'b1', productItems: [] });
        expect(session.basketId()).toBe('b1');
        session.clearBasket();
        expect(session.basketId()).toBeNull();
    });
});

describe('customer', () => {
    test('is the registered customer with the login from the access token', async () => {
        const { session } = sessionFor({
            userType: 'registered',
            customerId: 'customer-1',
            accessToken: REGISTERED_TOKEN,
        });

        expect(await session.isRegistered()).toBe(true);
        expect(await session.customer()).toEqual({ customerId: 'customer-1', login: 'jane@example.com' });
    });

    test('has no login when the token has none', async () => {
        const { session } = sessionFor({ userType: 'registered', customerId: 'customer-1', accessToken: 'opaque' });

        expect(await session.customer()).toEqual({ customerId: 'customer-1', login: null });
    });

    test.each([
        ['a guest session', { userType: 'guest', customerId: 'guest-1', accessToken: REGISTERED_TOKEN }],
        ['no session', undefined],
        ['a registered session without a customer id', { userType: 'registered', accessToken: REGISTERED_TOKEN }],
    ])('is null for %s', async (_name, auth) => {
        const { session } = sessionFor(auth);

        expect(await session.customer()).toBeNull();
    });

    test('is registered only for a registered user type', async () => {
        expect(await sessionFor({ userType: 'guest' }).session.isRegistered()).toBe(false);
        expect(await sessionFor(undefined).session.isRegistered()).toBe(false);
    });
});

describe('signIn', () => {
    test('logs in again and stores the new tokens in the session', async () => {
        const tokens = { access_token: 'new-at' };
        vi.mocked(loginRegisteredUser).mockResolvedValueOnce(tokens as never);
        const { routerContext, session } = sessionFor({ userType: 'registered' });

        await session.signIn('jane@example.com', 'N3w!Passw0rd');

        expect(loginRegisteredUser).toHaveBeenCalledWith(routerContext, 'jane@example.com', 'N3w!Passw0rd', { signal });
        expect(updateAuth).toHaveBeenCalledWith(routerContext, tokens);
    });

    test('leaves the session untouched when logging in fails', async () => {
        vi.mocked(loginRegisteredUser).mockRejectedValueOnce(new Error('SLAS unavailable'));
        const { session } = sessionFor({ userType: 'registered' });

        await expect(session.signIn('jane@example.com', 'pw')).rejects.toThrow('SLAS unavailable');
        expect(updateAuth).not.toHaveBeenCalled();
    });
});

describe('cookie session mode', () => {
    test('is a cookie session, ignores a client basket id, and hands back no tokens on sign-in', async () => {
        vi.mocked(loginRegisteredUser).mockResolvedValueOnce({ access_token: 'at' } as never);
        const { session } = sessionFor(undefined);
        session.setBasket({ basketId: 'own', productItems: [] });

        expect(session.basketId('client-chosen')).toBe('own');
        expect(await session.signIn('a@b.c', 'pw')).toBeNull();
    });
});

describe('toSessionTokens', () => {
    test('maps a SLAS token response', () => {
        expect(
            toSessionTokens({
                access_token: 'at',
                refresh_token: 'rt',
                id_token: 'it',
                expires_in: 1800,
                refresh_token_expires_in: 2592000,
                usid: 'u',
                customer_id: 'c',
            } as never)
        ).toEqual({
            accessToken: 'at',
            refreshToken: 'rt',
            idToken: 'it',
            expiresIn: 1800,
            refreshTokenExpiresIn: 2592000,
            usid: 'u',
            customerId: 'c',
        });
    });
});

describe('createBearerSession', () => {
    /** The guard publishes the auth state of a bearer request before the session exists; `token` undefined = none. */
    const bearer = (token?: string) => {
        const routerContext = new RouterContextProvider();
        const claims = token ? getSLASAccessTokenClaims(token) : undefined;
        publishRequestAuth(
            routerContext,
            token && claims
                ? {
                      accessToken: token,
                      usid: claims.usid ?? '',
                      customerId: getCustomerIdFromClaims(claims) ?? '',
                      userType: deriveUserTypeFromClaims(claims),
                  }
                : undefined
        );
        return { routerContext, session: createBearerSession(routerContext, signal) };
    };
    const futureExp = Math.floor(Date.now() / 1000) + 600;
    const withExp = (isb: string) =>
        `${encode({ alg: 'none' })}.${encode({ exp: futureExp, sub: 'cc-slas::z::scid:c::usid:u-1', isb })}.signature`;

    const REGISTERED_BEARER = withExp(
        'uido:ecom::upn:jane@example.com::uidn:Jane Doe::gcid:guest-1::rcid:customer-1::chid:site'
    );
    const GUEST_BEARER = withExp('uido:slas::gcid:guest-1::chid:site');

    test('takes the registered customer and login from the published auth state', async () => {
        const { session } = bearer(REGISTERED_BEARER);

        expect(await session.isRegistered()).toBe(true);
        expect(await session.customer()).toEqual({ customerId: 'customer-1', login: 'jane@example.com' });
    });

    test('has no customer for a guest token', async () => {
        const { session } = bearer(GUEST_BEARER);

        expect(await session.isRegistered()).toBe(false);
        expect(await session.customer()).toBeNull();
    });

    test('tracks no basket and uses the trimmed client basket id', () => {
        const { session } = bearer(GUEST_BEARER);

        expect(session.basketId()).toBeNull();
        expect(session.basketId(null)).toBeNull();
        expect(session.basketId('   ')).toBeNull();
        expect(session.basketId(' b-1 ')).toBe('b-1');
    });

    test.each([
        '../orders',
        'a/b',
        'b 1',
        'x'.repeat(65),
        'b?x=1',
        'b%2F1',
    ])('rejects the malformed basket id %j with BAD_USER_INPUT', (id) => {
        const { session } = bearer(GUEST_BEARER);

        expect(() => session.basketId(id)).toThrow(expect.objectContaining({ extensions: { code: 'BAD_USER_INPUT' } }));
    });

    test('accepts a basket id of letters, digits, underscore and dash', () => {
        const { session } = bearer(GUEST_BEARER);

        expect(session.basketId('aB3_-x')).toBe('aB3_-x');
        expect(session.basketId('x'.repeat(64))).toBe('x'.repeat(64));
    });

    test('has no customer when the request published no auth state', async () => {
        const { session } = bearer();

        expect(await session.isRegistered()).toBe(false);
        expect(await session.customer()).toBeNull();
    });

    test('setBasket and clearBasket change nothing', () => {
        const { session } = bearer(GUEST_BEARER);

        session.setBasket({ basketId: 'b-1', productItems: [] });
        session.clearBasket();

        expect(session.basketId()).toBeNull();
        expect(updateAuth).not.toHaveBeenCalled();
    });

    test('signIn returns the new tokens without storing them', async () => {
        vi.mocked(loginRegisteredUser).mockResolvedValueOnce({
            access_token: 'new-at',
            refresh_token: 'new-rt',
            id_token: 'new-id',
            expires_in: 1800,
            refresh_token_expires_in: 100,
            usid: 'u',
            customer_id: 'customer-1',
        } as never);
        const { routerContext, session } = bearer(REGISTERED_BEARER);

        const tokens = await session.signIn('jane@example.com', 'pw');

        expect(loginRegisteredUser).toHaveBeenCalledWith(routerContext, 'jane@example.com', 'pw', { signal });
        expect(tokens).toMatchObject({ accessToken: 'new-at', refreshToken: 'new-rt', customerId: 'customer-1' });
        expect(updateAuth).not.toHaveBeenCalled();
    });
});
