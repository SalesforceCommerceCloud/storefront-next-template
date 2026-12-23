# Running `execute` on a separate BFF deployment

> [!IMPORTANT]
> During developer preview the standard installer bundles `execute` and its remote client with `SFDC_EXT_GRAPHQL_SCHEMA`. A project with only the client needs the BFF contract and a remote target. The BFF deployment that serves `/api/graphql-remote` also requires `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE`.

`execute({ request, context }, { query, variables })` runs a GraphQL operation from a loader or action. Set `SFNEXT_GRAPHQL_REMOTE_TARGET` and the same call runs on a BFF deployment of its own. Loaders and actions do not change. This is a developer preview.

| `SFNEXT_GRAPHQL_REMOTE_TARGET` | `execute` runs |
|---|---|
| unset | locally when the engine is present, otherwise the call fails |
| `https://bff.example.com/api/graphql-remote` | via global fetch (HTTP also works for local development) |
| `service://graphql-engine/api/graphql-remote` | via a [request-scoped service resolver](#resolve-a-service-target) |

## Run operations on a separate BFF deployment

Use this when the BFF has its own release cycle, serves several storefronts or apps, or should not ship with the storefront.

1. **Protect the BFF.** Keep **GraphQL remote executor** selected when generating the `minimal` project. Restrict access to authorized storefronts at the platform before deploying the BFF.
2. **Configure the storefront.** Set `SFNEXT_GRAPHQL_REMOTE_TARGET` to the protected endpoint or service target above.
3. **Match the Commerce setup.** Both projects need the same SLAS client (including `COMMERCE_API_SLAS_SECRET`), organization, short code and site configuration. With `auth.clientContextTokenEnabled` on in the storefront, turn it on in the BFF too.
4. **Write operations** next to the loaders that use them and run `pnpm graphql:generate`.

`SFNEXT_GRAPHQL_REMOTE_TARGET` is a server-only runtime variable on the calling storefront. Use the final executor URL. The client rejects redirects to protect shopper credentials. Split deployments on AWS Lambda are discouraged. Prefer local execution there.

To check it, load a page whose loader calls `execute`: the BFF log shows `POST /api/graphql-remote` with status 200.

The storefront validates operations against its own copy of the schema and handles effects with its own, hand-written `src/graphql/execute/effects.server.ts`, typed by a copy of `src/graphql/generated/effect-types.ts`. Copy the two generated files `src/graphql/generated/schema.graphql` and `src/graphql/generated/effect-types.ts` from the BFF project whenever they change (`pnpm graphql:generate` there); the storefront's `pnpm typecheck` then reports every effect without a handler and every handler whose payload no longer fits. Without the copy, a new BFF effect is only noticed at runtime. Keep the two projects on the same revision: otherwise the BFF rejects an operation the storefront accepted, or sends an effect the storefront does not handle.

## Add an effect

A resolver doesn't write cookies, because it must run for HTTP clients and for `execute` alike. When an operation has to change the shopper's state (basket, tokens), the resolver reports an *effect*, and the storefront applies it to its own cookies. Add one in three steps:

1. **Report it** from the resolver, after the change succeeded (`wishlistChanged` is an example name):

    ```ts
    await context.session.apply('wishlistChanged', { id: wishlist.id });
    ```

2. **Handle it** in `src/graphql/execute/effects.server.ts`. Annotate the payload: the name and type of every handler is what `src/graphql/generated/effect-types.ts` is generated from, so there is no second list to keep in sync:

    ```ts
    export const effectHandlers = {
        // ...
        wishlistChanged: ({ routerContext }, { id }: { id: string }) => rememberWishlist(routerContext, id),
    } satisfies EffectHandlers<GraphqlEffects, { routerContext: Readonly<RouterContextProvider> }>;
    ```

3. **Generate the types** with `pnpm graphql:generate` (`sfnext dev` and the build do it as well). `GraphqlEffects` in `generated/effect-types.ts` now has `wishlistChanged`, so `context.session.apply` accepts it. A type that the handler's own module declares is copied into the generated file, so it must be a type alias or an interface: an enum, a class or `typeof` of a local value is rejected, so import those from another module.

When the BFF runs separately, deploy the storefront first: it rejects an effect it has no handler for. The project ships three effects:

| Effect | The storefront does |
|---|---|
| `basket` | Updates the basket resource and cookie. The response phase needs no extra SCAPI call |
| `basketCleared` | Destroys the basket (`placeOrder`) |
| `auth` | Updates the auth session (`signIn`) |

`apply` does what fits the caller: in the storefront it runs the handler directly. In the BFF executor it forwards the effect and tracks the basket id for the rest of the request. For a bearer client of `/api/graphql` it does nothing, because that client keeps its own state.

## Resolve a service target

Set `SFNEXT_GRAPHQL_REMOTE_TARGET=service://graphql-engine/api/graphql-remote`. In server middleware or the worker request hook, register a resolver on the current router context. Map only known service names to trusted destinations. The request carries shopper credentials. A missing or failing resolver stops the operation without falling back to global fetch.

### Private URL in server middleware

For a [Vercel service binding](https://vercel.com/docs/services/bindings), name the injected URL variable `GRAPHQL_ENGINE_URL`. Register this server middleware in the `middleware` array in `src/root.tsx` before any calls to `execute`. It preserves the base path of the private URL.

```ts
import type { MiddlewareFunction } from 'react-router';
import { remoteConnectionContext } from '@/graphql/execute/connection.server';

export const graphqlService: MiddlewareFunction<Response> = ({ context }, next) => {
    context.set(remoteConnectionContext, (target) => {
        const base = process.env.GRAPHQL_ENGINE_URL;
        if (target.host !== 'graphql-engine' || !base) throw new Error('Unknown GraphQL service');
        const url = new URL(base);
        url.pathname = url.pathname.replace(/\/$/, '') + target.pathname;
        url.search = target.search;
        return { url, fetch: (input, init) => globalThis.fetch(input, init) };
    });
    return next();
};
```

### Cloudflare Worker with an HTTP service binding

The platform provisions a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) on the calling Worker. For example, this Wrangler configuration binds the deployed Worker `storefront-bff` to `env.GRAPHQL_ENGINE` and sets the server-side target.

```json
{
    "services": [{ "binding": "GRAPHQL_ENGINE", "service": "storefront-bff" }],
    "vars": { "SFNEXT_GRAPHQL_REMOTE_TARGET": "service://graphql-engine/api/graphql-remote" }
}
```

This example is for a platform integration that controls the Worker entry and exposes string variables through `process.env`. The SDK generates its own entry for `sfnext cloudflare dev`. It forwards the target variable but does not install this hook or provision the binding. The example uses the SDK's internal worker factory alongside its `default-entry.ts`.

```ts
import { createCloudflareWorker } from './createCloudflareWorker';
import { remoteConnectionContext } from '@/graphql/execute/connection.server';

export default createCloudflareWorker({
    serverBuild: () => import('virtual:react-router/server-build'),
    onRequest({ context, env }) {
        const binding = env.GRAPHQL_ENGINE as { fetch: typeof globalThis.fetch } | undefined;
        context.set(remoteConnectionContext, (target) => {
            if (target.host !== 'graphql-engine' || !binding) throw new Error('Unknown GraphQL service');
            const url = new URL('https://graphql-engine.internal');
            url.pathname = target.pathname;
            url.search = target.search;
            return { url, fetch: (input, init) => binding.fetch(input, init) };
        });
    },
});
```

The binding selects the destination Worker. The synthetic URL supplies its HTTP host, path and query. The wrapper keeps `binding` as the receiver of `fetch` and forwards the POST body, headers and abort signal.

Binding requests bypass the Outbound Worker. Block direct public access to the BFF. On Workers for Platforms, use direct HTTPS only with a [platform-managed Outbound Worker](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/) and authentication at BFF ingress.

## Serve guests on client context tokens

Nothing to set up beyond step 3 above. A guest on [client context tokens](./README-CCT.md) has no access token, so the storefront sends the signed USID of the guest's `usid` cookie in `x-sfnext-graphql-guest-session` and the tracking consent in `sfdc_dw_dnt`. The BFF verifies the signature with the SLAS client secret, bound to the site, and runs the operation as that guest.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `404` from the BFF | Wrong URL or missing route | Check the URL and confirm the BFF includes `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` |
| `401 authentication_required` | Missing shopper credentials | Forward a bearer token or signed guest session |
| `RemoteExecutorError: The executor answered 401: token_expired` | The shopper's access token expired between the storefront's auth middleware and the call | Catch `RemoteExecutorError` (`status`, `code`) from `@salesforce/storefront-next-runtime/graphql` where a retry fits. The next request carries the refreshed token |
| `Remote GraphQL execution needs the site of the request` | `execute` ran outside the site middleware | Run it from a loader or action of a routed request |
| `401 invalid_guest_session` | A forged or expired signed USID, or a different SLAS secret or site | Match the SLAS client and site (step 3) |
| `401 guest_session_unsupported` | The BFF has `auth.clientContextTokenEnabled` off | Turn it on in the BFF |
| `Remote GraphQL execution needs an access token or a signed guest session` | The request has neither | Run it behind the auth middleware |
| `The executor sent the effect "x", which this project does not handle` | The BFF is newer than the storefront | Add the handler in the storefront, deploy the storefront first |
| Validation error from the BFF for an operation that built | The storefront's schema differs from the BFF's | Bring `src/graphql` to the same revision, run `pnpm graphql:generate` |

## How it works

```
Storefront                                BFF deployment
loader → execute()
  validate against schema.graphql
  POST /api/graphql-remote  ───────────────→ check shopper credentials, run the operation
                                          resolvers call session.apply(…)
  apply effects (cookies, basket)  ←────  effect frames, then result frames
  return typed data to the loader
```

**Request.** `POST /api/graphql-remote` with the operation, the bearer token (or the guest header), the site and locale, the correlation id, and the session state the operation may need:

```json
{ "query": "mutation AddToCart(...) { ... }", "variables": {}, "operationName": "AddToCart",
  "extensions": { "state": { "basketId": null, "currency": "USD" } } }
```

**Response.** `application/x-ndjson`, one JSON frame per line, in the order things happened. An effect precedes the result it belongs to, so the storefront applies it before it returns the data:

```
{"t":"effect","n":"basket","p":{ ...the basket... }}
{"t":"result","r":{"data":{ ... }}}
```

`next` frames carry the later parts of `@defer` and `@stream`. `fail` ends a response whose stream broke. GraphQL errors arrive with their path and become `GraphQLError`.

**Why the executor sends NDJSON.** The BFF sends GraphQL results and ordered effects. The storefront applies those effects and creates the fragment promises. Its loader can check the product, choose a status and reshape the route props before React Router encodes them as Turbo Stream.

**The code.**

| Part | Where |
|---|---|
| Engine, `createInProcessExecutor`, remote engine and handler, frames | `@salesforce/storefront-next-runtime/graphql` |
| Choosing local or remote, request state, effect handlers | `src/graphql/execute/` |
| Schema, resolvers, sessions | `src/graphql/` |
| The executor route and its guard | `src/extensions/graphql-transport-remote/` |

**Router contexts** that carry request-scoped values between these parts:

| Context | Set by | Read by | Purpose |
|---|---|---|---|
| `forwardedSessionContext` (`src/graphql/context/session.server.ts`) | The executor route, on the BFF | `createSession` in `src/graphql/engine.server.ts` | While set, the operation gets a session that forwards its effects and takes the basket id from the request |
| `signedUsidContext` (`src/middlewares/auth.utils.ts`) | The auth middleware, for a client-context-token guest | `src/graphql/execute/remote.server.ts` | Carries the guest's signed USID to the BFF |
| `remoteConnectionContext` (`src/graphql/execute/connection.server.ts`) | Your middleware, optional | `src/graphql/execute/remote.server.ts` | Resolves a `service://` target to a URL and transport |

**Projects that don't call `execute`** carry no executor code in their build, because the executor modules are bundled only when application code imports `execute`.

## Limits

| Limit | Detail |
|---|---|
| `signIn` in one request | The rest of that request keeps the previous token. The new one applies from the next request |
| Managed Runtime | A request has the platform's time limit |
| Transport | Protect the executor at the platform. Use TLS for network calls and keep token-bearing responses out of logs and browsers. |
