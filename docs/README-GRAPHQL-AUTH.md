# GraphQL authentication

Public requests to `/api/graphql` require `SFDC_EXT_GRAPHQL_SCHEMA` and `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`. The endpoint accepts an existing SLAS access token. It never creates a guest session for an anonymous request.

## Which credentials should I use?

| Caller | Authentication |
|---|---|
| Native app or server | Send `Authorization: Bearer <accessToken>`. The guard ignores cookies and strips `Set-Cookie`. The client manages token refresh and basket IDs. |
| Browser calling `/api/graphql` directly | Use an existing shopper cookie session only if the deployment enables `security.graphql.allowCookieSessions` in `config.server.ts`. It defaults to `false`. |
| GraphiQL | When enabled, the explorer accepts bearer tokens and existing cookie sessions independently of `allowCookieSessions`. |
| Storefront loader or action | Call [`execute`](./README-GRAPHQL-EXECUTE.md) with the page request context. Execution can run locally or on a remote BFF. |

For remote execution, the platform must authenticate the calling storefront before it reaches `/api/graphql-remote`. A shopper token identifies the shopper. See the [deployment guide](./README-GRAPHQL-DEPLOYMENT.md).

Native apps and agents may instead use [OAuth 2.1](./README-GRAPHQL-OAUTH.md) to sign in through the storefront.

## Obtain a bearer token

Use a SLAS access token from your sign-in flow. The optional `SFDC_EXT_AUTH_SESSIONS` extension exposes `POST /api/v1/sessions` and its login and refresh routes for non-browser clients. It can run on a separate host. See `src/extensions/auth-sessions/README.md` in that project for SLAS configuration and the full REST reference.

The examples use `curl` and `jq`. They assume the session API and GraphQL share a host. If you already have a token, set `TOKEN` directly and skip the session request.

## How do I call `/api/graphql` with the token?

```bash
TOKEN=$(curl -s -X POST https://shop.example.com/api/v1/sessions | jq -r .accessToken)

curl -s -X POST https://shop.example.com/api/graphql \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"query":"query($id: ID!){ product(id: $id){ id name price } }","variables":{"id":"25518447M"}}'
```

Use the same [site and locale](./README-GRAPHQL.md#site-and-locale) on each request. The token doesn't select the site. The access token alone authenticates the request. Bearer requests don't track the basket, so pass `basketId` to the operations that take one. For details, see [README-GRAPHQL.md](./README-GRAPHQL.md#who-is-the-caller).

From a native or JavaScript client, send the same request:

```ts
const response = await fetch(`${origin}/api/graphql`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ query, variables }),
});
// A 200 is not proof of success: also check `errors` in the body.
```

## How do I refresh an expired token?

On `401 token_expired`, refresh through the service that issued the token. With headless sessions, send `POST /api/v1/sessions/refresh` with a JSON body containing `refreshToken`. Replace both stored tokens. Retry safe reads and verify the outcome of writes before replaying them.

## Customer mutations

`registerCustomer` returns no tokens. `updateCustomerPassword` returns new SLAS tokens in `session` to bearer callers. Replace the stored pair with those tokens. Each mutation must be the only root field of its operation. Keep credentials and results out of logs.

## How do I register a customer?

Registration is a GraphQL mutation that returns no tokens. Call it with a guest access token, and then sign in through your identity provider or the optional session API as shown below.

```bash
TOKEN=$(curl -s -X POST https://shop.example.com/api/v1/sessions | jq -r .accessToken)

curl -s -X POST https://shop.example.com/api/graphql \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"query":"mutation($input: RegisterCustomerInput!){ registerCustomer(input: $input){ customer { customerId } } }","variables":{"input":{"email":"jane@example.com","password":"…","firstName":"Jane","lastName":"Doe"}}}'

curl -s -X POST https://shop.example.com/api/v1/sessions/login \
  -H 'content-type: application/json' \
  -d '{"email":"jane@example.com","password":"…"}'
```

### How do I keep the guest basket after a sign-in outside this API?

If the app signs in with SLAS directly (for example social login), call the `transferBasket` mutation with the registered access token. SLAS must have issued that token for the guest's `usid`. The mutation merges the guest basket into the customer's basket, reprices it, and returns it; the result is `null` when neither shopper had a basket. A guest token gets `REGISTERED_SESSION_REQUIRED`. Pass `merge: false` to get a `CONFLICT` error when both shoppers have a basket, or add `overrideExisting: true` to delete the customer's basket and keep the guest's. `overrideExisting: true` with `merge: true` is rejected with `BAD_USER_INPUT`. A token SLAS did not issue for a registered shopper gets `FORBIDDEN`. A repricing failure returns `BASKET_QUALIFICATION_UNAVAILABLE` with the transferred `basketId` in `extensions`; read it with `basket(basketId:)`. A bearer session tracks no basket, so a bearer client keeps the `basketId` from the result, or from `extensions` after a repricing failure, and passes it to later calls. `addToCart` without a `basketId` creates a new basket. The server logs a guest denial and every `overrideExisting: true` transfer as a `[GraphQL] Basket audit` warning (role as actor, no identifiers beyond the transferred `basketId`).

```bash
curl -s -X POST https://shop.example.com/api/graphql \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $REGISTERED_TOKEN" \
  -d '{"query":"mutation { transferBasket { basketId orderTotal } }"}'
```

## What do the errors mean?

| Response | Meaning | Client action |
|---|---|---|
| `/api/graphql` `401 {"error":"authentication_required"}` | No bearer token, and either no session cookie exists or cookie sessions are off (`security.graphql.allowCookieSessions`) | Send `Authorization: Bearer <access token>` |
| `/api/graphql` `401 {"error":"invalid_token"}` | Malformed token or missing required claims | Start a guest session or sign in |
| `/api/graphql` `401 {"error":"token_expired"}` | Access token expired | Refresh, then retry |
| `/api/graphql` `401` with `extensions.code` `UNAUTHENTICATED` and `retryable: true` | Cookie-session recovery (browsers only) | Resend the request |
| `/api/graphql` `503 {"error":"service_unavailable"}` | The request's first SCAPI response reported maintenance | Retry later with backoff |

An unauthenticated `OPTIONS` preflight to `/api/graphql` passes through to the CORS handling and executes no operation.
