# Authentication & Session Management

Authentication is handled on the server. The auth middleware (`auth.server.ts`) manages shopper sessions and cookies on every request; tokens remain server-side. For eligible guest requests, you can enable [Client Context Tokens](./README-CCT.md) in place of guest shopper tokens. Registered shoppers continue using the existing token flow.

## Architecture Overview

Two layers, one source of truth:

1. **Server middleware** (`middlewares/auth.server.ts`): Runs on every request (full page loads _and_ React Router client navigations, which re-invoke the server loaders). It reads auth cookies from the `Cookie` header, validates and refreshes tokens, performs guest login when needed, and writes updated cookies via `Set-Cookie`. It is the only place tokens exist.
2. **React Context** (`providers/auth.tsx`): `AuthProvider` exposes a `PublicSessionData` object (no tokens) to components via the `useAuth()` hook. The root loader extracts this slice with `getPublicSessionData(session)` and passes it straight to the provider.

Per project rules, route modules use only server `loader`/`action` — never `clientLoader`/`clientAction`.

### Token-based request flow

The following flow applies to registered shoppers and to guests when CCT is disabled. See [Client Context Tokens](./README-CCT.md) for the CCT guest flow.

```
Browser request (full load or client navigation)
        │
        ▼
auth.server.ts middleware
  • parse cookies from Cookie header
  • decode access-token JWT (userType, customerId, usid, expiry, tracking consent)
  • if access token valid → use it
    elif refresh token present → refresh
      if refresh fails AND user was registered → 307 (GET/HEAD) or 303 (other methods) redirect to /login?returnUrl=...&error=session_expired
      if refresh fails AND user was guest → guest login
    else → guest login
  • write updated tokens/metadata via Set-Cookie
        │
        ▼
root loader: getAuth(context) → full SessionData
             getPublicSessionData(session) → clientAuth (no tokens)
        │
        ▼
<AuthProvider value={clientAuth}> → useAuth() in components
```

## Return destinations

Validate shopper-controlled return destinations with `getSafeReturnUrl` from `@/lib/utils` immediately before redirecting or rendering a retry link. It accepts rooted local paths and preserves query strings, fragments, literal percent signs, and encoded path data. External URLs, protocol-relative paths, backslashes, control characters, and paths that normalize to an authority path use the caller's trusted fallback (default `/`).

Use the value after transport decoding and do not decode it again. Revalidate after URL transformations that could expose an unsafe destination, such as removing a base-path prefix. A fallback must come from trusted application code.

Social-login initiation encodes the return destination as a callback query parameter while preserving the configured callback URI's spelling. The callback validates the destination again before navigation. The external identity-provider authorization URL has a separate trust boundary from the shopper's local return path.

## Cookie Architecture

Auth state uses separate cookies with distinct purposes and expiry. The table describes token-backed sessions; for CCT guests, `usid` contains a signed value and guest access and refresh tokens are not issued. See [Client Context Tokens](./README-CCT.md).

| Cookie             | Purpose                                              | User type  | Expiry                                   | Value source            |
| ------------------ | ---------------------------------------------------- | ---------- | ---------------------------------------- | ----------------------- |
| `cc-nx-g`          | Guest refresh token                                  | Guest      | Guest refresh expiry (max 30 days)       | SLAS body               |
| `cc-nx`            | Registered refresh token                             | Registered | Registered refresh expiry (max 90 days)  | SLAS body               |
| `cc-at`            | Access token                                         | Both       | Access-token JWT `exp`                   | SLAS body               |
| `usid`             | User session ID (mirrors JWT `sub` → `usid`)         | Both       | Refresh expiry, else access expiry       | JWT `sub` claim         |
| `enc_user_id`      | Encoded user ID                                      | Registered | Refresh expiry                           | SLAS body               |
| `idp_access_token` | IDP access token (social login)                      | Both       | Access expiry (proxy)                    | SLAS body               |
| `id_token`         | OIDC ID token                                        | Both       | Access expiry                            | SLAS body               |
| `idp_refresh_token`| IDP refresh token (social login)                     | Both       | Refresh expiry                           | SLAS body               |
| `dw_dnt`           | Tracking consent preference (value = `TrackingConsent` enum) | Both | Session                              | Cookie (source of truth) / JWT `dnt` |
| `dwsid`            | Hybrid storefront session ID (B2C Commerce session bridge)   | Both       | Session                                  | SLAS `Set-Cookie` header |
| `cc-cv`            | OAuth2 PKCE code verifier                            | Both       | 5 minutes                                | Generated (social flow) |
| `cc-auth-recover`  | 401-recovery loop guard                              | Both       | 30 seconds                               | Middleware              |

> **Value source.** For token-backed sessions, token strings come from SLAS and session facts are decoded from the access token. `dwsid` comes from the SLAS response's `Set-Cookie` header. CCT guest identity comes from the verified signed USID cookie.

> **`customerId` is not a cookie.** Token-backed sessions derive it from the access token. For CCT guests, wishlist operations derive it on the server from the verified USID. The logout and error path also clears any legacy `customer_id` cookie left by older versions.

**Key design decisions:**

- Mutually exclusive refresh tokens: Only one of `cc-nx-g` / `cc-nx` exists at a time. On a user-type transition the other is explicitly deleted (`Set-Cookie` with an expired date).
- For token-backed sessions, `userType` is derived from the JWT. CCT sessions establish guest identity from the signed USID.
- Namespacing: Cookies are suffixed with `siteId` (e.g. `cc-nx_RefArch`), **except** `dwsid` and `dw_dnt`, which are excluded (`COOKIE_NAMESPACE_EXCLUSIONS`) so external or B2C Commerce systems can read them directly.
- `HttpOnly` for every token and auth cookie: Protects tokens from XSS. The one exception is the non-authorizing `__sfdc_wishlist_session` hint cookie used for guest wishlists. Public session data otherwise arrives via the loader.

### User Type Detection

For token-backed sessions, `userType` comes from the access-token JWT (registered tokens carry an `rcid` identity claim that guest tokens lack). CCT sessions establish the shopper as a guest without a shopper access token.

### Token Expiry Management

**Access token:** the expiry is read from the JWT `exp` claim, stored as a timestamp, and compared at runtime with a fast numeric check — no repeated JWT decoding in the hot path.

**Refresh token:** configurable via environment variables, capped at Commerce Cloud maximums (guest 30 days, registered 90 days).

### 401 recovery redirect

For token-backed sessions, when a SCAPI call returns **401** for a non-SLAS endpoint, the SCAPI client throws `AuthTokenInvalidError`. The middleware catches it in `handleAuthTokenInvalidation`, clears stale token state, and re-runs the refresh/guest flow. Successful recovery normally redirects back to the same URL with **307**, preserving the method. An action with a same-origin Referer instead returns **303** for a document GET. [Preferred-store recovery](./README-PREFERRED-STORE.md#late-preferred-store-read-recovery) uses a no-store **303** and never automatically replays set/clear. Recovery redirects carry `x-sfnext-auth-recovery` (`1`, or `session-cleared` at stage 1; observability only). CCT guests do not use legacy guest-token recovery.

To prevent loops, recovery is staged by a short-lived guard cookie `cc-auth-recover` (`Max-Age=30`, httpOnly). The guard value is the stage:

| Guard (stage) | A 401 on this request | Guard written |
|---|---|---|
| none (0) | Refresh (or guest login) and redirect. | `1` |
| `1` | Destroy the session (all auth cookies) and redirect; the next request starts as a guest. A registered shopper is first logged out of SLAS (best effort) and sent to `/login?error=session_expired`. The redirect carries `x-sfnext-auth-recovery: session-cleared`. | `2` |
| `2` | The error surfaces; no redirect. | — |

Any other guard value counts as stage 0. A request that completes without recovery clears the guard. Responses the middleware returns for a request that arrived with a guard carry `x-sfnext-auth-recovery-guard: <incoming stage>` (stage 2 throws, so it has none).

Stage 1 destroys the session exactly like logout: a registered shopper is signed out, a guest loses their basket, and the consent, shopper-context and source-code cookies are cleared too. The redirect also expires the `__sfdc_basket` snapshot cookie, which the basket middleware cannot do on a recovery redirect, so the new guest does not keep the old cart count. It fires on any non-SLAS 401 that recurs within the guard window, including parallel requests that already carry guard `1`. It writes one `Auth audit` warning (`action: token-recovery-session-destroy`) after the destroy, naming the SCAPI API that rejected the token and whether the SLAS refresh token was revoked (`logout: revoked | failed | skipped`). It carries no shopper identifiers; the request's correlation ID links it to the rest of the request's logs.

### Registered session expiry redirect

When a **registered** shopper's SLAS refresh token fails (SLAS returns a 400), the middleware redirects to `/login` (with the site/locale prefix) instead of silently downgrading the shopper to a guest session. The redirect carries `returnUrl` and `error=session_expired` so the login page can display a contextual message. This applies to both the cold-start refresh failure and the 401 recovery path:

| Request | `returnUrl` | Status |
| ------- | ----------- | ------ |
| GET / HEAD | Requested pathname without its query (site/locale prefix kept, MRT base path removed) | 307 |
| Background basket refresh GET / HEAD | Validated same-origin document Referer, including its query; application root if unavailable | 307 |
| Any other method | `/` — an action or resource endpoint is not a page to return to | 303, so the browser follows with GET instead of replaying the body against `/login` |

A failed [preferred-store write](./README-PREFERRED-STORE.md#late-preferred-store-read-recovery) is the exception: it returns to its validated document (base path removed) with a 303. A fresh guest session is created in parallel so the application has a valid token while the redirect is processed. Stage 1 above uses the same redirect for registered shoppers.

Custom authentication middleware can call `createSessionExpiredRedirect(request, context, { returnTo? })`
from `@/lib/auth/session-expiry.server` to share this policy and the no-store recovery headers.
An explicit destination defaults to 303; providers can pass `status` to preserve a different redirect status.
Validate any explicit document destination first; the middleware remains responsible for its own
credential cleanup and recovery-loop guard.

If any guard stage is already set when this redirect would fire, the middleware falls through to the guest session rather than redirecting again.

Guest shoppers whose refresh token fails are unaffected by this change. They continue to receive a new guest session silently.

### JWT Integrity Validation

SLAS guarantees `gcid`/`rcid` in `isb` and `usid` in `sub`. The middleware validates this on the **incoming cookie token** — but only when that token survived validation unchanged (`authAction === 'tokenValid'`). After a refresh or guest login, re-validation is skipped because the freshly issued token was already validated inside `updateAuthStorageDataByTokenResponse`.

If a structurally invalid token is detected (decodable but missing required claims, or undecodable), `AuthTokenInvalidError` is thrown and routed through the same [401 recovery flow](#401-recovery-redirect). This indicates a critical token-issuance failure, so it logs at **error** level for production visibility.

## Configuration

### Environment variables (optional)

```bash
# Override the signed USID lifetime (minimum 300 seconds, capped at 30 days)
PUBLIC__app__commerce__api__guestSessionExpirySeconds=2592000

# Override guest refresh token expiry (capped at 30 days)
PUBLIC__app__commerce__api__guestRefreshTokenExpirySeconds=2592000

# Override registered refresh token expiry (capped at 90 days)
PUBLIC__app__commerce__api__registeredRefreshTokenExpirySeconds=7776000
```

The signed USID lifetime and legacy guest refresh-token expiry are independent. Neither setting changes CCT expiry, which is controlled by SLAS.

### Trusted agent cookie keys

For the full setup and flow, see [README-TRUSTED-AGENT.md](./README-TRUSTED-AGENT.md).

When `features.trustedAgent.enabled` is true, every shopper carries sealed auth-generation cookies (`cc-auth-fence-*`, `cc-auth-provenance`) lasting up to 90 days. They are sealed with the server-only `TAOB_COOKIE_KEYS` ring and the configured `trustedAgent.clientId`.

| Change | Effect on returning shoppers |
|--------|------------------------------|
| Add a new key at the front of the ring and keep the old one for 90 days plus 5 minutes | None. Cookies are re-sealed with the new key as they refresh. |
| Remove a key still used by live cookies, change `clientId`, or turn the feature off | Shoppers with no agent session continue as a fresh guest once (signed out, cart not carried over). Their unreadable cookies are cleared. Active agent sessions must relaunch from the entry route. |

### Trusted agent bot protection

Starting agent mode sends the typed shopper login to SLAS, and the response shows whether that login exists. To stop scripts from probing logins this way, the entry form at `/login/agent` shows the same Turnstile challenge as passwordless login before it accepts a new login. Renewing an expired session and ending agent mode skip the challenge because they reuse the session's own login.

| Setting | Effect |
|---------|--------|
| `features.trustedAgent.turnstile.enabled` (default `true`) | Challenge a new login. Set `PUBLIC__app__features__trustedAgent__turnstile__enabled=false` to turn it off. |
| `security.turnstile` | Required. When Turnstile is off, the form submits unchallenged. When it's on, a storefront domain with no site and secret key rejects every new login. See [README-TURNSTILE.md](./README-TURNSTILE.md). |

A failed challenge returns 403 and shows a generic "couldn't verify" message. During a Cloudflare outage the form fails open, the same as other Turnstile-protected forms.

### Cookie domain

To share cookies across subdomains — or to keep session continuity in a hybrid Storefront Next + SFRA deployment — set a cookie domain via the global `app.cookies.domain` or a per-site `commerce.sites[].cookies.domain` override. It applies to **every** cookie the storefront writes and is opt-in (host-only by default). See **[Cookie Domain Configuration](./README-COOKIE-DOMAIN.md)** for the full guide: the storefront config and its precedence, the matching Business Manager setting, and rollout guidance/limitations.

Cookie attribute defaults (`path: '/'`, `sameSite: 'lax'`, `secure`) are applied automatically; the resolved cookie domain takes precedence over them. `secure` is gated on `isRemote()` (the `BUNDLE_ID` signal): `true` on deployed (HTTPS) environments, `false` on local `pnpm dev` / `pnpm preview`, which serve plain HTTP over `localhost`. Without this, Safari/WebKit silently refuses to persist `Secure` cookies on loopback and login never sticks (Chrome/Firefox mask it with a localhost exception). `SameSite=None` cookies — used in Page Designer design mode — always stay `Secure`, as the spec requires.

## Usage

### Accessing Auth on the Server

Use `getAuth(context)` in loaders and actions:

```typescript
import { getAuth } from '@/middlewares/auth.server';
import type { LoaderFunctionArgs } from 'react-router';

export async function loader({ context }: LoaderFunctionArgs) {
    const auth = getAuth(context);

    const accessToken = auth.accessToken; // server only
    const customerId = auth.customerId;
    const userType = auth.userType; // 'guest' | 'registered'
    const usid = auth.usid;

    return { customerId, isRegistered: userType === 'registered' };
}
```

### Accessing auth in client components

There is no client-side `getAuth` Client components read the non-sensitive slice via the `useAuth()` hook (tokens are never available on the client):

```typescript
import { useAuth } from '@/providers/auth';

function AccountBadge() {
    const auth = useAuth(); // PublicSessionData | undefined
    if (auth?.userType === 'registered') {
        return <span>Welcome back</span>;
    }
    return <SignInLink />;
}
```

For route-level auth checks, branch inside the server `loader`—not a client guard.

### Updating auth (login)

`updateAuth(context, updater)` accepts **either** a SLAS token response **or** a function updater:

```typescript
import { updateAuth, loginRegisteredUser } from '@/middlewares/auth.server';
import type { ActionFunctionArgs } from 'react-router';

export async function action({ request, context }: ActionFunctionArgs) {
    const formData = await request.formData();
    const email = formData.get('email') as string;
    const password = formData.get('password') as string;

    try {
        const tokenResponse = await loginRegisteredUser(context, email, password);
        updateAuth(context, tokenResponse); // token-response form
        return redirect('/account');
    } catch {
        return { error: 'Login failed' };
    }
}
```

The token-response form re-derives `userType`, `customerId`, `usid`, and expiry from the new JWT, preserves the tracking-consent cookie, and writes the appropriate cookies. The function form (`updateAuth(context, (data) => ({ ...data, codeVerifier }))`) is used to merge in fields like the PKCE code verifier without a full token swap.

### Destroying auth (logout)

```typescript
import { destroyAuth } from '@/middlewares/auth.server';

export async function action({ context }: ActionFunctionArgs) {
    destroyAuth(context); // clears storage; middleware deletes all auth cookies on the response
    return redirect('/');
}
```

### Social login (OAuth2 PKCE)

```typescript
import { getAuth, updateAuth } from '@/middlewares/auth.server';

// Step 1 — generate PKCE challenge, store verifier, redirect to IDP
export async function loader({ context }: LoaderFunctionArgs) {
    const { url, codeVerifier } = await clients.auth.social.getAuthorizationUrl(/* ... */);
    updateAuth(context, (current) => ({ ...current, codeVerifier })); // stored in httpOnly cc-cv
    return redirect(url);
}

// Step 2 — exchange code for tokens (verifier read from cc-cv); cc-cv auto-deleted on the next write
export async function action({ request, context }: ActionFunctionArgs) {
    const session = getAuth(context);
    const tokenResponse = await exchangeCodeForTokens(code, session.codeVerifier); // illustrative
    updateAuth(context, tokenResponse);
    return redirect('/account');
}
```

> **CSP note:** When adding a social-login provider beyond the defaults, extend `connect-src` (and any redirect/popup origins) in your `app.security.headers.csp.directives` config. See [README-SECURITY-HEADERS.md](./README-SECURITY-HEADERS.md).

### Custom auth operations

Server-side SLAS helpers exported from `auth.server.ts`:

```typescript
import {
    loginGuestUser,
    loginRegisteredUser,
    refreshAccessToken,
    authorizePasswordless,
    getPasswordLessAccessToken,
    getPasswordResetToken,
    resetPasswordWithToken,
    requestOtp,
    verifyOtp,
    flashAuth,
    clearInvalidSessionAndRestoreGuest,
} from '@/middlewares/auth.server';

const guestTokens = await loginGuestUser(context, { usid: 'optional-usid' });
const newTokens = await refreshAccessToken(context, refreshToken);

// Passwordless (magic link)
await authorizePasswordless(context, { userid: 'user@example.com', redirectPath: '/account' });
const tokens = await getPasswordLessAccessToken(context, magicLinkToken);

// OTP email verification (validates a code without creating a new session)
await requestOtp(context, { email: 'user@example.com' });
await verifyOtp(context, { pwdActionToken, email: 'user@example.com' });

// Password reset
await getPasswordResetToken(context, { email: 'user@example.com' });
await resetPasswordWithToken(context, { email, token, newPassword });

// Recovery helpers
flashAuth(context, 'Your session expired'); // clear session + set an error message
await clearInvalidSessionAndRestoreGuest(context); // e.g. deleted customer / corrupted session
```

See [README-EMAIL-VERIFICATION.md](./README-EMAIL-VERIFICATION.md) for the OTP and passwordless flows in depth.

## Authentication Flows

### New guest user

With CCT enabled, the server creates a signed USID cookie and uses CCT for eligible guest calls. The following steps apply when CCT is disabled.

1. User visits with no auth cookies.
2. Server middleware finds no usable token → calls SLAS guest login.
3. Server writes `cc-nx-g`, `cc-at`, `usid` (and any `dwsid` from the response).
4. Root loader serializes `clientAuth`; `AuthProvider` makes it available via `useAuth()`.

### Returning user (token valid)

1. Server reads cookies from the `Cookie` header.
2. Access-token `exp` is in the future → tokens are used as-is.
3. If the access token is expired but a refresh token exists → server refreshes and rewrites `cc-at` (+ `usid` if changed).

### Guest → registered (login)

1. Action calls `loginRegisteredUser()`; SLAS returns a registered token whose JWT carries `rcid`.
2. `updateAuth(context, tokenResponse)` derives `userType = 'registered'` from the JWT.
3. Middleware writes `cc-nx` and **deletes** `cc-nx-g` (mutual exclusivity).
4. Guest resources are merged into the registered account (see below).

If the Shopper Agent (Cimulate) widget is enabled, `<CimulateAgent>` detects the `userType`/`customerId` change and re-links identity on the existing conversation without interrupting it — see [Identity lifecycle](../src/components/cimulate/README.md#identity-lifecycle-login-logout-account-switch-guest-rotation).

### Logout

1. Action calls `destroyAuth(context)`.
2. Middleware deletes all auth cookies via expired `Set-Cookie` headers (including the legacy `customer_id`).
3. The next request establishes a fresh guest session using the configured authentication mode.

If the Shopper Agent widget is enabled, `<CimulateAgent>` requests termination of the current conversation without re-linking it. A new conversation links its guest identity when started; a failed termination request hides the widget until a full reload — see [Identity lifecycle](../src/components/cimulate/README.md#identity-lifecycle-login-logout-account-switch-guest-rotation).

### Guest → registered resource merge

On any guest→registered transition (social, passwordless, standard login), guest-owned resources must be **captured before the token swap**, because `customerId` changes from the guest `gcid` to the registered `rcid` and SCAPI rejects the guest customer ID under a registered token. The social-login path demonstrates the pattern:

```typescript
// lib/api/auth/social-login.server.ts (shape)
const guestWishlistSnapshot = await captureGuestWishlistSnapshot(context); // BEFORE swap
const result = await loginIDPUser(context, /* ... */);                     // token swap (updateAuth)
await mergeBasket(context);                                                // AFTER swap
await mergeWishlist(context, guestWishlistSnapshot);                       // AFTER swap
```

Tracking consent is preserved across the swap: `updateAuthStorageData` restores the `dw_dnt` cookie value (the source of truth) after clearing storage, and login/refresh calls forward it to SLAS as the `dnt` parameter.

### Hybrid storefronts (B2C Commerce session bridge)

There is no client-side cookie sync. The bridge is the `dwsid` cookie:

1. The SDK extracts `dwsid` from the SLAS response `Set-Cookie` header and the middleware persists it.
2. `dwsid` (and `dw_dnt`) are **not namespaced**, so the B2C Commerce cartridge can read/write them directly.
3. The browser sends these cookies on every request; on the next full request the React storefront's server middleware reads them from the `Cookie` header. There is no real-time iframe/SPA sync in middleware scope.

See [README-HYBRID-PROXY.md](./README-HYBRID-PROXY.md) for the hybrid local-development setup.

## Hydration

Auth is available immediately during SSR and hydration without serializing any tokens:

- **Server:** the root loader builds full `SessionData` via `getAuth(context)`, then returns only `clientAuth = getPublicSessionData(session)` — a `Pick` of `userType`, `customerId`, `usid`, `encUserId`, `trackingConsent`.
- **Client:** the root renders `<AuthProvider value={clientAuth}>` directly. Components reading `useAuth()` see exactly the same data that produced the SSR markup, so there is no hydration gap and no bootstrap snapshot.
- **Subsequent navigations:** React Router re-invokes the root loader, which re-derives `clientAuth`. `AuthProvider` stays mounted; the root memoizes the provider tree on `clientAuth`, so only its `value` changes and `useAuth()` consumers re-render.

```typescript
// providers/auth.tsx
export const AuthContext = createContext<PublicSessionData | undefined>(undefined);
export const useAuth = (): PublicSessionData | undefined => useContext(AuthContext);

// root.tsx (shape)
const session = getAuth(context);                  // full SessionData (server only)
const clientAuth = getPublicSessionData(session);  // non-sensitive slice → loader data
// ...
<AuthProvider value={clientAuth}>{/* app */}</AuthProvider>
```

This keeps a single server source of truth, exposes no tokens to the client, and maintains a stable provider tree.

## Best Practices

- **Server versus client:** Use `getAuth(context)` in loaders and actions, and `useAuth()` in components. Tokens are server-only.
- **No direct cookie writes:** Always go through `updateAuth()` or `destroyAuth()`—the middleware owns cookie serialization.
- **User-type checks:** Use `auth.userType`, which is JWT-derived.
- **Token refresh:** Handled automatically by the middleware. Don't refresh manually in routes.
- **Capture before swap:** On guest-to-registered login, snapshot guest resources before the token swap and merge after.
- **Security:** Never log or expose `accessToken` or `refreshToken`.
- **No `clientLoader` or `clientAction`:** Route modules use the server `loader` and `action` only.

## Type Safety

```typescript
import type { SessionData, PublicSessionData } from '@/lib/api/types';

// Full server-side session (tokens included — never serialized to the client)
type SessionData = {
    accessToken?: string;
    accessTokenExpiry?: number;
    refreshToken?: string;
    refreshTokenExpiry?: number;
    customerId?: string;
    userType?: 'guest' | 'registered';
    usid?: string;
    encUserId?: string;
    codeVerifier?: string;          // OAuth2 PKCE (server-only, ephemeral)
    idpAccessToken?: string;
    idpAccessTokenExpiry?: number;
    idToken?: string;               // OIDC id_token (server-only)
    idpRefreshToken?: string;       // social login (server-only)
    dwsid?: string;                 // hybrid storefront session bridge
    trackingConsent?: TrackingConsent;
};

// The only data exposed to the client (Pick — stays in sync with SessionData)
type PublicSessionData = Pick<
    SessionData,
    'customerId' | 'userType' | 'usid' | 'encUserId' | 'trackingConsent'
>;
```

## File Structure

```
src/
├── middlewares/
│   ├── auth.server.ts        # Server auth middleware, SLAS operations, cookie I/O, getAuth/updateAuth/destroyAuth
│   └── auth.utils.ts         # Cookie-name constants, JWT decoding/claims, userType derivation, getPublicSessionData
├── providers/
│   └── auth.tsx              # AuthContext + AuthProvider + useAuth() (PublicSessionData only)
└── lib/
    ├── cookie-utils.server.ts  # getCookieConfig, createCookie, namespacing, parseAllCookies
    ├── auth/                   # passwordless-login.server.ts, error-handler.ts
    └── api/auth/               # register, standard-login, social-login, reset-password (.server.ts)
```

### Investigating client-context authentication

Search the application logs by correlation ID for `[CCT]` events. Warnings and errors identify authentication failures and invalid signed identities; debug logs show USID lifecycle and cache events. Set `SFCC_LOG_LEVEL` to `debug` locally, or adjust the Managed Runtime log level for the environment. On Managed Runtime, `MRT_LOG_LEVEL` takes precedence when set. Debug logs include the raw USID, its cookie payload, and derived guest customer IDs; restrict access to these logs. The cookie signature is redacted; tokens and client secrets are omitted. Invalid signatures produce warnings and may increase after a client-secret rotation.
