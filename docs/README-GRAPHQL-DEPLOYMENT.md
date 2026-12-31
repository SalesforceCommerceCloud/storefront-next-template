# Deploying the BFF

> [!IMPORTANT]
> Requires `SFDC_EXT_GRAPHQL_SCHEMA`. A deployment that serves GraphQL over HTTP also requires `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`. A deployment that lets another project run `execute` also requires `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE`.

The BFF ([README-GRAPHQL.md](./README-GRAPHQL.md)) has three transports: **in process** (`execute`, called from your loaders and actions), **HTTP** (`/api/graphql`), and **executor** (`/api/graphql-remote`, which lets another project run `execute` here). Each deployment serves the transports that you choose. This page is a how-to guide. [Capabilities](#capabilities) lists what's supported. The BFF is a developer preview. A generated storefront doesn't include the BFF unless you select the [extension keys](#extension-keys).

## Pick your setup

| Your setup | Deploy | The storefront reaches the BFF | Other clients reach it |
|---|---|---|---|
| One storefront, no other clients | The storefront alone | In process | n/a |
| A storefront and a native or headless app | The storefront, plus one BFF-only deployment | Through the [executor](#how-to-call-a-bff-only-deployment-from-a-storefront) | Over HTTP |
| Several sites or storefront deployments on one BFF | Each storefront, plus one BFF-only deployment | Through the [executor](#how-to-call-a-bff-only-deployment-from-a-storefront) | Over HTTP |
| Only native, headless, kiosk, POS, or agent clients | One BFF-only deployment | n/a | Over HTTP |

The second and third rows require [service authentication](#service-authentication). One BFF with its own release cycle serves every client, so all clients see the same schema, limits, and rules. A BFF-only deployment is a deployment of the `minimal` template that serves the selected transports. It can have storefront clients, app clients, or both.

Avoid serving HTTP from inside the storefront ([below](#exception-http-endpoints-inside-the-storefront)). Everything here is guidance. You can combine the transports in any way.

## How to: run the BFF inside your storefront

Use this setup when the storefront is the BFF's only client. Select the schema to enable local execution.

1. Call `execute` from loaders and actions ([README-GRAPHQL.md](./README-GRAPHQL.md#how-do-i-use-graphql-in-a-loader-or-action)).
2. Select `SFDC_EXT_GRAPHQL_SCHEMA` when you generate the project, and leave the transport keys off. `execute` then runs in the storefront, with no bearer mode, no CORS surface, and no GraphiQL route.

## How to: deploy a BFF-only deployment

1. Generate a project from the `minimal` template. The installer preselects the schema and both [GraphQL transports](#extension-keys). Select **Headless shopper sessions** if clients need login or token refresh. For HTTP-only clients, deselect **GraphQL remote executor**. For storefront-only callers that use `execute`, deselect **GraphQL HTTP transport**.
2. Configure the Commerce API organization and short code of your storefronts. List every site that the BFF serves under `app.commerce.sites`. For session endpoints, also configure the SLAS client the same way as for a storefront. See `src/extensions/auth-sessions/README.md` in the deployment that issues tokens.
3. Give the deployment its own hostname, for example `api.example.com`. On Managed Runtime (MRT), an environment answers only requests whose `Host` header matches its external hostname, and a hostname belongs to one environment. Don't plan to route paths of the storefront's hostname to a second environment.
4. If you keep the remote executor, configure [service authentication](#service-authentication) before deployment. For an existing HTTP-only project, change `"required": 3` to `"required": 1` in `src/extensions/config.json` if it still uses the old minimum. Then run `sfnext extensions remove --extensions SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE`.
5. Restrict access for your clients with [persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations), CORS origins, and the [pre-ship checklist](./README-GRAPHQL.md#before-you-ship).
6. Deploy it ([MRT](#managed-runtime-mrt), [Cloudflare](#cloudflare)). When a storefront release needs a new field, deploy the BFF-only deployment first.

Callers use these URLs, behind the deployment base path ([README-BASE-PATH.md](./README-BASE-PATH.md)):

| | |
|---|---|
| `/api/graphql`, `/api/v1/sessions/*`, `/api/graphql-remote` | No site or locale prefix |
| Site and locale | `?site=` / `X-Site-Id`, `?lng=` / `Accept-Language` ([README-GRAPHQL.md](./README-GRAPHQL.md#site-and-locale)) |
| Authentication | Use bearer tokens for `/api/graphql`. The executor also accepts a signed guest session behind authenticated ingress. Cookie sessions need a storefront page to create the session, and `/api/graphql` refuses them by default in every environment |
| Basket | Not tracked. Operations that need a basket take an explicit `basketId` |

## How to: call a BFF-only deployment from a storefront

The storefront keeps calling `execute`. Set `SFNEXT_GRAPHQL_REMOTE_TARGET`, and the operations run on the BFF-only deployment's executor endpoint. The BFF stays a pure data layer. It sets no cookies, and the storefront applies the basket and token changes that the operation caused before it writes its own cookies.

1. Configure [service authentication](#service-authentication) before deploying the BFF with `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` enabled.
2. Set `SFNEXT_GRAPHQL_REMOTE_TARGET` on the storefront. Keep `src/graphql` on the same revision in both projects.
3. Set a deadline shorter than the storefront's own request limit.

Validation runs in the storefront. Execution, limits, and guards run in the BFF-only deployment. For steps, protocol, effects, and limits, see [README-GRAPHQL-EXECUTE.md](./README-GRAPHQL-EXECUTE.md).

The minimal BFF does not include a storefront login page. Password OAuth requires an existing full storefront deployment serving the OAuth login flow. See [OAuth](./README-GRAPHQL-OAUTH.md).

## How to: call it from a native app

1. Use an existing shopper token. To issue tokens on this deployment, enable `SFDC_EXT_AUTH_SESSIONS` and call `POST /api/v1/sessions` for a guest or use a login route ([README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md)).
2. Send `POST /api/graphql` with `Authorization: Bearer <accessToken>`. For any site other than the default, add `?site=` and `?lng=`.
3. If you get `401 token_expired`, refresh the token with its issuer and retry once. For `SFDC_EXT_AUTH_SESSIONS`, use `/api/v1/sessions/refresh`.

## How to: share one BFF between several storefronts

1. Deploy one BFF-only deployment ([above](#how-to-deploy-a-bff-only-deployment)). Every site that any storefront serves must be listed in the BFF-only deployment's `app.commerce.sites`.
2. Each storefront calls the executor endpoint ([how to](#how-to-call-a-bff-only-deployment-from-a-storefront)), with its own site and locale hints.
3. Use one Commerce API organization and short code for the BFF-only deployment and all storefronts that call it. The BFF decodes a bearer token without verifying its signature or checking which SLAS client issued it. SCAPI verifies the token on every call.
4. Keep schema changes additive. A breaking change stops the build until approved ([README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-make-a-breaking-schema-change)), and every storefront sees the schema you deploy.
5. Size the deployment for all callers together: they share its capacity and its [limits](./README-GRAPHQL.md#defaults-and-limits).

## Managed Runtime (MRT)

A storefront reaches a BFF-only environment over the public network. The documentation describes no private network path between environments.

| Topic | Plan for |
|---|---|
| Hostname | A dedicated hostname for the BFF-only environment. |
| Region | Deploy both environments to the same region; each environment has its own region setting. |
| Limits | Requests and responses are limited to 6 MB. App Server execution is limited to 20 seconds in production and 16 seconds elsewhere. After that, the response is a 502. The storefront's own time budget includes the time that it waits on the BFF, so set a deadline on that call that's shorter than the budget. |
| Waiting | The storefront's function stays busy while it waits for the BFF. |
| Source IP | Requests from an environment don't come from fixed IP addresses, so the BFF can't allowlist the storefront. |
| Access control headers | They gate every caller. Use them on the BFF-only environment only if all callers can keep the value secret. A native app binary can't. |

## Service authentication

The platform must authorize the calling storefront before a request reaches the executor. Keep every public route to the executor closed, including alternate hostnames and prefixed paths. Public clients can still use the separate GraphQL HTTP API.

**AWS Lambda.** Split deployments are discouraged. Run the engine in the storefront unless the platform team provides an authenticated service path.

## Cloudflare

For Workers for Platforms, confirm the following options with the platform team before enabling the endpoint.

1. **Preferred — [HTTP Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/).** Confirm the platform can bind the specific storefront User Worker to the BFF User Worker. Grant the binding only to authorized callers. Set a `service://` target and use [`remoteConnectionContext`](./README-GRAPHQL-EXECUTE.md#resolve-a-service-target) to call `binding.fetch()`. The binding grants access and bypasses the Outbound Worker. No RPC or second service check is needed.
2. **Fallback — [Outbound Worker](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/).** Use global `fetch()`. Have the dispatcher supply trusted caller identity and the Outbound Worker authorize the destination for that caller. Require the receiving platform to verify the call and reject direct requests. Preserve the shopper's Authorization header.

Before rollout, verify an authorized storefront can stream results and that a public client and an unrelated Worker cannot reach the executor even with valid shopper credentials. If neither option is available, keep execution local.

## Extension keys

Four keys control the BFF ([src/extensions/README.md](../src/extensions/README.md)). Both GraphQL transports depend on the schema key. Sessions have no GraphQL dependency. Set `enabled: false` for unwanted extensions before building. Only GraphiQL has an extra production opt-in.

When upgrading from the combined HTTP transport, select `SFDC_EXT_AUTH_SESSIONS` to continue issuing shopper tokens. The paths and payloads stay the same. If clients already have tokens, the HTTP transport can accept them without serving login or refresh.

| Key | Owns | Storefront default | `minimal` default |
|---|---|---|---|
| `SFDC_EXT_GRAPHQL_SCHEMA` | Engine, Yoga server, schema, resolvers, guards, codegen inputs | Off | On |
| `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` | `/api/graphql`, `/api/graphiql` | Off | On |
| `SFDC_EXT_AUTH_SESSIONS` | `/api/v1/sessions` and its subroutes | Off | Off |
| `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` | `/api/graphql-remote` | Off | On |

The `minimal` installer requires at least one selection. Selecting either transport adds the schema automatically. Deselecting a transport omits its routes and middleware from the generated project. For the removal path in a generated project, see [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-remove-the-graphql-feature).

## Exception: HTTP endpoints inside the storefront

You can keep both transports in the storefront deployment, and it works. However, a BFF-only deployment avoids every consequence below, so this setup is discouraged.

| Consequence | Detail |
|---|---|
| Release coupling | A BFF change for the app (a field, a limit) ships with the storefront, and a storefront rollback rolls the app's API back with it. |
| Shared capacity | App traffic and page rendering run on the same compute and compete for it. |
| Larger public surface | The storefront's hostname serves the endpoints, so security reviews, WAF rules, and load tests cover them. |
| Cookie sessions | `/api/graphql` refuses cookie sessions by default in every environment (`security.graphql.allowCookieSessions` is `false`). Apps use bearer tokens. |

This setup can suit one site with one companion app if you accept their shared release cycle.

## Capabilities

| Capability | State |
|---|---|
| Storefront that runs the BFF through `execute` | Works with the schema key alone. The transports are optional. |
| Remove one transport and keep `execute` | Works. `sfnext extensions remove` with the transport's key leaves the schema and `execute` in place. |
| Remove GraphQL | At generation, leave the GraphQL keys off. Shopper sessions remain independent. From an existing project: `sfnext extensions remove -e SFDC_EXT_GRAPHQL_SCHEMA` ([what it removes and what stays](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-remove-the-graphql-feature)). |
| BFF-only on `minimal` | By default, `minimal` serves `/api/graphql` and `/api/graphql-remote`. Enable `SFDC_EXT_AUTH_SESSIONS` separately for `/api/v1/sessions` and its subroutes. |
| Deploying a BFF-only project | MRT: the generated `minimal` project has `push`. Cloudflare: `push:cloudflare` exists in the storefront template, but the generated `minimal` project has no equivalent. |
| A storefront calling a BFF-only deployment | Works through the executor endpoint ([how to](#how-to-call-a-bff-only-deployment-from-a-storefront)), also for guests that use client context tokens. |
| Service binding between storefront and BFF-only worker | Requires platform provisioning. See [Cloudflare](#cloudflare). |
| RPC entrypoint on the BFF-only worker | Not available. The BFF-only worker serves its `fetch()` handler only. |

## Next steps

- [README-GRAPHQL.md](./README-GRAPHQL.md): the BFF, its endpoints and `execute`
- [README-GRAPHQL-EXECUTE.md](./README-GRAPHQL-EXECUTE.md): `execute` on a BFF deployment
- [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md): tokens for clients without a cookie jar
- [README-GRAPHQL-CUSTOMIZATION.md](./README-GRAPHQL-CUSTOMIZATION.md): schema, limits, middleware, removal
- [README-MULTI-SITE.md](./README-MULTI-SITE.md): sites, locales and the URL prefix
