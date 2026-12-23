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
 * Three kinds of session exist. A cookie session is backed by the router context (browser requests). A bearer session is
 * backed by the SLAS access token of an `Authorization: Bearer` request; it keeps no state and reports new tokens to
 * the caller instead of setting cookies. A forwarded session is the one of an executor request: the storefront sends
 * its session state along and receives every change back as an effect.
 */
import { createContext, type RouterContextProvider } from 'react-router';
import { getGraphqlLogger } from '@/graphql/logger.server';
import { logAuthAudit } from '@/lib/auth/audit.server';
import type { AuthResponse } from '@/scapi';
import { loginRegisteredUser } from '@/middlewares/auth.server';
import { authContext, getLoginEmailFromToken } from '@/middlewares/auth.utils';
import { getBasketSnapshot } from '@/middlewares/basket.server';
import { effectHandlers } from '@/graphql/execute/effects.server';
import type { GraphqlEffects } from '@/graphql/generated/effect-types';
import type { GraphqlExecutorState } from '@/graphql/execute/types';
import { badInput } from '@/graphql/scapi/errors.server';
import type { EffectEmitter } from '@salesforce/storefront-next-runtime/graphql';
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
    const apply: GraphqlSession['apply'] = async (name, ...[payload]) => {
        await (effectHandlers[name] as (context: unknown, payload: unknown) => void | Promise<void>)(
            { routerContext },
            payload
        );
    };
    return {
        basketId: () => getBasketSnapshot(routerContext)?.basketId || null,
        apply,
        async isRegistered() {
            return (await auth())?.userType === 'registered';
        },
        async customer() {
            const session = await auth();
            if (session?.userType !== 'registered' || !session.customerId) return null;
            return { customerId: session.customerId, login: getLoginEmailFromToken(session.accessToken) };
        },
        async signIn(login, password) {
            await apply('auth', await loginRegisteredUser(routerContext, login, password, { signal }));
            return null;
        },
    };
}

/** Basket ids are SCAPI-generated; anything outside this shape is rejected before it reaches a request path. */
export const BASKET_ID = /^[A-Za-z0-9_-]{1,64}$/;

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
        apply: () => Promise.resolve(),
        isRegistered: async () => (await registered()) !== null,
        customer: registered,
        async signIn(login, password) {
            return toSessionTokens(await loginRegisteredUser(routerContext, login, password, { signal }));
        },
    };
}

/**
 * The request of the executor endpoint: the session state the storefront forwarded and the emitter that carries
 * effects back. The endpoint sets it; while it is set, the engine builds a forwarded session from it.
 */
export const forwardedSessionContext = createContext<{
    state: GraphqlExecutorState;
    emit: EffectEmitter<GraphqlEffects>;
} | null>(null);

/**
 * The session of an executor request: the storefront's session as the storefront forwarded it. The customer comes from
 * the bearer token like a bearer session; the basket id comes from the forwarded `state`, and a client-named id is
 * ignored, like for a cookie session. Everything an operation changes in the session leaves as an effect that the
 * storefront applies to its own cookies and basket resource: this endpoint stores nothing and writes no cookie.
 *
 * - `apply` emits the effect; the `basket` and `basketCleared` effects also update the basket this session tracks for
 *   the rest of the request.
 * - `signIn` emits the new tokens and resolves null, like a cookie session; it needs the same SLAS client as the
 *   storefront's.
 */
export function createForwardedSession(
    routerContext: Readonly<RouterContextProvider>,
    state: GraphqlExecutorState,
    emit: EffectEmitter<GraphqlEffects>,
    signal?: AbortSignal
): GraphqlSession {
    const bearer = createBearerSession(routerContext, signal);
    let basketId = state.basketId && BASKET_ID.test(state.basketId) ? state.basketId : null;
    return {
        basketId: () => basketId,
        apply(name, ...payload) {
            if (name === 'basket') basketId = (payload[0] as GraphqlEffects['basket']).basketId ?? null;
            if (name === 'basketCleared') basketId = null;
            emit(name, ...payload);
            return Promise.resolve();
        },
        isRegistered: () => bearer.isRegistered(),
        customer: () => bearer.customer(),
        async signIn(login, password) {
            const logger = getGraphqlLogger(routerContext);
            const event = {
                action: 'forwarded-session-sign-in',
                target: 'authenticated-session',
                actor: 'registered-shopper',
            } as const;
            let response: AuthResponse;
            try {
                response = await loginRegisteredUser(routerContext, login, password, { signal });
            } catch (error) {
                logAuthAudit(logger, { ...event, outcome: 'failure' });
                throw error;
            }
            logAuthAudit(logger, { ...event, outcome: 'success' });
            emit('auth', response);
            return null;
        },
    };
}
