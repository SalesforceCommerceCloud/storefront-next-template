# Store selection and Shopper Context

| Configuration | Selection behavior |
| --- | --- |
| `features.shopperContext.enabled: false`, `storeSelection.cleanup: false` | Validate stores, persist the existing locator cookie and retain BOPIS behavior. No native Shopper Context requests. |
| `enabled: true`, `storeSelectionEnabled: false` | Keep generic URL qualifiers and cookie-based locator/BOPIS selection. |
| `enabled: true`, `storeSelectionEnabled: true` | Validate trusted mappings, update native qualification, then publish the selected-store cookie. |
| `storeSelectionEnabled: false`, `cleanup: true` | Drain store-owned native qualifiers before commerce reads. Nonempty baskets require the confirmed-change integration. |

## Configure trusted assignments

Set `features.shopperContext.enabled` and `features.shopperContext.storeSelectionEnabled` to `true`, then configure `features.shopperContext.storeSelection` in `config.server.ts`. Generic Shopper Context remains usable without opting in to store ownership; existing URL qualifiers keep their behavior. Canonical storefronts leave store ownership disabled. Map each site's stores to their native inventory list and the exact case-sensitive Commerce assignment values:

```typescript
storeSelection: {
    qualifierKeys: ['store'],
    storeValidationTtlSeconds: 30,
    storesBySite: {
        GroceryNext: {
            'store-a': {
                inventoryId: 'inventory-a',
                assignmentQualifiers: { store: 'store-a' },
            },
        },
    },
    cleanup: false,
}
```

The mapping is merchant data. Provision the inventory lists, store assignments and qualification rules in Commerce before enabling. The Store API's `inventoryId` must match the configured value. Every mapped store must supply exactly the configured qualifier keys. The [unit fixture](../src/extensions/store-locator/tests/fixtures/store-selection.json) includes two stores and group qualification; its identifiers are test doubles.

`storeSelection` can also be overridden as a JSON object with `PUBLIC__app__features__shopperContext__storeSelection`. `PUBLIC__app__features__shopperContext__enabled` enables generic Shopper Context; `PUBLIC__app__features__shopperContext__storeSelectionEnabled` opts store selection into native ownership. Both default to `false`. Neither variable is required to boot the app. Credentials stay in the existing server-side SCAPI/authentication infrastructure.

Successful Store API validation for ordinary restores is cached per process for `storeValidationTtlSeconds` (default 30 seconds; 0 disables; values outside 0–300 disable caching). The cache holds at most 1,000 entries and is partitioned by backend, organization/client, shopper/session, site/locale/currency, store and trusted mapping. Expiry is fixed from validation time. Missing stores and failures are not cached, and failed refreshes cannot reuse an older success. Explicit selection actions, controlled cleanup and missing/damaged native-context repair validate afresh. Merchant Store API overrides that vary within this scope must disable caching. Native readiness and authoritative basket checks are never cached by this optimization. This bounds store-data staleness to the configured TTL and is not a distributed consistency or authorization guarantee.

The selection policy, including every site's mappings, is stripped from browser configuration. The client receives the two enabled flags and the resolved current selection; the server retains the full policy.

## Selection contract

Use the existing `/action/set-selected-store` action with `storeInfo` JSON or an empty string to clear. The BFF resolves store names and inventory; browser-supplied assignment values are ignored and inventory mismatches are rejected. Native success precedes `Set-Cookie` and client selection updates. Errors do not activate the candidate.

The response and root loader expose `shoppingContext`: site, preparing store, inventory, committed context revision/time, selection origin, identity epoch and current-session explicit-choice lineage. Opt-in fulfillment-first entry also preserves fulfillment mode. The compatible `selectedStoreInfo` remains available to locator/BOPIS consumers.

Native context owns the enabled selection. The reserved custom qualifier `sfnextStoreSelection` records its revision and explicit clear, alongside the configured assignment keys. Unrelated source code, coupons, customer groups and custom/assignment qualifiers are preserved. URL and generic qualifier controls cannot change configured store keys.

Before dependent loaders, one request-scoped empty native PATCH retrieves authoritative state. This deliberately adds a native round trip per enabled request, rather than trusting a cookie TTL to prove that context still exists. Normal requests need no native GET. Only the specific `shopper-context-not-found` fault permits creation from validated creation defaults; PUT creation omits null qualifier dictionary entries, preserving clear metadata without persisting null values that can break dependent commerce reads. PUT returns no body, so creation is verified with one GET. Other native failures stop dependent commerce reads. For ordinary cookie-based selection, a Store API outage leaves the remembered cookie intact and renders without an active store; explicit selection still requires successful validation. This is not an atomic create-if-absent or a distributed write lock.

Known SDK token invalidation follows centralized auth recovery. Other failures use stable codes: upstream throttling returns 503 `STORE_CONTEXT_RATE_LIMITED`, temporary unavailability 503 `STORE_CONTEXT_UNAVAILABLE`, timeout 504 `STORE_CONTEXT_TIMEOUT`, and rejected server-generated upstream requests 500 `STORE_CONTEXT_REJECTED`. Valid upstream `Retry-After` is retained for throttling/unavailability; upstream bodies stay server-side. No failed or uncertain write is automatically retried by store selection.

Reconciliation failures on page loads and client navigation use the existing route error boundary. Selection actions retain structured failure responses; failures never publish a replacement selection. Store selection does not override route cache policies. Graceful partial browsing is a separate integration.

Restore resolves the remembered store ID against current Store API data and trusted mappings; stale cookie inventory/display values are replaced. Explicit selection requests with mismatched inventory are still rejected. A valid remembered store repairs expired context, including same-store selection. A native record repairs a missing/stale cookie after lost responses; an explicit native clear prevents an old cookie from resurrecting the choice. `storeChoiceSession` is an HttpOnly browser-session lineage cookie, independent of token refresh. The HttpOnly `storeChoiceRecord` preserves provenance across native expiry.

The session and record cookies are **unsigned, client-asserted preference metadata**. A matching session marker distinguishes an explicit preference from a remembered store for shopping behavior; it is not authenticated evidence of a user action. The marker includes site, version and issued time, with a 24-hour maximum age that passive reads do not renew. Malformed, oversized, expired or mismatched metadata is ignored. These checks do not prevent a shopper from changing their own preference or timestamps.

Preference metadata never authorizes store access, inventory/qualifier values, basket changes, checkout or account-default persistence. Native context remains authoritative while present. Missing-context repair independently validates the store and trusted mappings, rejects native conflicts and checks the actual baskets. Client-asserted origin, revisions and timestamps cannot bypass those checks. No additional signing secret is required; public and private SLAS clients follow the same preference contract. Neither cookie contains credentials.

Passive reconciliation writes selection/provenance cookies only when their values differ or a replica is missing. Successful explicit select/change/clear refreshes cookie expiry. Unchanged reads do not extend the one-year retention period.

If a committed store is deleted or its inventory mapping becomes invalid, commerce reads stop. An explicit selection action can clear it or replace it with a validated store after checking the shopper's actual baskets. Requests with product items still require confirmed-change recovery; unrelated actions cannot bypass reconciliation.

Recovery also requires the committed store's trusted assignment mapping to remain configured and any surviving native values to agree with it. Missing mappings or conflicting native qualifiers remain blocked; recovery cannot overwrite them.

## Basket-change integration

A native store change or clear checks the shopper's actual baskets, including when the basket cookie is absent. A basket with product items returns HTTP 409 and the SDK's `ConfirmedContextChangeRequired` contract (`STORE_CHANGE_CONFIRMATION_REQUIRED`, current selection, validated candidate). The active selection remains unchanged. A same-store repair backed by the committed native record does not switch stores. If native lineage is entirely missing and the basket has items, restoration stops with HTTP 409 and delegates recovery to the same confirmed-change integration; a cookie alone cannot authorize that transition.

The opt-in [whole-basket switching flow](#shared-shipment-assignment) consumes this handoff and publishes verified context and native calculation together. Without that opt-in, the handoff remains blocked. No browser `confirmed` flag bypasses the boundary, and BOPIS picker callbacks cannot directly switch native qualification. Account-default saving remains the separate `save-default-store` action.

Merchants using confirmed whole-basket switching route fulfillment changes through the shared locator. Other merchants retain their item/group controls. Single-item, set and bundle pickup adds validate the committed store and inventory where native qualification applies. Dismissing the picker keeps the basket unchanged; submission failures retain retryable feedback. Pending controls prevent duplicate submissions within one picker. Sequential native checks do not fence concurrent writes across tabs or server instances.

## Login and logout

Password, magic-link/OTP, social and passkey completion share `completeRegisteredLogin`. Password registration and post-order registration also reach it through their automatic password login. It captures source-basket presence before exchanging credentials, then reconciles selection before existing basket transfer/merge. Token refresh uses `updateAuth` and never creates explicit-choice provenance or saves a default.

Signup and post-order registration preserve reconciliation failures after account creation and authentication. Document login callbacks and page actions throw route responses so the error boundary renders recovery; resource actions return the original structured 409/503 handoff. All use private/no-store caching. These routes also trigger identity revalidation; a fresh explicit selection still owns resolving pending basket consent.

An explicit guest choice from `storeChoiceSession` wins at login. Otherwise read the site's native `preferredStoreId` with `getPreferredStoreId` (`getCustomer`, `expand=none`). A valid saved default becomes active; unset, malformed or deleted defaults return to the unselected entry state. Store/API/configuration failures remain errors. Account persistence is separate: reconciliation never calls `updatePreferredStoreId`, and neither does `set-selected-store`; only the explicit `save-default-store` action does (see the preferred-store doc).

A different store, clear, or missing native qualification with source/destination product items returns the shared `STORE_CHANGE_CONFIRMATION_REQUIRED` handoff before transfer or selection publication, in both modes. Source-basket presence remains guarded after authentication, including profile-read failures and retries. A different-store transfer still requires explicit consent and separate transition coordination before it can complete. Authentication may already have succeeded when reconciliation returns an error; retrying must not treat that as an empty guest basket.

Native mode persists the source-basket barrier before credential exchange; a failed write leaves authentication unchanged. After a failed guest exchange, retry rechecks the actual basket so emptying it clears the old guard. Matching replica metadata can retain a missing denial, but cannot override newer native lineage.

With a nonempty source basket, login must retain the source USID. A response whose JWT changes USID is rejected before registered credentials are published, in both modes. The existing identity remains active; in native mode its source guard survives preference-cookie loss. Cross-session basket migration requires shared durable recovery; a destination-context write followed by cookie fallback cannot establish that guarantee. Existing separate-source native records remain blocked for recovery without relabeling their qualification.

Recovery pages offer a clean GET retry and sign-out, warning that existing logout clears the basket. Retry never replays credentials or callback tokens and never supplies consent. Sign-out retains store intent and discards the old transfer barrier. Same-account credential renewal retains the active store and avoids reads with the invalidated old credential; destination-basket checks use the new credential. Authentication and account creation are logged before reconciliation can fail.

Successful identity reconciliation publishes a new context revision/identity epoch even for the same store. Basket transfer explicitly recalculates and replaces the request basket resource. Auth changes synchronously invalidate native helper, shopping-context and hydrated-basket snapshots; only an opaque basket lookup ID is retained for reauthorization by SCAPI with the new credential. This preserves the inherited basket during OTP registration without exposing old counts, prices or totals. Logout destroys the lookup hint as well. Native helpers and API read deduplication also vary by credential/identity. Commerce responses from a previous identity must not publish against the new revision/epoch.

Logout remains available during failed reconciliation. It preserves the remembered store ID, removes explicit registered provenance, and keeps the existing auth/basket destruction. The next fresh guest request validates that ID and reconciles only store-owned qualification; registered eligibility and unrelated native qualifiers are not copied from the old session.

The read helper is reused from the native preferred-store integration. Verify native `preferredStoreId` support and the configured confirmed-change flow on the target tenant; unit test doubles do not establish those capabilities. Store-specific open/closed/service rules are merchant policy; opt-in fulfillment-first entry currently follows BOPIS store/inventory validation.

## Optional fulfillment-first entry and city search

`features.storeEntry` is disabled by default. When enabled, `policy: 'soft'` (also the default when omitted) permits browsing and requests selection before a single-product add; its captured SKU, options and quantity resume after successful selection. Positive fractional quantities are preserved; the add action still validates native catalog minimums and increments before writing the basket. Set `policy: 'required'` to require a committed store/mode before displaying shopping pages.

Required entry gates the homepage, product/category/search, cart and checkout views, including initial server rendering, site-prefixed URLs, SEO URLs and the unprefixed root homepage alias. It keeps the normal header/footer and original URL, including query and fragment. Close, Escape or outside dismissal leaves a “Choose store to continue” view with a button to reopen the chooser. Success reveals the requested page and returns focus to its main content; arrival never creates an add intent. Help, legal and account routes remain accessible. Merchant routes can declare `handle.storeEntryRequired: true` or `false` to override the default route policy.

Both policies use existing BOPIS store/inventory validation. Delivery follows ordinary ship-to-address; selecting a store does not establish store-to-address coverage. The entry gate controls the rendered view; loaders retain their existing fetching behavior and server-side basket/context guards still apply. Nonempty-basket changes require the shared confirmed-change integration. The checkout order summary shows the committed shopping store and mode, with Change opening the shared locator. On mobile this row stays visible above collapsed totals. Rejected changes retain the current context and keep search/retry available.

Postcode and device-location searches use the existing Shopper Stores API. City search has no default provider and is disabled independently with `citySearchEnabled: false`; the form offers postcode/location search without a city option.

To add city search:

1. Implement [`searchStoresByCity`](../src/extensions/store-locator/lib/store-entry-services.server.ts) in the merchant-owned template. Its typed input supplies country, city, result limit and distance preferences; its output is the existing `ShopperStores.schemas['StoreResult']` shape.
2. Choose and document whether city input means matching recorded cities or searching near a resolved city. An indexed store directory or a geocoder followed by Shopper Stores can implement the contract. Radius preferences apply when the provider supports a geographic origin; omit distance when none is known.
3. Filter the authoritative source before limiting results. Do not copy a fixed boutique list, download the entire directory into the browser, or filter only an already-limited nearby-store response. Return an explicit empty `data` array for no matches and throw on provider failure. Honor the requested limit and return accurate result metadata.
4. Validate coverage of the merchant's directory, localization, limits and failure behavior, then set `features.storeEntry.citySearchEnabled: true`.

Enabling the flag alone does not install a provider: the stub returns HTTP 503 `CITY_LOOKUP_NOT_CONFIGURED`. Disabled city requests return HTTP 400 `CITY_SEARCH_DISABLED`. Provider calls and credentials stay server-side; the result list and selection continue through the existing locator and authoritative selection service. Fixture tests demonstrate the contract, not a production algorithm or validation at grocery scale.

## Safe browsing when reconciliation fails

If native Shopper Context reconciliation fails on a page `GET`/`HEAD` for home, search, `/p/*` or `/c/*`, the request renders catalog content instead of an error. `GET`s to the generic SCAPI client route (`/resource/api/client/*`, used by in-page fetchers such as a bundle's child inventory) degrade too, so a failed fetcher cannot replace a rendered page with the error boundary; the SCAPI guard still refuses every read that is not context-independent, and the route projects product and product-search responses (`getProduct`, `getProducts`, `productSearch`) the same way the page loaders do. Everything else (other resource routes, actions, cart, checkout, account) keeps the full error. `STORE_CONTEXT_AUTH_REQUIRED` never degrades. Flag-off behavior is unchanged.

| While degraded | Behavior |
|---|---|
| Prices, promotions, `priceRanges`, inventory, orderability, shipping, recommendations, `c_*` attributes | Stripped server-side; products carry `contextDegraded: true`. Unknown is shown as unavailable, never as zero stock or a default price. |
| Availability and promotions SCAPI clients, uncategorized SCAPI reads | Blocked with `CONTEXT_DEGRADED` (503). Only reads the non-personalized classifier approves (`personalized=none`) are allowed. |
| Einstein recommendations, search suggestions, Page Designer data components, local inventory | Not requested. A suggestions request already in flight when reconciliation first fails is refused by the SCAPI guard (`CONTEXT_DEGRADED`). |
| Add to cart, mini-cart pricing, checkout | Server-blocked. Auth, basket, selection cookie and native qualifiers are not changed by the degraded request. |
| Tracking-consent action | Allowed: consent is global to the shopper and needs no store context. |

The root loader exposes `contextReadiness` (`transient`, `conflict` or `pending-confirmation`, plus `retryAfter`); internal error codes and the remembered store id stay server-side. An unknown failure code degrades as `transient`: only context-independent catalog content is shown, and the SCAPI guard stays closed for everything store-dependent, including any request that expands `availability`, `shipping_methods` or `recommendations`. The banner offers **Try again**, a full page reload: the server reconciles again and responses from before the failure are discarded. Retry never confirms a pending store change, honors `Retry-After` (the disabled button shows the wait, for example "Try again in 30 seconds"), and is hidden for `conflict`. There is no automatic retry. Components use `useContextDegraded(product)`.

Limits:

- With native store selection on, root revalidates on every client navigation to another path (`shouldRefreshContextReadiness`), so the banner, retry and header follow readiness (ready → degraded → recovered) without a document reload. This adds one root loader run per navigation; the request's reconciliation call happens either way. The product marker still keeps stock and price UI correct on its own.
- Repair writes made earlier in the same request can precede the failure; the guarantee is no additional write after degradation.
- Whether `personalized=none` reads still succeed during a Shopper Context outage must be confirmed on the tenant.

## Disable and drain

1. Retain the complete qualifier key list and mappings. Set `storeSelectionEnabled: false` and `storeSelection.cleanup: true` (also set `enabled: false` if generic Shopper Context is no longer needed) during a controlled drain.
2. Reconciliation removes only owned keys and `sfnextStoreSelection`, even if the selected-store cookie was deleted. Drain cleanup precedes identity reconciliation. Failures stop commerce reads. A nonempty current or pending source basket stops with HTTP 409 until the confirmed-change integration resolves it; no silent repricing occurs.
3. Verify removal for active sessions and cover dormant sessions using the tenant's verified native expiry/operational cleanup policy before ending the drain. Keep normal traffic in maintenance if that policy cannot be established.
4. Set `cleanup: false` only after drain completion. Ordinary off-mode locator/BOPIS traffic then makes no native context calls.

Changing the flag, removing mappings or deleting a browser cookie alone never clears native qualifiers. Renaming/removing owned keys also requires draining their old names first.

Page Designer EDIT/PREVIEW page reads bypass selection reconciliation and do not publish a store. Merchants explicitly enabling `confirmedChanges` route whole-basket changes through the shared confirmed workflow. Otherwise, existing per-item and pickup-group controls remain available; native qualification integrity guards still apply. Locator failures retain results and provide distinct confirmation-required feedback, including the Luxury picker.

## Whole-basket switching is an explicit opt-in

| Configuration under `app` | Controls | Default |
| --- | --- | --- |
| `features.shopperContext.enabled` / `storeSelectionEnabled` | Native qualification / store ownership | Off |
| `features.localInventory.enabled` | Selected-list browsing availability and assigned-list basket stock checks | Off |
| `features.storeEntry.enabled` / `policy` | Entry prompting; `soft` permits browsing, `required` gates shopping pages | Off / `soft` |
| `features.shopperContext.storeSelection.confirmedChanges` | Explicit whole-basket store/mode switching | Omitted |
| `pages.cart.allowMixedFulfillment` | Allow pickup and delivery items together | `true`, including when omitted |

Enabling qualification or local inventory does not hide per-item/group fulfillment controls or require the whole-basket workflow. An owned pickup chooser validates its target without changing global qualification; its caller then validates and updates the pickup group. Basket availability follows each native line's inventory assignment. Native context ownership, authentication recovery and unsafe qualification-change guards still apply.

To enable the current whole-basket implementation, configure `confirmedChanges.strategy: 'sequential'` (the old `recoverable-sequential` spelling remains a compatibility alias), real `shippingMethodsByCurrency` IDs, native store selection, local inventory, and store entry. Set `pages.cart.allowMixedFulfillment: false`; mixed-enabled confirmed switching is rejected as an unsupported configuration. Server restrictions and the derived browser flag `features.shopperContext.confirmedChangesEnabled` use the same resolver. Do not set that derived flag yourself.

## Upgrading customized routes

Keep `withCommerceResponse` around customized PDP, category, search and checkout pages. It fences deferred content as well as critical prices when selection or shopper identity changes. Preserve the loader's `contextRevision` from the current verified shopping context; a cookie value or previous loader result cannot substitute for it.

```tsx
// Before
export default ProductPage;

// After (use the route's existing loading layout)
export default withCommerceResponse(ProductPage, <ProductSkeleton />);
```

Import `withCommerceResponse` from `@/extensions/store-locator/providers/commerce-response`, inside the Store Locator extension markers when the route supports extension removal. Preserve the existing scope checks when merging customized fetcher consumers too. New ref/options arguments on cart controls and fetcher helpers are optional; their existing call signatures remain valid.

## Shared shipment assignment

Grocery enables whole-basket switching and substitutions by default for its mapped GBP/USD methods and uses single-mode carts. Its demo payment policy opts into acknowledged reset of one verified unsubmitted `BASIC_CREDIT` selection; other payment states remain protected. Other verticals keep switching off and retain mixed-fulfillment defaults. Configure trusted store/inventory mappings and native currency-specific shipping methods before enabling the workflow elsewhere. When using another dataset, override `localInventory.inventoryListsBySite` and `shopperContext.storeSelection` together. Add native currency-specific shipping methods before enabling switching in another currency; no method is inferred. Native inventory-search verification remains a separate opt-in.

Per-item BOPIS, pickup-group changes, multi-address checkout, consolidation and opted-in whole-basket changes use the same shared template assignment executor. The template resolves owned destinations, canonical store data, applicable methods and aggregate inventory demand, then uses the existing SDK SCAPI clients to create/configure groups, move existing native lines, request native recalculation and verify readback. Existing line IDs, options and quantities are preserved. A basket still collects from one pickup store; multiple delivery recipients remain supported.

With the whole-basket policy enabled, item, ingredient-set and bundle adds inherit the server-verified committed store and mode. Before the first add, the same executor configures only the target group with its native method and, for pickup, the store address; existing lines are never reassigned. Configured groups need no additional setup writes. Policy-off BOPIS keeps its existing checkout-time initialization.

Moving pickup to delivery reuses an unambiguous existing delivery group or creates an addressless delivery group. It never copies the pickup address. Per-item BOPIS/multi-ship changes let the customer choose an existing recipient or a new address. Whole-basket switching currently requires at most one occupied delivery group; multiple-recipient baskets remain guarded until a recipient-selection workflow is added. Normal checkout address-book prefill and address validation remain; there is no additional address-confirmation field or forced-entry rule. Empty groups can be removed only when they contain neither products (including bonus items) nor gift certificates; the native default `me` group remains.

Cart and mini-cart substitution controls are shared by all commerce verticals. Known shortages use native site stock, explicit pickup inventory or a verified selected-store assessment; store selection and Shopper Context need not be enabled. The default replacement policy accepts the source product’s native primary category and its descendants, using native master categories when a variant has none. Secondary merchandising assignments alone do not qualify. Confirmation revalidates only the selected SKU, so changing search rank cannot reject an otherwise eligible choice. Category suggestions expand native master relationships into concrete, labeled variant SKUs. Configured-option replacement remains unsupported.

An open cart reuses its scoped stock review for 30 seconds on tab return. Changes made in another tab can remain visually stale until that interval expires and the tab returns; basket/store/identity changes observed in this tab and explicit Retry invalidate immediately. This presentation interval never authorizes payment or checkout: each native payment/order write checks current basket, context and stock afresh. Only overlapping reads within the same request and cancellation scope share an assessment; settled assessments are never reused at a later boundary. Empty completed review reads show a retryable error instead of indefinite loading. A store-change inspection runs only after an explicit radio retry, not after unrelated actions.

Single-address checkout consolidates only when purchased delivery items occupy multiple delivery groups. One ordinary delivery group needs no consolidation request; surviving native gift groups receive the submitted address separately. Failed required consolidation blocks address submission rather than writing an address to an unverified destination.

Opt-in whole-basket switching changes native store qualification separately from these shipment assignments. Available lines receive the destination inventory; unavailable lines retain identity and quantity for explicit review. Suggestions, Swap, Remove and Keep use fresh owner, basket, selected-store, destination-group and aggregate-stock checks. A historical switch journal does not authorize item resolution.

Native bundles move as whole families: component quantities already include the recipe quantity and share stock demand with loose items and other recipes. A component shortage retains the whole recipe, blocks checkout and offers whole-recipe removal or an explicit store selection. Ingredient substitutions and recipe Keep/quantity-repair controls are unavailable. Native prices and totals remain Commerce-owned. Configured-option replacement remains unsupported.

Commerce recalculates bonus eligibility during switching. Existing eligible gifts move to the destination shipment/inventory; native calculation can remove gifts whose qualification is lost, with an accessible notice after verified completion. Gift demand shares stock with purchased duplicates. An unavailable chosen gift offers explicit removal and the existing native gift picker; automatic gifts require another store or a change to the qualifying items. Gifts never use ordinary substitute or Keep actions. A complete purchased-basket move can temporarily leave gifts on the old group while they are reconciled; payment and order guards continue checking every line.

Existing basket payments stay guarded by default. A merchant may explicitly configure `confirmedChanges.unsubmittedCardProcessors`, for example `{ CREDIT_CARD: 'BASIC_CREDIT' }`, only after verifying that those method/processor combinations (including custom hooks) do not create provider sessions or authorize funds before order placement. A fresh native applicable-method read must match that policy. Only one masked card selection without provider/custom payment metadata can qualify. Wallets, authorization/provider references, gift-card tenders and split tenders remain guarded.

For an eligible basket card, switching first returns a read-only confirmation. The shopper can keep the current store or explicitly clear the basket selection and switch; saved account cards are untouched. Confirmation uses the existing authenticated same-origin POST with an explicit acknowledgement and the reviewed native state version. The server rechecks shopper/site ownership, context revision, store/mode, current basket and merchant payment eligibility; changed state requires a fresh confirmation. The version is only a stale-state check, not write authorization. No additional signing secret or signed consent token is required, and SLAS credentials remain exclusively for authentication. The browser cannot supply payment IDs, totals or a mutation plan. The new Shopper Context is saved and verified before clearing the card. If that save fails, the card remains selected. Deletion is inspected once after uncertainty, never replayed. If reset or a later switch step fails, fresh-state inspection shows the actual basket; the prior card selection is not restored and no provider cancellation is attempted.

## Uncertain writes and current-state inspection

The executor inspects native state once after an uncertain response and never blindly replays or rolls back a write. A lost calculation response cannot publish verified completion. The current request publishes a completed store change only after matching Commerce calculation and context/basket verification. Status GET cannot recover an old completed result or resume a stored plan.

After an interrupted request, shoppers see a short message and can select any eligible store radio again, including the checked store. That explicit choice inspects fresh native state, then submits a new operation for the selected store/mode using the observed version. There is no separate retry button. Payment reset still requires a separate explicit confirmation of the freshly reviewed state for that choice. Technical readback details stay out of selection feedback.

Closing the chooser discards an in-flight inspection. Stale shopper/site/revision responses cannot trigger a retry, and financial presentation and pending adds remain blocked until verified completion. If another writer emptied the basket, the same button offers a fresh document read.

Fresh reads detect observed conflicts; they do not fence concurrent native writers or provide a multi-resource transaction. Another tab or direct SCAPI writer can still change data between requests. Cross-USID login transfer recovery and external payment-session reconciliation retain their existing boundaries and are not supplied by this executor.

Shared cart assessment, native shipment assignment and payment-consent helpers live in `src/lib/cart/store-cart/`. They use the existing SDK SCAPI clients; merchants own and can customize these helpers alongside fulfillment policy and UI. Browser-safe assessment types are separate from the `.server.ts` modules. `applyBasketAssignments` does not authorize a store switch: its caller must validate the shopper, current basket/version, eligibility and consent, and supply fresh validated reads. Treat unknown `StoreCartError.code` values as unverified state.

When a basket card blocks a store change, **Review payment selection** can remove one native, unsubmitted `BASIC_CREDIT` selection after explicit confirmation. The server rereads ownership and the reviewed basket version before deleting the selection, then verifies purchased content and fulfillment. Saved account cards are untouched. Provider, tokenized, authorized and split payments stay protected. An uncertain response is inspected without replay; successful removal asks the shopper to select the store again. This does not enable automatic card clearing for merchants with an empty `unsubmittedCardProcessors` policy.

Fallback document links carry `format=document` so they also work on hosts that do not forward the browser’s `Accept` header. The parameter selects HTML only; all authentication, revision and mutation checks still apply.

### Native cross-product substitution capability

`pages.cart.nativeCrossProductReplacementVerified` defaults to `false` in every vertical. Discovery and submission then permit only concrete variations of the same native master. The documented item-update API does not establish support for unrelated products.

A merchant may enable this setting only for a tenant where cross-product PATCH and its hooks have been verified. The verified merchant deployment has earlier live evidence; that evidence does not enable the source default or establish a portable platform guarantee. The setting can be supplied as `PUBLIC__app__pages__cart__nativeCrossProductReplacementVerified=true`. Replacement still revalidates category, quantity, stock, ownership and native readback. No add/remove fallback or automatic retry is used.

Cart shortage and substitution controls require `pages.cart.enableSubstitutions: true` (default: false). This setting is independent of whole-basket switching; its checkout guards remain active without substitution controls. Same-master variants use the native item update contract. Unrelated category replacements additionally require `pages.cart.nativeCrossProductReplacementVerified: true` after verifying that behavior on the merchant’s tenant.
