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
 * The resolver context and the members it is made of: the types every resolver, operation middleware and extension
 * shares. Each member is built by the module of the same name in this folder.
 */
import type { EffectArgs, OperationContext } from '@salesforce/storefront-next-runtime/graphql';
import type { ResolvedSiteContext } from '@salesforce/storefront-next-runtime/site-context';
import type { ScapiAuthentication } from '@/lib/api-clients.server';
import type { Logger } from '@/lib/logger';
import type { AppClients } from '@/scapi';
import type { GraphqlEffects } from '@/graphql/generated/effect-types';
import type { ScapiProduct } from '@/graphql/schema/types';

/**
 * How an operation reached the engine: a request to `/api/graphql`, `execute()` from a loader or action, or a request
 * to the executor endpoint that another deployment's `execute()` sent.
 */
export type GraphqlTransport = 'http' | 'in-process' | 'executor';

/** Which upstream calls a count or limit covers: those of the whole request, or only of the operation. */
export type UpstreamScope = 'request' | 'operation';

/** `T` with every property and array element read-only, however deep. */
type DeepReadonly<T> = T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

/**
 * What the request's site context resolves to: the site, the locale, and the currency (ISO 4217, upper case). The
 * SCAPI clients are already bound to this site and locale. The site and locale objects share their arrays and nested
 * objects with the app configuration, so they are read-only all the way down.
 */
export type GraphqlSiteContext = DeepReadonly<ResolvedSiteContext>;

/** SLAS tokens handed to a bearer client; the client stores them and sends the access token on later requests. */
export interface SessionTokens {
    accessToken: string;
    refreshToken: string;
    idToken: string;
    expiresIn: number;
    refreshTokenExpiresIn: number;
    usid: string;
    customerId: string;
}

export interface GraphqlSession {
    /**
     * Id of the basket to operate on, or null when there is none. A cookie session returns the basket it tracks and
     * ignores `explicit`, so a client can never name another basket. A bearer session tracks none and returns the
     * trimmed `explicit` id the client passed, or null when it passed none.
     * @throws a `BAD_USER_INPUT` GraphQL error when a bearer session gets an id that is not 1 to 64 letters, digits,
     * `_` or `-`
     */
    basketId(explicit?: string | null): string | null;
    /**
     * Applies an effect declared by the handlers in `src/graphql/execute/effects.server.ts` (for example `basket`: make this the session's basket).
     * A cookie session applies it to the request, so the response carries the cookies; a bearer session ignores it;
     * the executor of a remote `execute` sends it to the storefront that called.
     */
    apply<K extends keyof GraphqlEffects & string>(name: K, ...payload: EffectArgs<GraphqlEffects, K>): Promise<void>;
    /** True when the session belongs to a registered customer. */
    isRegistered(): Promise<boolean>;
    /** The registered customer that owns the session, or null for a guest session. `login` is null when unresolvable. */
    customer(): Promise<{ customerId: string; login: string | null } | null>;
    /**
     * Signs the registered customer in again. A cookie session stores the new tokens and the response carries them as
     * cookies (resolves null); a bearer session resolves the new tokens for the caller to return.
     */
    signIn(login: string, password: string): Promise<SessionTokens | null>;
}

/** One product to load: its id plus the SCAPI query parameters the response must be shaped by. */
export interface ProductLookup {
    id: string;
    /** Product query parameters other than `ids`: `expand`, `currency`, `allImages`, `inventoryIds`, ... */
    query?: Readonly<Record<string, unknown>>;
}

export interface ProductLoader {
    /** The product, or null when SCAPI does not know it. */
    load(lookup: ProductLookup): Promise<ScapiProduct | null>;
    /** Like `load` for many lookups; a failing lookup rejects the whole call. */
    loadMany(lookups: readonly ProductLookup[]): Promise<(ScapiProduct | null)[]>;
}

export interface GraphqlLoaders {
    product: ProductLoader;
}

/** The services injected into every resolver context. */
export interface GraphqlServices {
    /** How this operation arrived; `request` is the HTTP request for `'http'` and the page request for `'in-process'`. */
    transport: GraphqlTransport;
    /** SCAPI clients bound to the request signal. */
    scapi: AppClients;
    /** How the request's SCAPI calls authenticate: the router-context session or a bearer token. */
    authentication: ScapiAuthentication;
    /** The shopper session: its basket and customer. Resolvers never take either from client input. */
    session: GraphqlSession;
    /** Per-request batching loaders (see `loaders.server.ts`). */
    loaders: GraphqlLoaders;
    /**
     * The upstream calls since the operation began: `calls(scope)` counts them, `limit(max, scope)` refuses the ones
     * over `max` for the rest of the operation. The strictest limit applies. `scope` is `'request'` (the default: every
     * call of the request's clients, which includes the loaders that run the operation in-process) or `'operation'`
     * (only the calls of the operation's own clients).
     */
    upstream: {
        calls: (scope?: UpstreamScope) => number;
        limit: (max: number, scope?: UpstreamScope) => void;
    };
    /** The site, locale and currency the site context middleware resolved for the request; no GraphQL argument sets them. */
    siteContext: GraphqlSiteContext;
    /** The request's logger (correlation id included). */
    logger: Logger;
}

/** What every resolver receives: `transport`, `scapi`, `authentication`, `session`, `loaders`, `upstream`, `siteContext`, `logger`, `signal`, `abort` and a credential-free `request`. */
export type GraphqlContext = OperationContext<GraphqlServices>;
