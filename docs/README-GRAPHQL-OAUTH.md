# OAuth 2.1 for Apps and Agents

How a native app (iOS, Android) or an agent (ChatGPT, Claude) signs a shopper in through the storefront's own login page and gets SLAS tokens, without handling the shopper's credentials. The storefront is the authorization server in front of SLAS; the app does authorization code + PKCE (S256) and calls [`/api/graphql`](./README-GRAPHQL.md#who-is-the-caller) with the access token. Sign-in without a browser (a form in your own UI) is the [headless session API](./README-GRAPHQL-AUTH.md).

## Endpoints

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/oauth/guest-context` | Verify a guest token and prepare the bound basket handoff |
| `GET/POST /api/v1/oauth/bootstrap` | Transfer protected guest context from the browser fragment into an attempt cookie |
| `GET /api/v1/oauth/authorize` | Starts the flow in a system browser session. Sends the shopper to the login page |
| `POST /api/v1/oauth/token` | `authorization_code` (with the PKCE verifier) and `refresh_token` grants. Form-encoded, public client, no secret |
| `POST /api/v1/oauth/revoke` | Revokes a refresh token (ends the session) |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata |

All are served at one path for all sites (default site and locale). Responses are `no-store`; browsers and cookies are refused on `token` and `revoke`. Every authorization response carries `iss` (RFC 9207).

Rate-limit `POST /api/v1/oauth/guest-context` at the CDN or WAF: each request verifies a supplied token with Commerce. Choose a per-client or per-IP limit appropriate for your traffic and shared networks.

## How is it configured?

In `config.server.ts` (protected path: an environment variable fails startup):

```ts
security: {
    oauth: {
        enabled: true,
        schemePrefixes: ['com.acme'], // optional: default is the reversed storefront host
        clients: [
            { clientId: 'acme-ios', name: 'Acme', redirectUris: ['com.acme.app://oauth/callback'] },
            { clientId: 'acme-desktop', name: 'Acme CLI', allowLoopback: true,
              redirectUris: ['http://127.0.0.1/callback'] },
            { clientId: 'chatgpt', name: 'ChatGPT', kind: 'agent',
              redirectUris: ['https://chatgpt.com/connector/oauth/{callback_id}'] },
        ],
        cimd: { enabled: true }, // optional: agents identify with an HTTPS URL they host
    },
},
```

`redirect_uri` must match a registered one exactly, with two exceptions: an `app` client's `http://127.0.0.1/…` (or `[::1]`, `localhost`) accepts any port; an `agent` client may register one `{callback_id}` path segment on `https`.

Which redirect URIs a client may register:

| Form | Rule |
|---|---|
| `https://…` | Always. Prefer a claimed universal/app link: no other app can intercept it. |
| Custom scheme | Must equal a `schemePrefixes` entry or extend it with a dot (`com.acme` allows `com.acme.app`). Default prefix: the storefront host reversed (`shop.acme.com` gives `com.acme.shop`). Set it explicitly in production. Other schemes are dropped at startup. |
| `http://127.0.0.1`, `[::1]`, `localhost` | Only for a client with `allowLoopback: true` (desktop, CLI). Always on for `agent` clients. |

Namespacing stops generic schemes, not hijacking: another app can still register yours, which PKCE and the exact match contain. Options are typed in `src/types/config.ts` (`security.oauth`).

### Native mobile callback configuration

In production, the storefront login page and token endpoint use HTTPS, for example `https://shop.acme.com`. A custom callback such as `com.acme.app://oauth/callback` is an app address: the device routes it to the app registered for that scheme; it does not contact a server at `com.acme.app`. After receiving the authorization code, the app exchanges it and its PKCE verifier with the BFF over HTTPS. See [Apple's authentication-session guidance](https://developer.apple.com/documentation/authenticationservices/authenticating-a-user-through-a-web-service) and [RFC 8252](https://datatracker.ietf.org/doc/html/rfc8252).

The mobile sample uses a custom-scheme callback. Keep these values consistent; `schemePrefixes` permits a scheme but does not register a callback by itself:

| Setting | Merchant example |
|---|---|
| BFF `security.oauth.schemePrefixes` | `['com.acme']` |
| BFF client `clientId` / app `SFNEXT_OAUTH_CLIENT_ID` | `acme-ios` |
| BFF client `redirectUris` / app `SFNEXT_OAUTH_REDIRECT_URI` | `com.acme.app://oauth/callback` |
| App `SFNEXT_URL` | `https://shop.acme.com` |

Set `SFNEXT_AUTH=OAUTH` in the mobile build. In the mobile repository, replace `sfcc` with `com.acme.app` in `app.json` (`expo.scheme`), `ios/MarketStreet/Info.plist` (`CFBundleURLSchemes`) and `android/app/src/main/AndroidManifest.xml`. The Android callback intent-filter must contain `VIEW`, `DEFAULT`, `BROWSABLE` and `<data android:scheme="com.acme.app" android:host="oauth" android:path="/callback"/>` on an enabled, exported activity without a permission restriction. Keep unrelated deep links and browser-discovery declarations. Rebuild both native apps after registration changes; restarting Metro alone does not update native registrations.

For local development only, explicitly register `sfcc://oauth/callback`, `schemePrefixes: ['sfcc']` and the sample client `marketstreet-react-native`, then run the BFF with `pnpm dev`. The BFF accepts `sfcc` only in a Vite development build with explicit registration; standard production bundles reject it even if runtime `NODE_ENV` is changed. This identifies a development build, not a local host.

Mobile release validation rejects `sfcc` in the callback, Expo scheme list or either native registration and requires HTTPS `SFNEXT_URL`. It runs for Expo production configuration, EAS preview/production, local Xcode non-Debug builds and Gradle release tasks, including native builds with no `NODE_ENV` or EAS profile. These OAuth-specific restrictions apply when `SFNEXT_AUTH=OAUTH`. Native-authentication builds do not require OAuth callback configuration. Configure the merchant callback before making a release build. The mobile `README.md` and `doc/authentication.md` describe running the app and local Android routing.

Set `SFNEXT_OAUTH_CODE_SECRET` to a strong, randomly generated secret (at least 32 bytes of entropy), stored in the deployment's secret manager and shared by every BFF instance for the same deployment. It protects the short-lived wrapper that binds a SLAS authorization code to its original client, redirect URI and PKCE challenge. When unset, a private SLAS client's `COMMERCE_API_SLAS_SECRET` is used; a public SLAS client requires `SFNEXT_OAUTH_CODE_SECRET`. Rotating the secret invalidates in-flight authorization codes. Never put it in the mobile app or commit it to source control.

## How does an app sign in?

1. Generate a verifier and its S256 challenge. Without a guest basket, open `authorize?response_type=code&client_id=…&redirect_uri=…&code_challenge=…&code_challenge_method=S256&state=…` in `ASWebAuthenticationSession` (`prefersEphemeralWebBrowserSession = true`) on iOS, or a Custom Tab on Android.
2. The shopper signs in on the storefront login page. The app receives `redirect_uri?code=…&state=…&iss=…`. Before token exchange, require the active transaction, exact callback target, expected state and expected issuer; reject malformed, missing, duplicate or conflicting response parameters.
3. `POST /token` with `grant_type=authorization_code`, `client_id`, `code`, `code_verifier`, `redirect_uri`. The response is `access_token`, `refresh_token`, `expires_in`, `id_token`, `usid`, `customer_id`.
4. Send `Authorization: Bearer <access_token>`. Refresh with `grant_type=refresh_token` and persist the returned refresh token. [SLAS refresh-token reuse](https://developer.salesforce.com/docs/commerce/commerce-api/guide/slas-session-bridge-overview.html) depends on the BFF's SLAS client type: public-client tokens allow one redemption, while private-client tokens may be reused. A successful refresh does not universally invalidate the previous token.

OAuth signup uses the standard storefront registration flow, which signs the newly registered shopper into the browser session.

Keep the verifier and state in memory for one active sign-in attempt. Cancellation shows no success message; rejection or exchange failure leaves the guest session intact. Do not resume an attempt after app termination: return to sign-in and start a fresh transaction. A custom scheme does not prove which app received a callback.

To carry a guest basket through password sign-in, POST the guest access token and the same authorization parameters to `/api/v1/oauth/guest-context`. The BFF verifies the guest token with Commerce and returns a protected `guest_context`. Open `/api/v1/oauth/bootstrap` with the authorization parameters and the context in the URL fragment. Its script removes the fragment and posts the context to establish an attempt-scoped cookie before authorization; never log the context or send the guest token in a URL. On successful code redemption the BFF runs the merchant-owned merge and returns `basket_id` and `basket_merge_status` (`merged`, `empty`, or `failed`). A failed merge preserves the authenticated tokens; report basket unavailability and resolve the active basket again before edits. Without guest context, no merge is requested. The flow does not merge a wishlist.

Token-only sign-in methods do not merge a guest basket. When guest continuity was requested, their token response reports `basket_merge_status: 'failed'` while preserving sign-in.

The minimal BFF does not include a storefront login page and keeps OAuth disabled even if its base configuration enables it. Use a full storefront deployment for OAuth sign-in; standalone login hosting is deferred. Protected context is a sensitive capability; expiry, deployment logging, browser exposure and cross-instance replay controls require deployment validation. An error reaches the app as `?error=…&state=…&iss=…`; an unknown client or redirect URI shows an error page and never redirects.

## Which sign-in methods work?

The mobile callback hardening covers password sign-in through the system browser with authorization code and PKCE only. Social login, passwordless, passkeys and other methods require separate review; their existing availability does not mean this work verified them.

| Method | Needs |
|---|---|
| Password, social login | A configured OAuth code secret or private SLAS client secret; SLAS issues the code and the BFF binds it to the original app request |
| Passwordless OTP, magic link, passkey | A private SLAS client (`COMMERCE_API_SLAS_SECRET`): these end in tokens, not a code, so the storefront seals the refresh token into a short-lived code (`fallbackCodeTtlSeconds`, default 60 s, max 300) |

Without the secret those methods are not offered for an app request. The sealed code is bound to client, redirect URI and challenge, opens only with a key derived from the secret, and is refused on a second use on the same instance; it is not strictly single-use across instances. This distributed replay issue remains unresolved and is outside the password-flow hardening scope. A magic link only completes the request when its URL carries the `returnUrl`.

## How do agents connect?

An `agent` client adds: `offline_access` is accepted and ignored (SLAS always issues a refresh token). The login page doubles as the consent screen: it names the agent and the host that receives the sign-in and says it will act as the shopper.

With `cimd.enabled`, an agent may use an HTTPS URL as `client_id`. The storefront fetches that document only from `cimd.allowedHosts` (default `chatgpt.com`, `claude.ai`, and their subdomains), over HTTPS, without following redirects, with a 3 s timeout and an 8 KB cap, refusing hosts that resolve to private addresses; the document's `client_id` must equal its URL, it must be a public client, and results are cached per instance for five minutes. A registry entry always wins over a document.

## What is not covered?

- **Rate limiting.** `token`, `revoke` and the login attempts have none built in. Limit them at your CDN or WAF.
- **No-JS form posts.** The default CSP `form-action 'self'` blocks a browser redirecting a plain form post to an app's custom scheme. The login page submits with JavaScript, which is not blocked; with scripting off, sign-in cannot return to the app.
- **Remote MCP and token audience.** No MCP endpoint, protected-resource metadata or `resource` (RFC 8707) handling yet; the access token is the shopper's SLAS token, not bound to any audience.
- **DCR and DPoP** are not implemented. Clients are registered in config or identified by a metadata document.

Password-reset emails use the configured SLAS callback and do not currently preserve the pending app authorization request. After completing a reset from an email, restart sign-in in the app.
