# Deploying the BFF

The BFF ([README-GRAPHQL.md](./README-GRAPHQL.md)) has two transports: **in process** (`execute`, called from your loaders and actions) and **HTTP** (`/api/graphql` and `/api/v1/sessions/*`). Each deployment serves the transports you choose. This page is a how-to; it describes the target state, and [Status](#status) lists what works today.

## Pick your setup

| Your setup | Deploy | The storefront reaches the BFF | Other clients reach it |
|---|---|---|---|
| One storefront, no other clients | The storefront alone | In process | n/a |
| A storefront and a native or headless app | The storefront, plus one BFF-only deployment | Over HTTP, [as a client](#how-to-call-a-bff-only-deployment-from-a-storefront) | Over HTTP |
| Several sites or storefront deployments on one BFF | Each storefront, plus one BFF-only deployment | Over HTTP, [as a client](#how-to-call-a-bff-only-deployment-from-a-storefront) | Over HTTP |
| Only native, headless, kiosk, POS or agent clients | One BFF-only deployment | n/a | Over HTTP |

The second and third rows are ordinary setups, not workarounds: one BFF with its own release cycle serves every client, so all of them see the same schema, limits and rules. A BFF-only deployment is a deployment of the `minimal` template that serves the HTTP transport and nothing else; it can have storefront clients, app clients, or both.

The setup to avoid is serving HTTP from inside the storefront ([below](#exception-http-endpoints-inside-the-storefront)). Everything here is guidance: you can combine the transports any way you like.

## How to: run the BFF inside your storefront

For a storefront that is the BFF's only client. A new storefront is set up this way.

1. Call `execute` from loaders and actions ([README-GRAPHQL.md](./README-GRAPHQL.md#how-do-i-use-graphql-in-a-loader-or-action)).
2. Keep the HTTP transport off ([extension keys](#extension-keys)). The deployment then has no `/api/*` endpoints, no GraphQL guard and no session API.

Requests use the shopper's session from the page request: no bearer mode, no CORS surface. GraphiQL needs the HTTP endpoint, so it is not available here; develop operations through loaders and tests, or against a BFF-only deployment.

## How to: deploy a BFF-only deployment

1. Generate a project from the `minimal` template, with the HTTP transport on and the in-process transport off ([extension keys](#extension-keys)).
2. Configure the Commerce API organization and short code of your storefronts, and list every site the BFF serves under `app.commerce.sites`. For session endpoints, also configure the SLAS client as for a storefront ([README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md)).
3. Give the deployment its own hostname, for example `api.example.com`. On Managed Runtime (MRT) an environment answers only requests whose `Host` header matches its external hostname, and a hostname belongs to one environment. Do not plan on routing paths of the storefront's hostname to a second environment.
4. Lock it down for your clients: [persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations), CORS origins and the [pre-ship checklist](./README-GRAPHQL.md#before-you-ship).
5. Deploy it ([MRT](#managed-runtime-mrt), [Cloudflare](#cloudflare)). When a storefront release needs a new field, deploy the BFF-only deployment first.

Callers use these URLs, behind the deployment base path ([README-BASE-PATH.md](./README-BASE-PATH.md)):

| | |
|---|---|
| `/api/graphql`, `/api/v1/sessions/*` | No site or locale prefix |
| Site and locale | `?site=` / `X-Site-Id`, `?lng=` / `Accept-Language` ([README-GRAPHQL.md](./README-GRAPHQL.md#site-and-locale)) |
| Authentication | Bearer tokens only. Cookie sessions need a storefront page to create one, and are refused in production by default |
| Basket | Not tracked: operations that need one take an explicit `basketId` |

## How to: call a BFF-only deployment from a storefront

The storefront acts as one more client of the BFF.

1. **Forward the shopper's token.** Send the shopper's SLAS access token as `Authorization: Bearer`. There is no service-to-service secret: the BFF-only deployment is public by design and authenticates the shopper, not the caller. If you need more (a gateway, mutual TLS, a signed header), build it into your own middleware and client.
2. **Refresh the token first.** The BFF never refreshes; an expired token answers `401 token_expired`.
3. **Send site and locale on every call** (`?site=`, `?lng=`). A call without them runs for the default site, whatever the token carries.
4. **Pass `basketId`** to operations that take one.
5. **Set a deadline** on the call, below the storefront's own request limit ([MRT](#managed-runtime-mrt)).
6. **Choose the path.** On MRT, call the BFF-only hostname over HTTP. On Cloudflare, use a [service binding](#cloudflare) where your platform enables it, and the hostname otherwise.

## How to: call it from a native app

1. `POST /api/v1/sessions` for a guest, or one of the login routes, to get SLAS tokens as JSON ([README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md)).
2. `POST /api/graphql` with `Authorization: Bearer <accessToken>`, plus `?site=` and `?lng=` for any site but the default.
3. On `401 token_expired`, call `/api/v1/sessions/refresh` and retry once.

## How to: share one BFF between several storefronts

1. Deploy one BFF-only deployment ([above](#how-to-deploy-a-bff-only-deployment)). Every site that any storefront serves must be in its `app.commerce.sites`.
2. Each storefront calls it [as a client](#how-to-call-a-bff-only-deployment-from-a-storefront), with its own site and locale hints.
3. Use one Commerce API organization and short code for the BFF-only deployment and all storefronts that call it. The BFF decodes a bearer token without verifying its signature or checking which SLAS client issued it; SCAPI verifies the token on every call.
4. Keep schema changes additive. A breaking change stops the build until approved ([README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-make-a-breaking-schema-change)), and every storefront sees the schema you deploy.
5. Size the deployment for all callers together: they share its capacity and its [limits](./README-GRAPHQL.md#defaults-and-limits).

## Managed Runtime (MRT)

A storefront reaches a BFF-only environment over the public network: the documentation describes no private network path between environments.

| Topic | Plan for |
|---|---|
| Hostname | A dedicated hostname for the BFF-only environment. |
| Region | Deploy both environments to the same region; each environment has its own region setting. |
| Limits | Request and response are limited to 6 MB. App Server execution is limited to 20 seconds in production and 16 seconds elsewhere, then the response is a 502. The storefront's own budget includes the time it waits on the BFF, so set a deadline on that call below it. |
| Waiting | The storefront's function stays busy while it waits for the BFF. |
| Source IP | Requests from an environment do not come from fixed IP addresses, so the BFF cannot allowlist the storefront. |
| Access control headers | They gate every caller. Use them on the BFF-only environment only if all callers can keep the value secret; a native app binary cannot. |

## Cloudflare

On plain Cloudflare, a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) lets one worker call another without a public URL. On Managed Runtime, the platform decides how the storefront reaches the BFF-only environment ([below](#on-managed-runtime-for-cloudflare)). A binding offers two interfaces, and one worker can serve both:

| Interface | Caller | Callee | Notes |
|---|---|---|---|
| HTTP | `env.BFF.fetch(request)` | The worker's `fetch()` handler, the one that serves the public endpoints | Needs no change to the BFF-only worker |
| RPC | `await env.BFF.method(args)` | A named `WorkerEntrypoint` class with public methods | Cloudflare recommends RPC for most uses. The BFF-only worker does not ship such an entrypoint yet |

A worker can export a `fetch()` handler and any number of named entrypoints, so the HTTP endpoints for native apps and a binding for the storefront can live in one worker, one codebase and one engine.

What Cloudflare documents for service bindings:

- Both workers run on the same thread of the same server by default, so the hop adds no latency, and service bindings add no cost.
- Cloudflare placement applies to `fetch()` handlers, not to RPC methods or named entrypoints, so an HTTP binding keeps regional placement and an RPC call does not.
- A single request has at most 32 Worker invocations, and each service binding call counts toward them and toward the subrequest limit.
- Both workers must be in the same Cloudflare account. The bound worker has to exist first, so deploy it before the storefront.
- Locally, `wrangler dev` runs both workers in one session when you pass both configuration files.
- Cloudflare documents that HTTP response bodies stream across a binding and that cancellation passes between workers. It does not document incremental delivery (`@defer`, `@stream`) specifically. Test your operations before you rely on it.

### On Managed Runtime for Cloudflare

On Managed Runtime, your workers run as customer scripts behind a platform worker: a customer script has no route of its own, and the platform maps each environment's hostname to its script. Cloudflare's documentation describes no service binding between two customer scripts, so the binding is a platform feature that is planned and not available yet. Until it is, the storefront calls the BFF-only environment over HTTP through its hostname, as on [MRT](#managed-runtime-mrt), and native apps use the same hostname. Whether an environment can run with no hostname at all is a platform question and is not promised here.

## Extension keys

Two extension keys select the transports ([src/extensions/README.md](../src/extensions/README.md)). The shared prefix leaves room for further BFF keys.

| Key | Removes when off |
|---|---|
| `SFDC_EXT_BFF_TRANSPORT_IN_PROCESS` | `execute`, the in-process typed documents and the build's `gql()` replacement |
| `SFDC_EXT_BFF_TRANSPORT_HTTP` | The route modules (`api.graphql`, `api.v1.sessions*`), the GraphQL guard, the Yoga adapter and GraphiQL, the `bffRoutes` and `url.excludeRoutes` entries, and the HTTP typed documents |

| In process | HTTP | Result |
|---|---|---|
| on | off | Storefront that runs the BFF itself (default for a new storefront) |
| off | on | BFF-only deployment (default of `minimal`) |
| off | off | Storefront that calls a BFF-only deployment. The engine, schema and resolvers stay in place and are unused |
| on | on | The [exception](#exception-http-endpoints-inside-the-storefront) |

The engine, schema, resolvers, limits and middleware carry no marker: both transports share them.

The keys use the markers the trimmer already supports: `@sfdc-extension-file` deletes a whole file when its key is off, `@sfdc-extension-line` and the `-block-start` / `-block-end` pair cover code inside shared files. Marker lines match key names by substring, so no key name may contain another.

## Exception: HTTP endpoints inside the storefront

Keeping both transports in the storefront deployment is allowed and works. It is discouraged, because a BFF-only deployment avoids every consequence below.

| Consequence | Detail |
|---|---|
| Release coupling | A BFF change for the app (a field, a limit) ships with the storefront, and a storefront rollback rolls the app's API back with it. |
| Shared capacity | App traffic and page rendering run on the same compute and compete for it. |
| Larger public surface | The storefront's hostname serves the endpoints: security review, WAF rules and load tests cover them. |
| Cookie sessions | Cookie sessions on `/api/graphql` are refused in production by default; apps use bearer tokens. |

It is a reasonable choice for one site with one companion app on MRT, where a second environment means a second hostname and pipeline, and you accept the coupling. On Cloudflare, a service binding avoids the network hop and the extra request fee, but only once the platform provides it ([Cloudflare](#cloudflare)); until then the second deployment is reached over its hostname.

## Status

| Capability | Today |
|---|---|
| Storefront that runs the BFF through `execute` | Works. The HTTP endpoints ship with it and stay on. |
| Remove the HTTP transport | By hand: [the removal list](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-remove-the-graphql-feature). |
| The two extension keys | Planned. They own no `src/extensions/<folder>`, so `folder` becomes optional in `ExtensionMeta`. |
| `execute` without the HTTP adapter | Planned. `execute` builds the Yoga server through `getGraphqlServer()`, so the HTTP code cannot go without breaking it. The engine moves into its own module. |
| BFF-only on `minimal` | Planned. `minimal` serves one route, has no GraphQL guard, and the mirrored minimal project does not include `src/graphql` or the API routes. |
| Deploying a BFF-only project | MRT: the generated `minimal` project has `push`. Cloudflare: `push:cloudflare` exists in the storefront template; the generated `minimal` project has no equivalent. |
| A storefront calling a BFF-only deployment | Planned. `createApiClients` rejects any origin other than SCAPI, so a remote BFF client is new code. Until then, a storefront that needs the operations keeps the in-process BFF. |
| Service binding between storefront and BFF-only worker | Planned: Managed Runtime's Cloudflare platform would provide the binding, so the storefront does not configure it. Not available yet, and its mechanism is not confirmed. How the binding reaches app code depends on that. Today the Cloudflare worker passes `env` only to its `onRequest`, `onResponse` and `onError` hooks, and the router context receives only the platform context; a hook can put a binding into the context yourself. |
| RPC entrypoint on the BFF-only worker | Planned. The HTTP binding works with the existing `fetch()` handler. |

## Next steps

- [README-GRAPHQL.md](./README-GRAPHQL.md): the BFF, its endpoints and `execute`
- [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md): tokens for clients without a cookie jar
- [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md): schema, limits, middleware, removal
- [README-MULTI-SITE.md](./README-MULTI-SITE.md): sites, locales and the URL prefix
