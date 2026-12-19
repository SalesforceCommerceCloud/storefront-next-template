# Trusted Agent on Behalf (TAOB)

Trusted agent on behalf (TAOB) lets a customer service associate, the trusted agent, sign in to the storefront as a registered shopper, after the associate authenticates with Account Manager. The associate then shops, edits the cart, and checks out on the shopper's behalf. The associate doesn't enter shopper credentials into the storefront. This guide covers how to set up TAOB, how the sign-in flow works, and how to fix common problems.

## How It Works

The associate opens `/login/agent`, enters the shopper's login ID, and signs in with their own Account Manager account in a sign-in window. SLAS issues the shopper session only after that sign-in succeeds.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#e7f6d5', 'primaryTextColor': '#000', 'edgeLabelBackground': '#fff', 'lineColor': '#6f7681', 'nodeBorder': '#6f7681'}}}%%
sequenceDiagram
    participant A as Associate browser
    participant S as Storefront
    participant L as SLAS
    participant M as Account Manager
    A->>S: GET /login/agent
    S-->>A: Entry form with a sealed nonce
    A->>S: POST shopper login ID (Turnstile token when enabled)
    S-->>A: 303 to /login/agent/authorize (attempt is now pending)
    A->>S: GET /login/agent/authorize
    S->>L: Start authorization for the shopper login
    L-->>S: Account Manager URL
    S-->>A: Redirect to Account Manager (sign-in window)
    A->>M: Associate signs in
    M-->>A: Redirect to /login/agent/callback?code=...
    A->>S: GET /login/agent/callback
    S->>L: Exchange code for the shopper session
    S-->>A: 303 to /login/agent/complete, then to the return URL
```

| Route | Purpose |
|---|---|
| `/login/agent` | Entry form. Also handles renew, switch, and end. |
| `/login/agent/authorize` | Starts authorization with SLAS and redirects to the Account Manager URL that SLAS returns. |
| `/login/agent/callback` | Receives the authorization code and exchanges it for the shopper session. |
| `/login/agent/complete` | Reports the outcome to the sign-in window's opener, or redirects when no sign-in window was used. |

An attempt must finish within 5 minutes of the form loading.

## Setup

1. **Create a SLAS client** that is public and has the `sfcc.ta_ext_on_behalf_of` scope. Use it only for trusted agent, not as the storefront's shopper client.
2. **Register the callback URL** on that client. It must include the site and locale prefix the storefront adds to `callbackUri`, or SLAS rejects the redirect:

   ```text
   https://<storefront-host>/<site>/<locale>/login/agent/callback
   ```

   For example, `https://shop.example.com/global/en-GB/login/agent/callback`. Register one URL per site and locale you want associates to use. The callback must use HTTPS (plain HTTP only on `localhost`), be on the storefront's public origin, and carry no query string or fragment.
3. **Generate the cookie key ring** and set it as the server-only `TAOB_COOKIE_KEYS` environment variable. Don't prefix it with `PUBLIC__`. The command prints a JSON array with one new key. Paste the output as the variable's value.

   ```bash
   node -e "console.log(JSON.stringify([{id: '2026-12', key: require('crypto').randomBytes(32).toString('base64url')}]))"
   ```

   The ring holds 1 to 5 entries. Each `key` is a 32-byte value encoded as base64url (43 characters). The first entry seals new cookies. Every entry can open existing ones. For rotation, see [Trusted agent cookie keys](./README-AUTH.md#trusted-agent-cookie-keys).
4. **Configure `features.trustedAgent`** in `config.server.ts`:

   | Key | Default | Purpose |
   |---|---|---|
   | `enabled` | `false` | Master switch. When `false`, every `/login/agent` route returns 404. |
   | `clientId` | `''` | The dedicated SLAS client from step 1. |
   | `callbackUri` | `/login/agent/callback` | Path the storefront sends to SLAS as the redirect URI, after adding the site and locale prefix. An absolute URL is sent unchanged and must be on the storefront's public origin. |
   | `turnstile.enabled` | `true` | Challenge each new login before it reaches SLAS. Applies only when `security.turnstile` is on. In that case, the storefront domain needs Turnstile site and secret keys, or every new login is rejected. See [Bot Protection](#bot-protection). |

   Each key can also be set with a `PUBLIC__app__features__trustedAgent__<key>` environment variable. For example, to configure everything from the environment:

   ```bash
   TAOB_COOKIE_KEYS='[{"id":"2026-12","key":"<43-character base64url key>"}]'
   PUBLIC__app__features__trustedAgent__enabled=true
   PUBLIC__app__features__trustedAgent__clientId=<slas-client-id>
   ```
5. **Add the Account Manager host to `form-action`.** The `trusted-agent` CSP contributor adds the SLAS origin when the feature is on. The Account Manager host differs per environment, so you add it yourself. Without it, the sign-in window stays on `about:blank`. See [Extending CSP for a new origin](./README-SECURITY-HEADERS.md#extending-csp-for-a-new-origin).

## Verify the Setup

Open `https://<storefront-host>/<site>/<locale>/login/agent`. The login ID form means the feature is on and the key ring loads. A 404 means `enabled` is `false`. A server error that names `TAOB_COOKIE_KEYS` means the key ring is missing or malformed. While the feature is on, that error, or "Trusted agent is not configured" for an empty `clientId`, fails every storefront page, not just `/login/agent`. To confirm the Account Manager and callback settings, run a full sign-in with a test shopper.

## Associate Flow

The entry form changes with the state of the session:

| State | What the associate sees | Next step |
|---|---|---|
| None | Login ID field and **Continue**. | Enter the shopper's login ID and continue. |
| Pending | A message that authorization is in progress, with the form read-only. | Finish signing in to Account Manager in the sign-in window, or select **End agent mode** to cancel the attempt. |
| Active | The assisted-shopping banner with **End agent mode**. | Shop as the shopper, or end the session. |
| Renew | The form with the current shopper's login locked. | Sign in again to refresh the same shopper's session. |
| Switch | The login field unlocked. Opened with **Assist a different shopper**. | Enter another shopper's login ID. |
| Failed | "Authorization could not be completed." | Try again. |

Starting, renewing, or ending a session clears the basket in the associate's browser, so no shopper's cart carries over to the next session. A form that was open before a session-state change is rejected, so a stale tab can't submit against a newer session.

If the browser blocks the sign-in window, the sign-in runs in the same window instead.

## Launch from Customer Service Center

A launch link can prefill the shopper's login ID and set where the associate lands after authorization:

```text
https://<storefront-host>/<site>/<locale>/login/agent?loginId=<shopper-login>&returnUrl=/cart
```

- While a session is waiting to renew, the form stays locked to that session's shopper. Select **Assist a different shopper** to use the launch link's login.
- The storefront validates `loginId`, stores it in a short-lived cookie, and redirects to `/login/agent` without it in the URL. It only prefills the form. The associate still confirms and signs in to Account Manager.
- `returnUrl` must be a path on the storefront. Values that point to another origin, or to `/login`, `/logout`, `/action`, or `/resource` routes, fall back to the home page.
- A request with more than one `loginId`, or an invalid one, returns 400.

## Bot Protection

Starting agent mode sends the entered login to SLAS, which could reveal whether a shopper login exists. The entry form therefore requires the same Turnstile challenge as passwordless login before a new login is submitted. Renewing and ending skip it. See [Trusted agent bot protection](./README-AUTH.md#trusted-agent-bot-protection) and the enforcement table in [README-TURNSTILE.md](./README-TURNSTILE.md).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Authorization fails and the form shows "Authorization could not be completed" | The shopper login doesn't exist, or the login isn't a registered shopper. | Check the login ID in Business Manager. |
| SLAS rejects the redirect URI | The registered callback lacks the site and locale prefix, or doesn't match the one the storefront sends. | Register the full URL from [Setup](#setup) step 2 for every site and locale. |
| The sign-in window stays blank | The Account Manager host is missing from `form-action`. | Add it. See [Setup](#setup) step 5. |
| The sign-in window is blocked | The browser blocked `window.open`. | Allow pop-ups for the storefront. Otherwise sign-in runs in the same window. |
| The sign-in window was closed before signing in | The attempt is still pending and locks the form. | The entry page notices the closed sign-in window and reloads itself with `?error=authorization_failed`, which cancels the attempt. Only a same-origin reload with that parameter cancels it, so opening it from an external link does nothing. If the opener tab is gone, select **End agent mode**. |
| `409 Authorization already pending` | A second attempt was submitted while one is pending, for example from another tab. | Finish sign-in in the first attempt's sign-in window, or select **End agent mode** to cancel it, then start again. |
| "Enter a registered shopper's login identifier." | The login ID is empty, is `Guest`, is longer than 512 characters, or contains control characters. | Enter the registered shopper's login. |
| `403 Invalid confirmation` | The form is older than 5 minutes, was opened before a session change, or was posted from another origin. | Reload `/login/agent` and submit again. |
| "We couldn't verify your information" | The Turnstile challenge failed. | Check that Turnstile site and secret keys exist for this domain in [README-TURNSTILE.md](./README-TURNSTILE.md), or set `features.trustedAgent.turnstile.enabled` to `false`. |
| `/login/agent` returns 404 | `features.trustedAgent.enabled` is `false`. | Set it to `true`. |
| Every page fails with "Trusted agent requires a valid TAOB_COOKIE_KEYS key ring" | `TAOB_COOKIE_KEYS` is missing or malformed while the feature is on. | Set it as described in [Setup](#setup) step 3. |
| Every page fails with "Trusted agent is not configured" | The feature is on but `clientId` or `callbackUri` is empty. | Set both, as described in [Setup](#setup) step 4. |
| Every page fails with "Trusted agent callback must use the public storefront origin" | `callbackUri` points to another host, or has a query string or fragment. | Use a path, or an absolute URL on the storefront's public origin. |

## Related Docs

- [README-AUTH.md](./README-AUTH.md): cookie key rotation and the bot-protection settings
- [README-TURNSTILE.md](./README-TURNSTILE.md): Turnstile keys and fail-open behavior
- [README-SECURITY-HEADERS.md](./README-SECURITY-HEADERS.md): CSP defaults and how to extend `form-action`
