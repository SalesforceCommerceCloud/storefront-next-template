# Preferred-store resolution

The selected-store cookie (current site, 30-day lifetime) is the only source of the active store for guests and registered shoppers. Login keeps it for every identity, and the template never reads or writes the customer profile for store selection. With native Shopper Context enabled, the selection is also written to the shopper's context.

**Prerequisite for account default stores: B2C Commerce 27.2.** Saving a default store to the customer account needs native Shopper Customers `preferredStoreId`, planned for B2C Commerce 27.2. Until then, account default stores are not supported. Do not add a custom profile attribute in the meantime: it would need a migration once native support ships.

Root, account store preferences, and PDP inventory share one lazy request-scoped resolution of the cookie store. Each candidate is matched by exact ID against the current site's Shopper Stores response. Selection exposes canonical ID, name, inventory ID, country code and postal code; account retains full store details. Missing/stale IDs are empty; store failures keep the existing account error state. Reads never repair a cookie.

The root streams selected-store resolution; only the header badge and home prompt wait. Identity/site changes and newer local selection (including rollback) invalidate old reads without remounting the provider subtree. Browser search memory restores search fields only. A late authorization failure offers a fresh, same-origin document recovery request so auth middleware can publish refreshed cookies.

PDP product details load immediately, independently of selected-store resolution. Exact-SKU availability streams separately into fulfillment controls; delivery remains usable while pickup is pending. Product sets use selected-child inventory and quantities; bundles use parent stock. The initial server seed avoids duplicate mount requests and is invalidated by newer store or shopper selections.

## Late preferred-store read recovery

The selected store is resolved as a streamed promise. If that read gets a 401 after the response head is sent, the auth middleware cannot refresh in that request. The badge shows its fixed-width loading placeholder (never a link or a premature empty state) and the client retries once per page session: it sets the short-lived, site-suffixed `sfnext-store-recover_<siteId>` cookie and calls `revalidate()`. With that cookie present for the current site and no `cc-auth-recover` guard, the root loader awaits the read, so the 401 reaches the auth middleware before the head is sent and it refreshes and redirects with fresh cookies. If the retry also fails, the placeholder resolves to the normal no-store state. Pickup availability (`'auth-error'`) shares the same retry. Known limitation: if only the PDP pickup read gets a 401 while the root read is served from the metadata cache, the retry never reaches the auth middleware and pickup stays unavailable until the next navigation; fixing it means awaiting the pickup read under the recover cookie.

To avoid late 401s from near-expiry tokens, the auth middleware refreshes an access token within 90 seconds of expiry at the start of the request (a failed early refresh keeps using the still-valid token).

The `/resource/auth-recovery` endpoint remains for preferred-store POST recovery. Removing store locator also removes endpoint-specific auth validation, query overrides, and preferred-store POST recovery, while core login/basket integration coverage remains available.

Only that endpoint validates and resolves the explicit site/locale pair before site-scoped authentication, overriding stale detection cookies. Invalid, ambiguous, duplicate or partial pairs and colliding query keys return a no-store 400. A well-formed unknown site or globally unknown locale returns a no-store 303 to the deployment root before authentication, without setting cookies; a known site with an unsupported, globally known locale returns 400. Direct requests with neither value retain normal detection. The 400/409 rejections render a minimal localized HTML document with a home link before auth/i18n middleware; a supported locale alias or configured locale cookie selects the language, while invalid explicit locales fall back to the default site's locale (then the translation fallback).

Recovery preserves configured cookie caching. Before authentication, it verifies that the ordinary destination request resolves the same pair using only the site/locale cookies the configured policy will publish, preserving unrelated cookies and headers. A continuity conflict returns a no-store 409 without authentication side effects; explicit destination path/query identity disagreement returns 400. Default cookie persistence intentionally keeps the recovered context on the next request.

Recovery re-resolves site/locale from the request cookies overlaid with the context cookies it will write (first duplicate wins) and returns 409 on a mismatch. Browser cookie-acceptance rules (public-suffix `Domain`, `__Host-`/`__Secure-` prefixes, `Secure`, `SameSite`) and stale scoped duplicates are not emulated, so such a cookie can surface after the redirect as a site/locale mismatch when the destination does not pin site/locale. Ordinary requests retain normal detection.

Destination validation runs before token refresh and uses the SDK's compiled `isDocument` metadata for the winning route; resource-route winners and `.data` transports are rejected. Paths that match no route are rejected too, unless the app has a document catch-all (the template's `_empty.$` splat), which accepts them and renders its 404. Category slugs named `resource` or `action` remain valid documents. Continuity uses that same winning route's parameters. Middleware publishes recovered cookies and returns a no-store 303 to the page, with basename applied once. Search text remains opaque. Recovery never derives authentication identity from the destination, adds identity query fields to it, or replays a preference write or login proof.

Authorization recovery for `POST /action/set-selected-store` also uses a no-store 303 document GET. It returns to a validated same-origin document Referer when available, otherwise the deployment root. Set/clear is never automatically repeated; a fresh read establishes the authoritative preference.

## Metadata cache and login cart handoff

Parallel consumers share request-local work. Exact-ID store metadata with an inventory ID can be reused for 60 seconds, with fixed expiry and at most 256 entries per server process. Preferences, stock, failures and missing stores are never cached. Set `serverExtension.storeLocator.storeMetadataCacheTtlSeconds` to `0` to disable reuse. Backend, organization, client, site, locale and a hashed authentication/session tuple isolate entries; raw tokens and request contexts are not retained. Login reconciliation validates metadata afresh. Shopper-context-enabled configurations disable reuse because evolving qualifiers are not exposed in router context.

A transfer authorization failure can leave basket ownership uncertain. Recovery refreshes the completed registered session once, verifies customer/session/site continuity, and reads the customer's basket list. It hydrates the captured guest basket only when that list authorizes the same ID; it never repeats the transfer or creates an empty replacement. Rejected recovery blocks authenticated dispatch; unconfirmed ownership blocks basket hydration/mutations, implicit creation and wishlist writes for that request. Late failures from old credentials cannot invalidate recovered credentials. An unconfirmed handoff retains the guest snapshot and warns the shopper to review their cart; a second authorization failure remains an auth error.

## Commerce Cloud setup

SLAS needs Shopper Stores access. Store selection needs no customer profile scopes or custom attributes.

## Selection workflow

POST `/action/set-selected-store` with `intent=set` and one opaque `storeId`, or `intent=clear` without an ID. The server derives customer identity and validates current-site store metadata; caller-provided names and inventory IDs are not authoritative. Direct requests require same-origin Origin, or same-origin Referer when Origin is absent. The selected-store cookie lasts 30 days.

Selecting or clearing the active store never writes the customer profile.

The account Store Preferences page shows the current store with a Change store action.

Unknown write outcomes require an explicit `intent=reconcile` read, never a repeated write. Reconciliation publishes validated current truth, including a different store or null when the native selection is also clear. An invalid native selection awaiting explicit recovery, or disagreeing store metadata, remains an error. Only a matching result in the still-open initiating chooser session emits its owned confirmation notification. Manual cancellation, a new chooser, and scope changes invalidate notification ownership.

Selection responses include server-owned `effects.storeSelection` and `effects.nativeContext`: `unchanged`, `committed`, `unknown`, or `reconciled`. Middleware repairs and action writes share request-scoped effects. Current catalog prices/offers, including Past Purchases and CMS product components, refresh after committed or reconciled native context; preference-only and confirmed pre-write refusals skip them. Unknown outcomes hold store-dependent reads until the existing reconciliation succeeds. Explicit metadata-only resource reads can skip pricing refresh; default expansions and unknown contracts stay conservative. Existing inventory refreshes continue for known outcomes. Historical order amounts retain a separate revalidation policy.

HTTP success and `shoppingContext` presence alone do not establish a qualification change. Basket GET remains hydration; calculation, basket consent and confirmed financial changes stay with their existing owners.

Confirmation closes the chooser and publishes canonical metadata together. Cart and checkout use a logical owner keyed by caller surface and pickup-store target, preserved across caller remounts within the chooser session and shopper/site generation. They claim their notification atomically once and call the existing mounted pickup hook; its PATCH, toast, and basket revalidation remain caller-owned. Same-store confirmation and header/account selection do not PATCH a basket. A cart item's first pickup gesture opens the chooser; after confirmation, a second pickup gesture performs the item update. The preference coordinator does not own basket transports, pending state, errors, or recovery.

The selected-store route has a narrow exception to the template's no-clientAction convention: its transport wrapper calls native `serverAction()` exactly once and maps recognized lost-response errors to an unknown preference outcome. Redirects, aborts, CSRF failures and unrelated errors retain native behavior.
