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
 * The shopper session as resolvers see it: the basket the session tracks and the customer it belongs to. Resolvers
 * derive both from here instead of taking ids from the client (a bearer session is the exception for baskets: it
 * tracks none, so the client names the basket), and never see tokens or cookies.
 *
 * Two kinds of session exist. A cookie session is backed by the router context (browser requests). A bearer session is
 * backed by the SLAS access token of an `Authorization: Bearer` request; it keeps no state and reports new tokens to
 * the caller instead of setting cookies.
 */
import type { RouterContextProvider } from 'react-router';
import type { AuthResponse } from '@/scapi';
import { loginRegisteredUser, updateAuth } from '@/middlewares/auth.server';
import { authContext, getLoginEmailFromToken } from '@/middlewares/auth.utils';
import { destroyBasket, getBasketSnapshot, updateBasketResource } from '@/middlewares/basket.server';
import { badInput } from '@/graphql/scapi/errors.server';
import type { GraphqlSession, SessionTokens } from './types';

/** Maps a SLAS token response onto {@link SessionTokens}. */
export function toSessionTokens(response: AuthResponse): SessionTokens {
    return {
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        idToken: response.id_token,
        expiresIn: response.expires_in,
        refreshTokenExpiresIn: response.refresh_token_expires_in,
        usid: response.usid,
        customerId: response.customer_id,
    };
}

/** The session backed by the router context's auth and basket state. `signal` cancels the sign-in's SCAPI calls. */
export function createRouterSession(
    routerContext: Readonly<RouterContextProvider>,
    signal?: AbortSignal
): GraphqlSession {
    const auth = () => routerContext.get(authContext).ref;
    return {
        basketId: () => getBasketSnapshot(routerContext)?.basketId || null,
        setBasket: (basket) => updateBasketResource(routerContext, basket),
        clearBasket: () => destroyBasket(routerContext),
        async isRegistered() {
            return (await auth())?.userType === 'registered';
        },
        async customer() {
            const session = await auth();
            if (session?.userType !== 'registered' || !session.customerId) return null;
            return { customerId: session.customerId, login: getLoginEmailFromToken(session.accessToken) };
        },
        async signIn(login, password) {
            updateAuth(routerContext, await loginRegisteredUser(routerContext, login, password, { signal }));
            return null;
        },
    };
}

/** Basket ids are SCAPI-generated; anything outside this shape is rejected before it reaches a request path. */
const BASKET_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The session of an `Authorization: Bearer` request. The customer comes from the auth state the GraphQL guard
 * published for the request (the token's claims); the basket from the client. No cookie is read or written.
 *
 * The claims are decoded, not signature-verified: SCAPI verifies the token on every call. They identify the customer
 * for display and routing only; authorization comes from the SCAPI call that follows, never from these claims. The
 * auth state is read on demand and is required only by the methods that need the customer.
 */
export function createBearerSession(
    routerContext: Readonly<RouterContextProvider>,
    signal?: AbortSignal
): GraphqlSession {
    const registered = async () => {
        const auth = await routerContext.get(authContext).ref;
        if (auth?.userType !== 'registered' || !auth.customerId) return null;
        return { customerId: auth.customerId, login: getLoginEmailFromToken(auth.accessToken) };
    };
    return {
        basketId: (explicit) => {
            const id = explicit?.trim();
            if (!id) return null;
            if (!BASKET_ID.test(id)) badInput('basketId is malformed');
            return id;
        },
        setBasket: () => undefined,
        clearBasket: () => undefined,
        isRegistered: async () => (await registered()) !== null,
        customer: registered,
        async signIn(login, password) {
            return toSessionTokens(await loginRegisteredUser(routerContext, login, password, { signal }));
        },
    };
}
