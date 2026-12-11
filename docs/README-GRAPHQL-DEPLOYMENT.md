# Deploying the BFF

The BFF ([README-GRAPHQL.md](./README-GRAPHQL.md)) has two transports: **in process** (`execute`, called from your loaders and actions) and **HTTP** (`/api/graphql` and `/api/v1/sessions/*`). Each deployment serves the transports you choose. This page is a how-to; [Capabilities](#capabilities) lists what is supported. The BFF is a developer preview: a generated storefront does not include it unless you select the [extension key](#extension-key).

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
2. Select the [extension key](#extension-key) when you generate the project. It brings the HTTP endpoints with it; they cannot be turned off while keeping `execute` ([Capabilities](#capabilities)).

Once the HTTP endpoints can be off, requests use the shopper's session from the page request: no bearer mode, no CORS surface, no GraphiQL route.

## How to: deploy a BFF-only deployment

1. Generate a project from the `minimal` template. It ships the BFF with the [extension key](#extension-key) on, and it cannot be generated without it.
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
| RPC | `await env.BFF.method(args)` | A named `WorkerEntrypoint` class with public methods | Cloudflare recommends RPC for most uses. The BFF-only worker ships no such entrypoint |

A worker can export a `fetch()` handler and any number of named entrypoints, so the HTTP endpoints for native apps and a binding for the storefront can live in one worker, one codebase and one engine.

What Cloudflare documents for service bindings:

- Both workers run on the same thread of the same server by default, so the hop adds no latency, and service bindings add no cost.
- Cloudflare placement applies to `fetch()` handlers, not to RPC methods or named entrypoints, so an HTTP binding keeps regional placement and an RPC call does not.
- A single request has at most 32 Worker invocations, and each service binding call counts toward them and toward the subrequest limit.
- Both workers must be in the same Cloudflare account. The bound worker has to exist first, so deploy it before the storefront.
- Locally, `wrangler dev` runs both workers in one session when you pass both configuration files.
- Cloudflare documents that HTTP response bodies stream across a binding and that cancellation passes between workers. It does not document incremental delivery (`@defer`, `@stream`) specifically. Test your operations before you rely on it.

### On Managed Runtime for Cloudflare

On Managed Runtime, your workers run as customer scripts behind a platform worker: a customer script has no route of its own, and the platform maps each environment's hostname to its script. Cloudflare's documentation describes no service binding between two customer scripts, so no binding between them is available. The storefront calls the BFF-only environment over HTTP through its hostname, as on [MRT](#managed-runtime-mrt), and native apps use the same hostname. Whether an environment can run with no hostname at all is a platform question and is not promised here.

## Extension key

One key, `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`, controls the BFF ([src/extensions/README.md](../src/extensions/README.md)).

| Template | Default | Key off |
|---|---|---|
| Storefront verticals | Off | The generated project has no GraphQL or BFF code, dependency, script or doc |
| `minimal` | On | Not possible: `minimal` requires at least one extension, and this is its only one |

When it is on, the project has the engine, the schema, `execute`, `/api/graphql` and `/api/v1/sessions/*`. The HTTP transport (routes, GraphQL guard, headless session library) lives in `src/extensions/graphql-transport-http/`; the engine stays in `src/graphql/`. The HTTP endpoints cannot be switched off on their own ([Capabilities](#capabilities)).

## Exception: HTTP endpoints inside the storefront

Keeping both transports in the storefront deployment is allowed and works. It is discouraged, because a BFF-only deployment avoids every consequence below.

| Consequence | Detail |
|---|---|
| Release coupling | A BFF change for the app (a field, a limit) ships with the storefront, and a storefront rollback rolls the app's API back with it. |
| Shared capacity | App traffic and page rendering run on the same compute and compete for it. |
| Larger public surface | The storefront's hostname serves the endpoints: security review, WAF rules and load tests cover them. |
| Cookie sessions | Cookie sessions on `/api/graphql` are refused in production by default; apps use bearer tokens. |

It is a reasonable choice for one site with one companion app on MRT, where a second environment means a second hostname and pipeline, and you accept the coupling. On Cloudflare, the second deployment is reached over its hostname, because no service binding is available ([Cloudflare](#cloudflare)).

## Capabilities

| Capability | State |
|---|---|
| Storefront that runs the BFF through `execute` | Works. The HTTP endpoints ship with it and stay on. |
| Extension key `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` | Works. Off by default for storefronts, where off removes the whole BFF; on for `minimal`. |
| Remove the HTTP transport and keep `execute` | Not supported. The key removes the engine (`src/graphql/`) together with the HTTP transport, and `execute` runs on it. `execute` uses `getGraphqlEngine()` and does not build the Yoga server. |
| Remove the BFF | At generation: leave the key off. From an existing project: `sfnext extensions remove` ([what it removes and what stays](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-remove-the-graphql-feature)). |
| BFF-only on `minimal` | Works. `minimal` serves the engine, `/api/graphql`, `/api/v1/sessions/*` and the GraphQL guard. It has no GraphQL-free variant. |
| Deploying a BFF-only project | MRT: the generated `minimal` project has `push`. Cloudflare: `push:cloudflare` exists in the storefront template; the generated `minimal` project has no equivalent. |
| A storefront calling a BFF-only deployment | Not supported. `createApiClients` rejects any origin other than SCAPI. A storefront that needs the operations keeps the in-process BFF. |
| Service binding between storefront and BFF-only worker | Not available. Whether and how Managed Runtime's Cloudflare platform provides one is not confirmed. The Cloudflare worker passes `env` only to its `onRequest`, `onResponse` and `onError` hooks, and the router context receives only the platform context; a hook can put a binding into the context. |
| RPC entrypoint on the BFF-only worker | Not available. The BFF-only worker serves its `fetch()` handler only, and an HTTP binding works with it. |

## Next steps

- [README-GRAPHQL.md](./README-GRAPHQL.md): the BFF, its endpoints and `execute`
- [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md): tokens for clients without a cookie jar
- [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md): schema, limits, middleware, removal
- [README-MULTI-SITE.md](./README-MULTI-SITE.md): sites, locales and the URL prefix
