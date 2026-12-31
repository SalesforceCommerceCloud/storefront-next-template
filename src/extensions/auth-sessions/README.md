# Headless shopper sessions

Enable `SFDC_EXT_AUTH_SESSIONS` in `src/extensions/config.json` and configure the site’s SLAS client. The extension works without a GraphQL schema or transport. Sessions are off by default in both storefront and `minimal` templates. When migrating from the combined GraphQL HTTP extension, enable sessions explicitly if clients still need these routes.

Select the extension when generating a project. If it was removed, regenerate with sessions selected or restore its files, root middleware and URL exclusions from version control. Installing the folder alone leaves the guard disconnected and session actions return 503.

## Configure SLAS

Set `PUBLIC__app__commerce__api__clientId` to the site's SLAS client ID. For a private client, set `COMMERCE_API_SLAS_SECRET` on the server. Leave the secret unset for a public client. The client application receives SLAS tokens and never needs the secret.

## Site and locale

By default, the session routes are outside the page URL prefix. Select a site with `?site=<id or alias>` or `X-Site-Id` and a locale with `?lng=<id or alias>` or `Accept-Language`. Query parameters take precedence. Without hints, the server uses the default site and its default locale. Send the same hints on every call, including calls to other APIs that use the token. The token does not select the site.

The examples use `https://shop.example.com`.

## Route capabilities

Set `security.sessions.guest` and `security.sessions.credentials` in `config.server.ts`. Guest sessions default to enabled; credential routes default to disabled. Refresh and logout are available if either capability is enabled. A disabled route returns 404. A mobile build using native sign-in needs credentials explicitly enabled; an OAuth build only needs guest sessions for anonymous browsing.

```ts
sessions: { guest: true, credentials: false },
```

## Reference

Use `POST` for every route. Send JSON when a body is required. Every response has the header `Cache-Control: no-store`.

The API is cookie-free. The server ignores the `Cookie` request header, and no response carries `Set-Cookie`, including errors and preflights. One guard (`src/extensions/auth-sessions/lib/session-guard.server.ts`) enforces this for every route here and rejects browser requests. Keep the guard after app configuration and before any middleware that reads cookies.

| Request | Answer |
|---|---|
| Has an `Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest` or `Sec-Fetch-User` header (including a CORS preflight) | `403 NOT_AUTHORIZED` |
| `POST` with a non-JSON `Content-Type` (JSON is `application/json` or `application/*+json`). A request without a `Content-Type` is accepted | `415 INVALID_INPUT` |
| Has a `Cookie` header only | Served; the header is ignored |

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

For another site and locale, include both hints.

```bash
curl -s -X POST 'https://shop.example.com/api/v1/sessions?site=RefArch&lng=en-US'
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

1. Refresh shortly before `expiresIn` elapses or when a service reports an expired access token. A session route can return `401 NOT_AUTHENTICATED` for several reasons. Check which request failed before retrying.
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
| `/api/v1/sessions` `503 SERVICE_UNAVAILABLE` | SCAPI reported maintenance or the session guard did not run | Check the guard installation if the error persists |
| `/login` or `passwordless/token` `503 BASKET_QUALIFICATION_UNAVAILABLE` | The guest basket was merged but could not be repriced; no tokens returned | Repeat `/login`, or restart from `passwordless/authorize` |
| `5xx` | SLAS or network failure | Keep the session; retry with bounded backoff |
| `400 REQUIRED_FIELD` | Missing body field | Fix the request |

## How should the client store tokens?

The client holds live SLAS credentials that aren't bound to this storefront, so a stolen token can be replayed wherever SLAS accepts it.

- Keep `accessToken` and `refreshToken` in platform secure storage (iOS Keychain, Android Keystore) and exclude them from backups.
- Don't log the tokens or put them in URLs, analytics, or crash reports. Use HTTPS only.
- Clear the stored pair on logout and on refresh `401 NOT_AUTHENTICATED`. Keep it after a server or network failure so that a bounded retry works.

## Browser access and logging

Browser clients use the storefront cookie flow. The session guard rejects browser requests and removes cookies from the request and response. Social and federated sign-in use a browser redirect and provide no native token handoff.

Apply rate limits to each route. Keep request bodies, tokens and upstream URLs out of logs. SLAS logout includes the refresh token in the upstream query string. The `auth-audit` logger records SLAS outcomes and guard denials as `Auth audit` warnings.

## Optional GraphQL integration

If a deployment exposes `/api/graphql`, send the access token as `Authorization: Bearer <accessToken>`. On `401 token_expired`, [refresh the token](#how-do-i-refresh-an-expired-token). See `README-GRAPHQL-AUTH.md` in the GraphQL deployment for bearer queries, customer registration and basket transfers.
