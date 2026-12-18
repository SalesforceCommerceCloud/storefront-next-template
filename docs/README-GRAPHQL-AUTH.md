# Headless Session API

A mobile app or other client without a cookie jar gets SLAS tokens, and then calls [`/api/graphql`](./README-GRAPHQL.md#who-is-the-caller) in bearer mode. Browsers continue to use the cookie session.

The deployment that serves the HTTP transport mints and refreshes SLAS tokens as JSON. This deployment is either a BFF-only deployment or a storefront with the HTTP transport turned on. See [README-GRAPHQL-DEPLOYMENT.md](./README-GRAPHQL-DEPLOYMENT.md). It uses the same SLAS client configuration as the browser flow. The client stores the tokens, sends the access token as `Authorization: Bearer <accessToken>`, and calls refresh when the access token expires. Token values are the SLAS tokens, without extra wrapping.

## Why a separate authentication flow?

Browsers hold the session in an httpOnly cookie that the server manages. A headless client has no cookie jar, so it holds explicit SLAS tokens. The server mints and refreshes them as JSON through dedicated REST routes under `/api/v1/sessions`. It doesn't use GraphQL for this:

- **Status codes drive clients.** Refresh interceptors and retry logic depend on HTTP statuses such as `401`. A GraphQL `200` response with `errors` doesn't provide one.
- **A token response has no graph.** A selection set has nothing to choose.
- **Fixed routes are easier to operate.** You can log, rate-limit, and filter each route separately with a WAF. You can't do this for operations inside one `/api/graphql` POST.
- **Credentials stay out of GraphQL bodies.** Generic logging middleware can capture a GraphQL body. Every session route is `POST`, so credentials also don't appear in a URL.

`/api/graphql` accepts the bearer token and answers `401 {"error":"token_expired"}` for an expired token. The client refreshes the token.

Two documented exceptions use GraphQL. `registerCustomer` is a mutation that returns no tokens. `updateCustomerPassword` returns new SLAS tokens in `session` to bearer callers, who replace the stored pair with them. Each must be the only root field of its operation. Don't log the result of either call.

| Caller | Flow |
|---|---|
| Browser page | Cookie session. No token handling |
| Loader or action on the server | In-process `execute` with the page's own request context. No HTTP call or token handling is involved. See [README-GRAPHQL.md](./README-GRAPHQL.md#who-is-the-caller) |
| Mobile app or other headless client | `/api/v1/sessions` for tokens, then `/api/graphql` with `Authorization: Bearer` |

The examples use `https://shop.example.com` and `jq`.

## Reference

All routes are `POST` with a JSON body. Every response has the header `Cache-Control: no-store`.

The API is cookie-free. The server ignores the `Cookie` request header, and no response carries `Set-Cookie`, including errors and preflights. One guard (`src/extensions/graphql-transport-http/lib/graphql-guard.server.ts`) enforces this for every route here and rejects browser requests. You can't configure this behavior.

| Request | Answer |
|---|---|
| Has an `Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest` or `Sec-Fetch-User` header (including a CORS preflight) | `403 NOT_AUTHORIZED` |
| `POST` with a non-JSON `Content-Type` (JSON is `application/json` or `application/*+json`). A request without a `Content-Type` is accepted | `415 INVALID_INPUT` |
| Has a `Cookie` header only | Served; the header is ignored |

Each route is served at one path for all sites, outside the `url.prefix` of page routes. Without a site hint, the server mints the token for the default site. To mint the token for another site, send `?site=<site id or alias>` (or `X-Site-Id`), as in the guest session example. Send the same site and locale on every call of one session, including `/api/graphql`. The request selects the site, not the token. For details and caveats, see [Site and locale](./README-GRAPHQL.md#site-and-locale).

| Route | Body in | Body out |
|---|---|---|
| `/api/v1/sessions` | none | token shape |
| `/api/v1/sessions/login` | `{ email, password, guestAccessToken? }` | token shape, plus `basketId` when `guestAccessToken` was sent |
| `/api/v1/sessions/refresh` | `{ refreshToken }` | token shape |
| `/api/v1/sessions/logout` | `{ accessToken, refreshToken }` | `204` |
| `/api/v1/sessions/otp/request` | `{ email }`, `Authorization: Bearer <access token>` | `202` |
| `/api/v1/sessions/otp/verify` | `{ email, code }`, `Authorization: Bearer <access token>` | `{ "verified": true }` (confirms email ownership; no session) |
| `/api/v1/sessions/passwordless/authorize` | `{ userid, guestAccessToken? }` | `202` |
| `/api/v1/sessions/passwordless/token` | `{ code, userid, mergeGuestBasket? }` (same `userid` as `authorize`) | token shape, plus `basketId` when `mergeGuestBasket` is `true` |

Token shape: `{ accessToken, refreshToken, idToken, expiresIn, refreshTokenExpiresIn, usid, customerId }`. `expiresIn` and `refreshTokenExpiresIn` are seconds.

Errors have the shape `{ "error": { "code", "message" } }`. A missing field returns `400 REQUIRED_FIELD`, and any other HTTP method returns `405`.

## How do I start a guest session?

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions
```

```json
{ "accessToken": "eyJ…", "refreshToken": "…", "idToken": "…", "expiresIn": 1800, "refreshTokenExpiresIn": 2592000, "usid": "…", "customerId": "…" }
```

For a site other than the default, specify the site, and use the same hint on the `/api/graphql` calls that follow:

```bash
curl -s -X POST 'https://shop.example.com/api/v1/sessions?site=RefArch&lng=en-US'
```

## How do I call `/api/graphql` with the token?

```bash
TOKEN=$(curl -s -X POST https://shop.example.com/api/v1/sessions | jq -r .accessToken)

curl -s -X POST https://shop.example.com/api/graphql \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"query":"query($id: ID!){ product(id: $id){ id name price } }","variables":{"id":"25518447M"}}'
```

For any site other than the default, add the same `?site=` and `&lng=` to the URL. The token doesn't select the site. The access token alone authenticates the request. Bearer requests don't track the basket, so pass `basketId` to the operations that take one. For details, see [README-GRAPHQL.md](./README-GRAPHQL.md#who-is-the-caller).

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

## How do I sign in?

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/login \
  -H 'content-type: application/json' \
  -d '{"email":"jane@example.com","password":"…"}'
```

The response has the same token shape, with the customer's `customerId`. Without `guestAccessToken`, a login doesn't reuse the USID of an earlier session.

### How do I keep the guest basket?

Send the guest session's access token as `guestAccessToken`. The server checks the token with SCAPI, signs in as that guest session, and merges the guest basket into the customer's basket. The response adds `basketId`, which is `null` when neither session had a basket. Pass `basketId` to later basket operations. Without `guestAccessToken`, nothing is merged and the response has no `basketId`.

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/login \
  -H 'content-type: application/json' \
  -d '{"email":"jane@example.com","password":"…","guestAccessToken":"<guest accessToken>"}'
```

| Status | Cause |
|---|---|
| `400 INVALID_INPUT` | Not a guest access token (malformed, or a registered token) |
| `401 NOT_AUTHENTICATED` | Expired (refresh the token and retry) or refused by SCAPI |

If the merge fails, the request fails and returns no tokens. Repeat the call to `/login`. After a failed `passwordless/token` call, start again from `authorize`.

A repricing failure after the transfer returns `503 BASKET_QUALIFICATION_UNAVAILABLE`.

### How do I keep the guest basket after a sign-in outside this API?

If the app signs in with SLAS directly (for example social login), call the `transferBasket` mutation with the registered access token. SLAS must have issued that token for the guest's `usid`. The mutation merges the guest basket into the customer's basket, reprices it, and returns it; the result is `null` when neither shopper had a basket. A guest token gets `REGISTERED_SESSION_REQUIRED`. Pass `merge: false` to get a `CONFLICT` error when both shoppers have a basket, or add `overrideExisting: true` to delete the customer's basket and keep the guest's. `overrideExisting: true` with `merge: true` is rejected with `BAD_USER_INPUT`. A token SLAS did not issue for a registered shopper gets `FORBIDDEN`. A repricing failure returns `BASKET_QUALIFICATION_UNAVAILABLE` with the transferred `basketId` in `extensions`; read it with `basket(basketId:)`. A bearer session tracks no basket, so a bearer client keeps the `basketId` from the result, or from `extensions` after a repricing failure, and passes it to later calls. `addToCart` without a `basketId` creates a new basket. The server logs a guest denial and every `overrideExisting: true` transfer as a `[GraphQL] Basket audit` warning (role as actor, no identifiers beyond the transferred `basketId`).

```bash
curl -s -X POST https://shop.example.com/api/graphql \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $REGISTERED_TOKEN" \
  -d '{"query":"mutation { transferBasket { basketId orderTotal } }"}'
```

## How do I register a customer?

Registration is a GraphQL mutation that returns no tokens. Call it with a guest access token, and then sign in through `/login`.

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

## How do I sign in without a password?

Passwordless login sends a code to the customer and then exchanges the code for a session.

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/passwordless/authorize \
  -H 'content-type: application/json' -d '{"userid":"jane@example.com"}'        # 202

curl -s -X POST https://shop.example.com/api/v1/sessions/passwordless/token \
  -H 'content-type: application/json' -d '{"code":"123456","userid":"jane@example.com"}'   # token shape
```

To keep the guest basket, send `guestAccessToken` to `authorize` and `"mergeGuestBasket":true` to `token`. The `token` route then adds `basketId`, as `/login` does.

## How do I verify an email address?

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/otp/request \
  -H 'authorization: Bearer <access token>' \
  -H 'content-type: application/json' -d '{"email":"jane@example.com"}'          # 202

curl -s -X POST https://shop.example.com/api/v1/sessions/otp/verify \
  -H 'authorization: Bearer <access token>' \
  -H 'content-type: application/json' -d '{"email":"jane@example.com","code":"123456"}'   # {"verified":true}
```

Both one-time password (OTP) routes need the shopper's access token because SLAS uses it to authorize the OTP endpoints. Without a valid, unexpired bearer token, the routes return `401 NOT_AUTHENTICATED` and send nothing to SLAS. Verification confirms ownership only and creates no session. To create a session, use login or passwordless login.

## How do I refresh an expired token?

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/refresh \
  -H 'content-type: application/json' \
  -d '{"refreshToken":"…"}'
```

1. Refresh the token when any API call returns `401 token_expired`, or shortly before `expiresIn` elapses.
2. Replace both stored tokens, because SLAS rotates the refresh token on every refresh.
3. Retry safe reads with the new access token. Don't replay writes blindly. First, find out whether they ran.

The server has no session store or refresh lock. Run one refresh at a time so that parallel `401` responses share its result:

```ts
let inflight: Promise<Tokens> | undefined;

function refreshTokens(): Promise<Tokens> {
    inflight ??= (async () => {
        const response = await fetch(`${origin}/api/v1/sessions/refresh`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ refreshToken: store.refreshToken }),
        });
        if (response.status === 401) {
            store.clear(); // refresh token is dead: start a guest session or sign in
            throw new SessionEndedError();
        }
        if (!response.ok) throw new Error(`refresh failed: ${response.status}`); // keep the session, retry with backoff
        const tokens: Tokens = await response.json();
        store.save(tokens); // replaces the rotated refresh token
        return tokens;
    })().finally(() => {
        inflight = undefined;
    });
    return inflight;
}
```

## How do I sign out?

```bash
curl -s -X POST https://shop.example.com/api/v1/sessions/logout \
  -H 'content-type: application/json' \
  -d '{"accessToken":"…","refreshToken":"…"}'                                    # 204
```

This call revokes the token pair at SLAS. Then discard the stored tokens.

## What do the errors mean?

| Response | Meaning | Client action |
|---|---|---|
| `/api/graphql` `401 {"error":"authentication_required"}` | No bearer token, and either no session cookie exists or cookie sessions are off (`security.graphql.allowCookieSessions`) | Send `Authorization: Bearer <access token>` |
| `/api/graphql` `401 {"error":"invalid_token"}` | Malformed token or missing required claims | Start a guest session or sign in |
| `/api/graphql` `401 {"error":"token_expired"}` | Access token expired | Refresh, then retry |
| `/api/graphql` `401` with `extensions.code` `UNAUTHENTICATED` and `retryable: true` | Cookie-session recovery (browsers only) | Resend the request |
| `/api/graphql` `503 {"error":"service_unavailable"}` | The request's first SCAPI response reported maintenance | Retry later with backoff |
| `/api/v1/sessions` `403 NOT_AUTHORIZED` | The request carries `Origin` or `Sec-Fetch-Site`/`-Dest`/`-User`, so it comes from a browser | Call from a server or native client, not a browser |
| `/api/v1/sessions` `415 INVALID_INPUT` | `POST` with a non-JSON `Content-Type` | Send `Content-Type: application/json` |
| Refresh `401 NOT_AUTHENTICATED` | SLAS rejected the refresh token (`400` or `401`: expired, revoked, unknown) | Drop the session; start a guest session or sign in |
| Refresh `429 RATE_LIMITED` | SLAS throttles refresh attempts | Keep the session; retry later with backoff |
| `400 INVALID_INPUT` (`The request was rejected`) | SLAS answered `400` | Fix the input |
| `/otp/request`, `/passwordless/authorize` `401 NOT_AUTHENTICATED` although the credentials are valid | SLAS answers `401` `no sender email defined` when the tenant has no sender email for the SLAS client's emails (`mode: 'email'`) | Configure the sender email for the SLAS client |
| Login `409 CONFLICT` | SLAS allows one login per user within a short window, and answers `409` (not `429`) to repeated logins (`… has already performed a login operation for user id … in the last N seconds`). [SLAS documents 3 seconds](https://developer.salesforce.com/docs/commerce/commerce-api/guide/slas-trusted-system.html) | Wait for the number of seconds in the message (3 at most), then retry |
| `401 NOT_AUTHENTICATED` on a wrong OTP or passwordless code | SLAS answers `401` (`Invalid OTP or token` for OTP), not `400` | Request a new code |
| `401`/`404` from SLAS (login, passwordless, OTP) | Wrong credentials or code, unknown user | Passed through with the matching code (`NOT_AUTHENTICATED`, `NOT_FOUND`) |
| `/otp/request`, `/otp/verify` `401 NOT_AUTHENTICATED` | The `Authorization: Bearer` header is missing, malformed, or expired, or SLAS rejected the token. SLAS rejects guest tokens and answers `Invalid Shopper JWT` | Send the shopper's access token; refresh it if it expired |
| `/otp/request` `500 OPERATION_FAILED` (`callbackUri is required when mode is "callback"`) | `features.otpRequest` is in `callback` mode (the default) without a `callbackUri` | Set `features.otpRequest.callbackUri`, or `mode: 'email'` |
| `/api/v1/sessions` `503 SERVICE_UNAVAILABLE` | The request's first SCAPI response reported maintenance | Keep the session; retry later with backoff |
| `/login` or `passwordless/token` `503 BASKET_QUALIFICATION_UNAVAILABLE` | The guest basket was merged but could not be repriced; no tokens returned | Repeat `/login`, or restart from `passwordless/authorize` |
| `5xx` | SLAS or network failure | Keep the session; retry with bounded backoff |
| `400 REQUIRED_FIELD` | Missing body field | Fix the request |

An unauthenticated `OPTIONS` preflight to `/api/graphql` passes through to the CORS handling and executes no operation.

## How is it configured?

The routes use the storefront's SLAS configuration. Headless clients don't need to know which mode is active.

| Config | Source | Notes |
|---|---|---|
| `commerce.api.clientId` | `PUBLIC__app__commerce__api__clientId` | Same client ID as browser traffic |
| `commerce.api.privateKeyEnabled` | `PUBLIC__app__commerce__api__privateKeyEnabled` (default `false`) | `true`: private client. `false`: public client |
| SLAS client secret | `COMMERCE_API_SLAS_SECRET` (server env only) | Needed when `privateKeyEnabled` is `true`. Doesn't leave the server |

## How should the client store tokens?

The client holds live SLAS credentials that aren't bound to this storefront, so a stolen token can be replayed wherever SLAS accepts it.

- Keep `accessToken` and `refreshToken` in platform secure storage (iOS Keychain, Android Keystore) and exclude them from backups.
- Don't log the tokens or put them in URLs, analytics, or crash reports. Use HTTPS only.
- Clear the stored pair on logout and on refresh `401 NOT_AUTHENTICATED`. Keep it after a server or network failure so that a bounded retry works.

## What is not covered?

- **Social or federated login.** This login relies on a browser redirect flow that stores its result in the cookie session. No native token handoff exists.
- **Browser clients.** The routes refuse browser clients with `403` ([Reference](#reference)). Browsers use the cookie session on `/api/graphql`.
- **CSRF.** These routes aren't exposed to cross-site request forgery. No ambient credential (cookie) is read or written, the guard refuses browser requests, and a `POST` with a non-JSON `Content-Type` is refused (`415`).
- **Logging.** Server logs for these routes contain only the status. They don't contain request values or the upstream URL (SLAS logout carries the refresh token in its query string). The server logs the outcome of every SLAS step and every denied request as a `[GraphQL] Auth audit` warning. The SLAS steps are guest session, `login`, `refresh`, `logout`, `passwordless/authorize`, `passwordless/token`, `otp/request`, and `otp/verify`. The denied requests are browser requests, unusable or rejected `guestAccessToken`, and missing or malformed Bearer. Each entry contains a role as actor (the entry doesn't include an identifier), the action, the target, the outcome, and, on failure, the upstream status, plus the request's correlation ID and client IP from the logger. Expired tokens aren't audited.
