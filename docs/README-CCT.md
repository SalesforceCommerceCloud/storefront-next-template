# Client Context Tokens for Guest Shoppers

Client Context Tokens (CCT) authorize eligible guest requests to SCAPI. Storefront Next identifies each guest with a signed USID cookie. Registered shoppers continue using their existing authentication flow. This technical reference describes the current runtime and template integration for developers and AI agents.

## Prerequisites

- Use a private SLAS client with the `sfcc.client_context` scope and the scopes required by your storefront's SCAPI operations.
- Configure the SLAS client secret securely on the server with `COMMERCE_API_SLAS_SECRET`.
- Check that each required guest operation supports CCT, as described in [Verify operation support](#verify-operation-support).

> **Note:** Make sure Hybrid Auth is not enabled in Storefront Next or on the B2C Commerce instance when using CCT.

## Verify operation support

For each SCAPI operation used by guest flows, check its OpenAPI `security` declaration (or the top-level declaration it inherits). CCT support appears as an alternative such as:

```yaml
security:
  - ShopperToken: []
  - ShopperClientContextToken: []
```

The generated operation map must also retain `ShopperClientContextToken` in that operation's authorization alternatives. For example, the runtime's `shopper-baskets-v2.operations.ts` lists it for `getBasket`. For generated overrides and custom clients, review the schema and regenerate the client with the updated tooling; see [SCAPI Clients](./README-SCAPI.md#client-context-tokens-and-custom-apis).

Confirm that the SLAS client has the operation's required scopes and test the call as a CCT guest. For custom APIs, verify that the deployed endpoint actually supports CCT: adding a security declaration alone does not add server-side support. An operation that only accepts `ShopperToken` or `RegisteredShopperToken` cannot be called by a CCT guest.

For a registered custom SCAPI endpoint that supports CCT, register its OpenAPI client with `sfnext scapi add` and call it through `createApiClients(context)`. The runtime selects authorization and supplies the verified guest identity. See [custom SCAPI integration](./README-SCAPI.md#client-context-tokens-and-custom-apis) for the steps and limitations.

> **Note:** This integration is for registered SCAPI endpoints. A direct `fetch` or `openapi-fetch` call to a third-party service does not receive CCT authorization; do not send Storefront Next CCT credentials to third-party services.

## Enable CCT

For a storefront with the CCT template integration, set these environment variables:

```bash
PUBLIC__app__auth__clientContextTokenEnabled=true
COMMERCE_API_SLAS_SECRET='your-private-client-secret'
```

Set `COMMERCE_API_SLAS_SECRET` as an environment variable in your Managed Runtime environment. CCT is disabled when the setting is omitted or `false`. When disabled, guest and registered authentication use the existing token-based flows.

The configuration key is `app.auth.clientContextTokenEnabled`. If you used the earlier `PUBLIC__app__commerce__api__clientContextTokenEnabled` override, replace it with `PUBLIC__app__auth__clientContextTokenEnabled`; the earlier name is not read.

To override the signed USID's guest session lifetime, set `PUBLIC__app__commerce__api__guestSessionExpirySeconds`. The minimum is 300 seconds and the maximum is 2,592,000 seconds (30 days). The default is 30 days, regardless of the legacy guest refresh-token expiry setting. Existing signed cookies retain their expiry until renewal. This setting does not change legacy refresh-token expiry or CCT expiry, which is controlled by SLAS.

## Guest sessions

The server creates a shopper-specific USID, signs it, and stores it in the existing site-namespaced, HttpOnly `usid` cookie. It verifies the signature and expiry before using the identity. Guest CCT sessions do not use shopper access or refresh tokens.

The runtime authorizes eligible generated SCAPI client calls and supplies the verified USID. Loaders and actions continue to call those clients normally. CCT and the client secret remain server-side. Requests that cannot use CCT fail rather than silently switching to legacy guest authentication.

When CCT is enabled for an existing storefront, Storefront Next uses a legacy guest refresh token to recover the guest identity and preserve the basket when possible. If the refresh fails, a new guest session is created and the previous basket may no longer be available. Test this transition before rollout.

Guest tracking consent is sent with eligible SCAPI requests using the `DNT` header. Changing consent for a CCT guest does not refresh a legacy guest token. Guest wishlist operations use a customer ID derived on the server from the verified USID.

## Runtime and template boundary

| Responsibility | Location |
| --- | --- |
| Guest USID creation, signing, verification, renewal, and legacy refresh | `packages/storefront-next-runtime/src/scapi-client/auth/` |
| CCT acquisition, refresh, and server-side cache | `packages/storefront-next-runtime/src/scapi-client/auth/client-context.ts` and `client-context-cache.ts` |
| Operation authorization and outgoing headers | `packages/storefront-next-runtime/src/scapi-client/createClient.ts` |
| Session setup and site-namespaced cookie writes | `src/middlewares/auth.server.ts` |
| Request-scoped client integration | `src/lib/api-clients.server.ts` |
| Consent | `src/routes/action.update-tracking-consent.ts` |
| Wishlist identity and session state | `src/lib/api/wishlist.server.ts`, `src/middlewares/wishlist-session.server.ts`, and `src/providers/wishlist.ts` |

The template calls the runtime and writes cookies through its existing response plumbing. Do not expose CCT values, signatures, or the SLAS secret to browser code. Client-provided identity must not be used as the source of truth for SCAPI authorization.

The runtime paths above are inside `@salesforce/storefront-next-runtime`, which a generated storefront installs as an SDK package. The storefront owns its template code.

## Signed USID

The site-namespaced cookie contains `v1.<payload>.<signature>`. The base64url payload is JSON containing `usid` and `exp` (Unix seconds). The runtime signs the payload with HMAC-SHA256 using the private SLAS client secret; the signature also binds the value to the site. A signature provides integrity, not encryption.

The runtime verifies the signature, payload, and expiry before using the USID. A valid identity nearing expiry is renewed by signing the same USID with a new expiry. Missing, invalid, or expired identity is replaced. Rotating the SLAS secret invalidates existing signatures and can create new guest sessions; plan and test rotations accordingly.

## CCT request lifecycle

The runtime selects authorization using the current request state and the operation's OpenAPI security alternatives. For a CCT-eligible guest operation, it attaches the CCT, verified USID, and available DNT preference immediately before the outgoing request. A local middleware response does not need a CCT. Registered and legacy token-backed sessions use their existing shopper credentials.

The current provider keeps module-scoped entries and in-flight acquisition promises in the server runtime. Its key uses the SCAPI origin, organization, client, and site. Each execution environment maintains its own entries; they are not shared across environments. Concurrent acquisitions for the same key share a promise within that environment.

The manager calculates expiry conservatively from the SLAS request start and `expires_in`. It refreshes on demand within the final minute; after a refresh failure, a still-valid entry can be used while retries are delayed with jittered backoff. A rejected token is invalidated only if its version still matches, and a request is retried at most once. Failed acquisition does not start a legacy guest session. The provider is internal and may change with future hosting infrastructure.

## Legacy transition

When a legacy guest refresh token exists, migration first establishes CCT availability, then refreshes the guest token and extracts the USID from the fresh SLAS response. It signs that identity and checks an existing basket through the CCT path. A missing basket response clears the stale snapshot; transient verification failures stop migration so a later request can retry. A failed legacy refresh creates a new guest identity and clears stale guest state.

For document requests, the migration response commits the new cookie before the request is replayed. Test the transition for document and resource requests, concurrent requests, basket continuity, and registered shoppers. Do not sign a plaintext cookie as migration proof.

## Wishlist and analytics identity

For guest wishlist operations, the server verifies the USID and derives the required customer ID with the runtime's `normalizeUUID`. The client uses a separate opaque session key to associate wishlist state with the current shopper; the server checks that key on writes and always derives the SCAPI customer ID from trusted session state. Login, logout, and USID replacement must invalidate stale wishlist state.

For analytics, the server provides the verified USID and derived guest customer ID through a private, non-cacheable identity response. `AuthProvider` resolves that identity for the current site and supplies it through React context. Einstein uses the raw USID as `cookieId`; the guest has no `encUserId`. Analytics events wait for identity resolution and respect tracking consent.

The provider discards stale identity when the session, site, consent, or identity expiry changes. The signed HttpOnly USID cookie remains the server's source of truth. Neither client-provided identity nor analytics payloads are trusted for SCAPI authorization; never expose the CCT, signed cookie, or signing key.

## Upgrade an existing storefront

Updating the SDK packages does not change customer-owned template code. Compare your storefront with the CCT-enabled template and apply the relevant changes before enabling the flag:

1. Update the runtime and development SDK packages to compatible CCT-enabled versions.
2. Integrate the updated auth middleware, configuration, and SCAPI client setup. Keep your existing customizations.
3. Apply legacy guest-session migration and the consent changes. Update wishlist behavior if your storefront supports guest wishlists.
4. Review custom SCAPI clients and overrides as described in [SCAPI Clients](./README-SCAPI.md#client-context-tokens-and-custom-apis).
5. Test the flows below before enabling CCT for shoppers.

Use the current template as a reference for these changes:

| Area | Template changes to review |
| --- | --- |
| Authentication | Update `src/middlewares/auth.server.ts` and its auth utilities to initialize and verify CCT guest sessions, write the signed cookie, and migrate eligible legacy guests. |
| SCAPI clients | Update `src/lib/api-clients.server.ts` to pass request authentication to the runtime and let it select authorization. Existing generated-client calls can remain unchanged. |
| Configuration | Add the CCT settings and validation in `config.server.ts`, `src/types/config.ts`, and `src/middlewares/app-config.server.ts`. |
| Tracking consent | Update `src/routes/action.update-tracking-consent.ts` so CCT guests do not use the legacy refresh flow. |
| Wishlist | If used, update the wishlist API, action routes, provider, and session middleware from the CCT-enabled template. |
| Login and basket | Review the updated auth, basket, and Shopper Context middleware and login routes; validate guest data through login and signup. |

Preserve customer-specific behavior while adapting these changes. The SDK provides the underlying CCT and USID implementation; the template connects it to the storefront.

## Validate and troubleshoot

Test guest browsing, cart and checkout, wishlist, tracking consent, login, signup, logout, returning guests, and registered shoppers. Include an existing guest session with a basket when upgrading an active storefront. Test any custom APIs and Page Designer content used by your storefront. Repeat the relevant checks with CCT disabled before relying on rollback.

Check that analytics events respect tracking consent and include the expected shopper identifier. Validate any analytics customization against the version you deploy.

If a request fails, check the private client, secret, required scopes, and whether the operation's OpenAPI security declaration supports CCT. Search server logs for `[CCT]` and the request correlation ID. See [Authentication & Session Management](./README-AUTH.md#investigating-client-context-authentication) for log levels and sensitive-data guidance.

To roll back, set `PUBLIC__app__auth__clientContextTokenEnabled=false` and verify the legacy guest flow. Test the effect on existing guest sessions and baskets before rollout.
