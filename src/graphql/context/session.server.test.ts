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
import { loggerContext } from '@/lib/logger.server';
import { loginRegisteredUser, updateAuth } from '@/middlewares/auth.server';
import {
    authContext,
    deriveUserTypeFromClaims,
    getCustomerIdFromClaims,
    getSLASAccessTokenClaims,
    publishRequestAuth,
} from '@/middlewares/auth.utils';
import { basketMetadataContext, basketResourceContext } from '@/middlewares/basket.server';
import { createBearerSession, createForwardedSession, createRouterSession, toSessionTokens } from './session.server';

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
    test('is empty until a basket is set, then tracks it, then clears', async () => {
        const { session } = sessionFor(undefined);

        expect(session.basketId()).toBeNull();
        await session.apply('basket', { basketId: 'b1', productItems: [] });
        expect(session.basketId()).toBe('b1');
        await session.apply('basketCleared');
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

    test('works when called detached from the session', async () => {
        const tokens = { access_token: 'new-at' };
        vi.mocked(loginRegisteredUser).mockResolvedValueOnce(tokens as never);
        const { routerContext, session } = sessionFor({ userType: 'registered' });
        // oxlint-disable-next-line typescript/unbound-method -- the point of the test: the method must not need `this`
        const { signIn } = session;

        await signIn('jane@example.com', 'N3w!Passw0rd');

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
        await session.apply('basket', { basketId: 'own', productItems: [] });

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

    test('apply changes nothing', async () => {
        const { session } = bearer(GUEST_BEARER);

        await session.apply('basket', { basketId: 'b-1', productItems: [] });
        await session.apply('basketCleared');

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

const forwardedBasket = { basketId: 'b-2', productItems: [] } as never;

function forwardedSetup(state: { basketId: string | null; currency?: string } = { basketId: 'b-1' }) {
    const routerContext = new RouterContextProvider();
    const effects: { name: string; payload?: unknown }[] = [];
    const session = createForwardedSession(
        routerContext,
        { currency: 'USD', ...state },
        (name, ...[payload]) => void effects.push({ name, payload })
    );
    return { routerContext, effects, session };
}

describe('createForwardedSession', () => {
    test('uses the forwarded basket id and ignores the one a client names', () => {
        const { session } = forwardedSetup();

        expect(session.basketId()).toBe('b-1');
        expect(session.basketId('someone-elses')).toBe('b-1');
    });

    test.each([
        ['no basket', null],
        ['a malformed id', 'a/../b'],
    ])('has no basket for %s', (_name, basketId) => {
        expect(forwardedSetup({ basketId }).session.basketId()).toBeNull();
    });

    test('tracks a new basket for the rest of the request and emits it', async () => {
        const { session, effects } = forwardedSetup({ basketId: null });

        await session.apply('basket', forwardedBasket);

        expect(session.basketId()).toBe('b-2');
        expect(effects).toEqual([{ name: 'basket', payload: forwardedBasket }]);
    });

    test('tracks no basket for a basket effect without an id', async () => {
        const { session, effects } = forwardedSetup();
        const unnamed = { productItems: [] } as never;

        await session.apply('basket', unnamed);

        expect(session.basketId()).toBeNull();
        expect(effects).toEqual([{ name: 'basket', payload: unnamed }]);
    });

    test('forgets a cleared basket and emits the removal', async () => {
        const { session, effects } = forwardedSetup();

        await session.apply('basketCleared');

        expect(session.basketId()).toBeNull();
        expect(effects).toEqual([{ name: 'basketCleared', payload: undefined }]);
    });

    test.each(['success', 'failure'])('audits sign-in %s without credentials or tokens', async (outcome) => {
        const { session, routerContext } = forwardedSetup();
        const warn = vi.fn();
        routerContext.set(loggerContext, { warn } as never);
        if (outcome === 'success') {
            vi.mocked(loginRegisteredUser).mockResolvedValueOnce({ access_token: 'secret' } as never);
            await session.signIn('shopper@example.com', 'password');
        } else {
            const error = new Error('sensitive detail');
            vi.mocked(loginRegisteredUser).mockRejectedValueOnce(error);
            await expect(session.signIn('shopper@example.com', 'password')).rejects.toBe(error);
        }
        expect(warn).toHaveBeenCalledExactlyOnceWith('[GraphQL] Auth audit', {
            category: 'auth-audit',
            actor: 'registered-shopper',
            action: 'forwarded-session-sign-in',
            target: 'authenticated-session',
            timestamp: expect.any(String),
            outcome,
        });
    });

    test('emits the tokens of a sign-in and returns none', async () => {
        const response = { access_token: 'new' } as never;
        vi.mocked(loginRegisteredUser).mockResolvedValueOnce(response);
        const { session, effects, routerContext } = forwardedSetup();

        await expect(session.signIn('shopper@example.com', 'pw')).resolves.toBeNull();

        expect(loginRegisteredUser).toHaveBeenCalledWith(routerContext, 'shopper@example.com', 'pw', {
            signal: undefined,
        });
        expect(effects).toEqual([{ name: 'auth', payload: response }]);
    });

    test('knows the customer from the request token', async () => {
        const { session, routerContext } = forwardedSetup();
        routerContext.set(authContext, {
            ref: Promise.resolve({
                userType: 'registered',
                customerId: 'c-1',
                accessToken: 'header.e30=.sig',
            } as never),
        });

        await expect(session.isRegistered()).resolves.toBe(true);
        await expect(session.customer()).resolves.toEqual({ customerId: 'c-1', login: null });
    });
});
