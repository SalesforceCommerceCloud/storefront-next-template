# GraphQL BFF: Getting Started

GraphQL is available as a developer preview. GraphQL isn’t generally available unless or until Salesforce announces its general availability in documentation or in press releases or public statements. All commands, parameters, and other features are subject to change or deprecation at any time, with or without notice. Don’t implement functionality in production with these commands or tools.

## Introduction

GraphQL is a query language for APIs. A client sends one request to a single endpoint and says exactly which fields it wants, and the server returns JSON in that shape. Compared with REST, you make fewer round trips and get no unused fields. The server publishes a typed schema, so tools such as [GraphiQL](https://github.com/graphql/graphiql) and [Apollo Explorer](https://studio.apollographql.com/sandbox/explorer) can autocomplete and validate queries. Reads are **queries**; writes are **mutations**.

Here the GraphQL layer is a Backend for Frontend (BFF). It sits between the storefront (or any other client, such as a native app) and SCAPI. One GraphQL operation can fetch and combine data that would take several SCAPI calls. This implementation is provided **with the source code** in your project, so anyone can read and change it: schema, resolvers, rules and middleware. Because you own that code, prefer **non-intrusive techniques** to customize it, such as GraphQL fragments for your operations, and adding your own SDL and resolvers (`extend type`) in an extension instead of editing the existing ones. Fewer edits to the provided files means easier upgrades. It is a developer preview: the code is **not yet delivered as part of a release**, so you must create the storefront from the `main` branch (example in section 1).

> **Use GraphQL smartly.** Aggregation is the main performance lever, and it can backfire. One operation that pulls everything is only as fast as its slowest SCAPI call, and every extra field can add an upstream call. Aggregate what the page needs to render first, and use incremental delivery for the rest:
>
> - **`@defer`** marks a fragment as non-critical (inventory, pricing, promotions, ratings & reviews...). The server sends the main result first and the deferred parts as they resolve, so the page does not wait for the slowest field. A field selected only inside `@defer` is fetched by a second, wider request, so keep it out of the first.
> - Streaming works over `/api/graphql` and in process. Subscriptions and WebSockets are not supported; `@defer` and `@stream` are the only streaming. By default they are not allowed in mutations.
> - For React applications, combine this with the page's Suspense and loading-state patterns (`README-SUSPENSE.md`) so deferred data streams into the UI.

The GraphQL implementation has two parts:

| Part | What it is | Where it lives |
|---|---|---|
| **Engine** | Schema, resolvers, rules, middleware and in-process `execute`, called from loaders and actions | Part of the template code (`src/graphql/`) |
| **HTTP endpoint** | `/api/graphql`, `/api/graphiql`, the GraphQL guard and the headless session API `/api/v1/sessions/*` | An **extension**, `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` (`src/extensions/graphql-transport-http/`) |

As a dev preview, the extension is **not enabled by default** for storefront templates. It takes two steps: first **add** the extension when you create the web site (`sfnext create-storefront`), then **enable** it in `/src/extensions/config.json` (section 1). Both are required. Today the extension key controls both parts: switching it off removes the engine too, and you cannot keep `execute` while dropping the HTTP endpoints.

Deeper references (all under `src/extensions/graphql-transport-http/docs/`): `README-GRAPHQL.md`, `README-GRAPHQL-AUTH.md`, `README-GRAPHQL-CUSTOMIZATION.md`, `README-GRAPHQL-DEPLOYMENT.md`, `README-GRAPHQL-SECURITY.md`.

## 1. Enable it

The extension `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` is off by default for storefront templates (`defaultOn: false`, `enabled: false`).

Two steps, both required:

1. **Add the extension at creation time.** Select it in `sfnext create-storefront`. A project created without it has no GraphQL code at all. (In an existing generated project, add it with `sfnext extensions install`.)

   **Because the BFF is a developer preview, its code is not yet part of a release.** `create-storefront` must therefore generate from the `main` branch, not from the default release. Pass the branch with `-b` (`--template-branch`):

   ```bash
   pnpm dlx @salesforce/storefront-next-dev create-storefront -b main
   ```
2. **Enable it.** In `/src/extensions/config.json`, set the extension's `"enabled": true`. The dev server restarts on its own.

Enabling it gives you:

| Endpoint | Purpose |
|---|---|
| `/api/graphql` | The GraphQL endpoint (`POST` for queries and mutations, `GET` for queries) |
| `/api/graphiql` | GraphiQL explorer (dev tool, see below) |
| `/api/v1/sessions/*` | Headless session API: SLAS tokens as JSON |
| `execute` (in process) | Call the BFF from Storefront Next loaders and actions with no HTTP hop |

Then run `pnpm dev` (the endpoints are at `http://localhost:5173`). After adding your own operations, run `pnpm graphql:generate` or just save the file while `pnpm dev` runs.

## 2. GraphiQL

[GraphiQL](https://github.com/graphql/graphiql) is the standard in-browser IDE for GraphQL. It lets you write and run queries and mutations against the BFF, browse the schema in a documentation pane, get autocomplete and inline validation, and set HTTP headers (for example an `authorization` bearer token). It is the quickest way to explore the API and try an operation before using it in code.

> **GraphiQL is a development tool. Do not enable it on production sites.** It allows schema introspection, ignores the persisted-operations allowlist, accepts cookie sessions and skips the security headers on its page. That is why it is off by default outside the dev server (see the two gates below).

It lives at `/api/graphiql`. `/api/graphql` never serves it.

**Two gates, both must be open:**

| Gate | Rule |
|---|---|
| Build | The dev server always registers the route. A production build registers it only when built with `SFNEXT_GRAPHIQL=true` |
| Runtime | `security.graphql.allowGraphiql` must be true. Default: true only when `NODE_ENV` is exactly `development`. Otherwise the route answers `404` |

So with `pnpm dev` it just works. For any other build or deployment you must set both, deliberately:

```bash
SFNEXT_GRAPHIQL=true pnpm build    # build time
```

```ts
// config.server.ts
security: { graphql: { allowGraphiql: true } }
```

**How it differs from `/api/graphql`:**

- Runs the same engine: same limits, mutation guard, deadlines and error masking.
- Allows schema introspection (`/api/graphql` rejects `__schema` and `__type` in every environment). Its introspection has its own budget.
- Ignores the persisted-operations allowlist.
- Skips the security headers on the page itself (GraphiQL's inline scripts cannot carry the CSP nonce).
- Always accepts cookie sessions while it answers, whatever `allowCookieSessions` says.

**Authenticating in GraphiQL**, either way:

1. **Cookie (storefront with the HTTP transport on):** load any storefront page once so the browser holds a session cookie, then open `http://localhost:5173/api/graphiql` and run `{ __typename _ping }`. The site cookie from your page visit selects the site. The BFF itself never creates a cookie session.
2. **Bearer (always works, required on a BFF-only deployment):** get a token (section 4), then in GraphiQL's **Headers** pane add:

   ```json
   { "authorization": "Bearer <accessToken>" }
   ```

## 3. CORS (for example Apollo Explorer)

By default `/api/graphql` sends **no CORS headers**, so a browser app on another origin is blocked at the preflight. Allow an origin in `config.server.ts`:

```ts
export const DEFAULT_CORS_ALLOWED_ORIGINS: readonly string[] = [
    'https://studio.apollographql.com', // Apollo Sandbox / Explorer
    'https://app.example.com',          // your own browser app
];
```

Rules:

- Exact origins only: no `*` (it throws), no trailing slash. An empty list (the default) sends no CORS headers.
- A matching origin is echoed back with `Vary: Origin`.
- Allowed methods: `GET`, `POST`, `OPTIONS`. Allowed headers: `content-type`, `accept`, `authorization` and the `sfdc_*` context headers. Others are not allowed, in particular **`X-Site-Id`**: from a browser use `?site=` and `&lng=` in the URL instead.
- **Credentials are never allowed.** Cross-origin clients must authenticate with a bearer token; cookies are not an option.
- Bearer mutations skip the origin check. If a proxy changes the origin the server sees, list your public origin in `DEFAULT_MUTATION_ALLOWED_ORIGINS` (separate from CORS, and not implied by it), otherwise browser mutations answer `403 MUTATION_ORIGIN_FORBIDDEN`.

### Apollo Explorer, step by step

1. Add `https://studio.apollographql.com` to `DEFAULT_CORS_ALLOWED_ORIGINS` and restart.
2. Get a token **outside the browser** (section 4). Explorer cannot fetch one itself: the session API refuses any request carrying `Origin` or `Sec-Fetch-*` headers (`403 NOT_AUTHORIZED`), and that includes preflights.

   On a Mac, this command creates a guest SLAS token and copies `Bearer <token>` to the clipboard, ready to paste as the value of the `authorization` header:

   ```bash
   echo "Bearer $(curl -s -X POST 'https://<your-host>/api/v1/sessions?site=global&lng=en-GB' | jq -r .accessToken)" | pbcopy
   ```

   Change the URL to your server, for example `http://localhost:5173/api/v1/sessions`, and the `site` and `lng` values to the ones you use. Use the same `?site=` and `&lng=` on the Explorer endpoint. Requires `jq`; `pbcopy` is macOS only (on Linux use `xclip -selection clipboard`).
3. In Explorer, set the endpoint to `https://<your-host>/api/graphql` (add `?site=<id>&lng=<locale>` for any site other than the default).
4. In Explorer's **Headers**, add `authorization: Bearer <accessToken>`. Tokens last about 30 minutes (`expiresIn`); on `401 token_expired` refresh (section 4) and paste the new one.
5. **Schema:** `/api/graphql` rejects introspection, so Explorer cannot load the schema from the endpoint. Use the committed `schema.graphql` (upload it as the schema in Explorer's settings), or use `/api/graphiql` when you need live introspection.
6. Basket operations take a `basketId`: bearer requests do not track the basket, so pass the one that `addToCart` returned.

If the preflight still fails, check the `Access-Control-Allow-*` headers in the browser network tab. Anything beyond the allowed headers above is refused.

## 4. Authentication today

There is no OAuth 2.0 authorization flow yet. Today a caller is one of three kinds:

| Caller | How it authenticates |
|---|---|
| Storefront loader/action on the server | In-process `execute` with the page's own request context. No HTTP call, no token handling |
| Browser | Cookie session, which the storefront pages create. Refused on `/api/graphql` by default (`security.graphql.allowCookieSessions: false`), always accepted on `/api/graphiql` |
| Native app, script, Apollo Explorer, any client without a cookie jar | SLAS tokens from the session API, sent as `Authorization: Bearer <accessToken>` |

### How the bearer mode works

- The server mints and refreshes **SLAS tokens as JSON** through `/api/v1/sessions/*`, using the storefront's own SLAS client config. The tokens are SLAS's own, with no wrapping.
- `/api/graphql` decodes the token (it does **not** verify the signature; SCAPI verifies it on every call). No cookie is read or written.
- Errors from `/api/graphql`:

  | Response | Meaning | Client action |
  |---|---|---|
  | `401 authentication_required` | No bearer token and no allowed cookie session | Send a bearer token |
  | `401 invalid_token` | Malformed token | Start a new session |
  | `401 token_expired` | Access token expired | Refresh, retry |

- The session API is **cookie-free** and **refuses browsers** (`403` when `Origin`/`Sec-Fetch-*` is present, `415` for non-JSON `Content-Type`). Call it from a server, script or native client.
- The request selects the site, not the token: send the same `?site=` and `?lng=` on every call of a session.

SLAS configuration: `PUBLIC__app__commerce__api__clientId`, `PUBLIC__app__commerce__api__privateKeyEnabled`, and `COMMERCE_API_SLAS_SECRET` (server env only, needed for a private client).

### Session API reference

All routes are `POST` with a JSON body, `Cache-Control: no-store`.

| Route | Body in | Body out |
|---|---|---|
| `/api/v1/sessions` | none | token shape (guest) |
| `/api/v1/sessions/login` | `{ email, password, guestAccessToken? }` | token shape, plus `basketId` when `guestAccessToken` was sent |
| `/api/v1/sessions/refresh` | `{ refreshToken }` | token shape |
| `/api/v1/sessions/logout` | `{ accessToken, refreshToken }` | `204` |
| `/api/v1/sessions/passwordless/authorize` | `{ userid, guestAccessToken? }` | `202` (code sent to the customer) |
| `/api/v1/sessions/passwordless/token` | `{ code, userid, mergeGuestBasket? }` | token shape, plus `basketId` when `mergeGuestBasket` is `true` |
| `/api/v1/sessions/otp/request` | `{ email }` + `Authorization: Bearer` | `202` |
| `/api/v1/sessions/otp/verify` | `{ email, code }` + `Authorization: Bearer` | `{ "verified": true }` (no session) |

Token shape: `{ accessToken, refreshToken, idToken, expiresIn, refreshTokenExpiresIn, usid, customerId }` (expiries in seconds). Errors: `{ "error": { "code", "message" } }`.

### Refresh rules

1. Refresh on `401 token_expired`, or shortly before `expiresIn` elapses.
2. Replace both stored tokens.
3. Run one refresh at a time; there is no server-side session store or refresh lock.
4. Retry safe reads with the new token. Do not blindly replay writes.
5. Refresh `401` means the session is dead: start a guest session or sign in again. `429` or `5xx`: keep the session, retry with backoff.

### Storing tokens

Tokens are live SLAS credentials, not bound to this storefront. Keep them in secure storage (Keychain/Keystore), never log them or put them in URLs, use HTTPS only, and clear them on logout.

### Not covered

Social/federated login (needs a browser redirect flow), and browser clients on the session API. OAuth 2.0 support is planned and will replace this manual token handling for third-party clients.

## 5. Default schema reference

The default schema is generated into `src/graphql/generated/schema.graphql` (do not edit; run `pnpm graphql:generate`). Extensions can add types and fields with `extend type`. This chapter lists what the schema ships with.

Conventions: `!` is non-null, `[X!]!` is a non-null list. A `null` object field usually means SCAPI returned nothing for it. Money fields are `Float` in the basket or site currency. Inputs that take `basketId` use it **for bearer clients only**; cookie sessions use their own basket and ignore it.

### Root operations

| Type | Field | Purpose |
|---|---|---|
| `Query` | `_ping` | Health check, returns `true` |
| | `product(id)`, `products(ids)` | One or several products. Args: `inventoryIds`, `expand`, `allImages`, `imgTypes`, `perPricebook` |
| | `productRecommendations(id)` | Recommendations for a product |
| | `productSearch(q, refine, sort, limit, offset, …)` | Product search with refinements and sorting |
| | `category(id, levels)`, `categories(ids, levels)` | Categories and their sub-categories down to `levels` |
| | `basket(basketId)` | The session's basket, or `null` |
| | `customer` | The signed-in customer, `null` for a guest |
| | `consentSubscriptions` | Marketing consent subscriptions and per-channel status |
| | `shippingMethods(basketId)` | Shipping methods applicable to the basket |
| `Mutation` | `_ping` | Health check |
| | `addToCart`, `updateCartItem` | Add a product, or set a line's quantity (0 removes it) |
| | `applyCoupon`, `removeCoupon` | Apply a coupon code, or remove a coupon line |
| | `registerCustomer` | Register a customer. Does not sign in. Must be the only root field |
| | `updateCustomerProfile`, `updateCustomerPassword` | Update the profile; change the password (new tokens for bearer clients; must be the only root field) |
| | `createCustomerAddress`, `updateCustomerAddress`, `removeCustomerAddress` | Manage the address book |
| | `updateMarketingConsent` | Opt in or out of consent subscriptions (1 to 50 updates; partial failures are reported per result) |
| | `setCheckoutEmail`, `setShippingAddress`, `setShippingMethod`, `setPaymentCard` | Checkout steps, in this order |
| | `placeOrder` | Turn the basket into an order. Fails with `CHECKOUT_INCOMPLETE` naming the missing step |

Directives: `@defer` and `@stream` (incremental delivery, see the Introduction), and `@expand`, which maps a field to the SCAPI `expand` values it needs. Scalar: `JSON` (used by `customAttributes`). Enums: `ConsentChannel` (`EMAIL`, `SMS`, `WHATSAPP`) and `ConsentStatus` (`OPT_IN`, `OPT_OUT`).

### Product

| Object | Description |
|---|---|
| `Product` | A product: names, descriptions, `brand`, `type`, `price`, quantity rules, `primaryCategory`, `imageGroups`, variation data, `variants`, `inventory` / `inventories`, SEO fields (`pageDescription`, `pageMetaTags`, `slug`), price ranges, tiered prices, promotions and `customAttributes(keys)` (the `c_` properties; each must be enabled for SCAPI in Business Manager) |
| `ProductType` | Flags telling what kind of product it is: `item`, `master`, `variant`, `variationGroup`, `set`, `bundle`, `option` |
| `ProductCategory` | The product's primary category: `id`, `name`, `slug`, `parentCategoryTree` |
| `CategoryPathEntry` | One step (`id`, `name`, `slug`) of a category's path from the root |
| `PageMetaTag` | An SEO meta tag (`id`, `type`, `value`) |
| `PriceRange` | Min and max price in a pricebook |
| `TieredPrice` | Price for a minimum quantity in a pricebook |
| `ProductPromotion` | A promotion on the product: `promotionId`, `calloutMsg`, `promotionalPrice` |
| `Image` | An image: `link`, `disBaseLink` (base for Dynamic Imaging Service URLs), `alt`, `title` |
| `ImageGroup` | Images of one `viewType` (for example large, small), optionally tied to variation values such as a color |
| `VariationAttribute` | A variation axis such as color or size, with its `values` |
| `VariationAttributeValue` | One value of an axis: `value`, `name`, `description`, `orderable` |
| `VariationValue` | A `name` / `value` pair selecting a variant |
| `Variant` | A purchasable variant: `productId`, `orderable`, `price`, its variation values, tiered prices and promotions |
| `Inventory` | Stock for the site or a store: `orderable`, `ats` (available to sell), `stockLevel`, `backorderable`, `preorderable`, `inStockDate` |
| `Recommendation` | A recommended item with call-to-action text and URL |
| `RecommendationType` | The recommendation's type (`value`, `displayValue`) |

### Search and categories

| Object | Description |
|---|---|
| `ProductSearchResult` | A search page: `total`, `limit`, `offset`, `query`, `hits`, `refinements`, `sortingOptions` |
| `ProductHit` | One result: product id and name, `price`, `orderable`, `image`, `hitType`, represented products, image groups, variants, promotions and `customAttributes`. In `productSearch`, `orderable` is the only field that `@defer` can postpone; select every other field outside `@defer` |
| `ProductRef` | A reference to a product by `id` |
| `ProductSearchRefinement` | A filter (`attributeId`, `label`) and its `values` |
| `ProductSearchRefinementValue` | One filter value with `hitCount`, `presentationId` and nested `values` |
| `SortingOption` | A sort order (`id`, `label`) to pass as `sort` |
| `Category` | A category: names, SEO fields, `slug`, `image`, `thumbnail`, `parentCategoryTree` and sub-`categories` |

### Basket

| Object | Description |
|---|---|
| `Basket` | The cart: `basketId`, `currency`, subtotal, product, shipping, tax and order totals, `items`, `couponItems` |
| `BasketItem` | A line: `itemId`, `productId`, `productName`, `quantity`, `price`, `basePrice`, `shipmentId` |
| `CouponItem` | A coupon line: `couponItemId`, `code`, SCAPI `statusCode`, and `valid` (true when applied or no applicable promotion) |

### Customer and consent

| Object | Description |
|---|---|
| `Customer` | A registered customer: ids, `login`, `email`, names, phones, `gender`, `birthday`, `addresses` |
| `CustomerAddress` | An address-book entry, with `preferred` |
| `RegisterCustomerPayload` | Result of `registerCustomer`: the new `customer` (no tokens) |
| `UpdateCustomerPasswordPayload` | `updated`, plus `session` (new tokens) for bearer clients, `null` for cookie sessions |
| `SessionTokens` | SLAS tokens: `accessToken`, `refreshToken`, `idToken`, `expiresIn`, `refreshTokenExpiresIn`, `usid`, `customerId`. Store them securely and never log them |
| `ConsentSubscription` | A subscription: `subscriptionId`, `channels`, `title`, `subtitle`, `consentType`, `consentRequired`, `defaultStatus`, and per-channel `consentStatus` |
| `ConsentChannelStatus` | Status of a channel for a contact point (email address or phone number) |
| `ConsentSubscriptionResult` | Result of one update: its `status`, `success` and an `error` |
| `ConsentSubscriptionError` | An error `code` and `message` for one update |

### Checkout

| Object | Description |
|---|---|
| `CheckoutShippingMethods` | `defaultShippingMethodId` and the `applicableShippingMethods` |
| `CheckoutShippingMethod` | A method: `id`, `name`, `description`, `price` |
| `CheckoutAddress` | A shipping or billing address |
| `CheckoutShipment` | A shipment: `shipmentId`, `shippingAddress`, `shippingMethod` |
| `CheckoutPaymentInstrument` | A payment: method, `amount`, `maskedNumber` (the full number is never stored) and `cardType` |
| `CheckoutBasket` | The basket during checkout: email, totals, billing address, shipments and payment instruments |
| `CheckoutOrder` | The placed order: `orderNo`, `orderToken` (proof of ownership for a guest's order lookup), `status`, totals, addresses, shipments and payments |

### Inputs

Each mutation takes one input object, named after it: `AddToCartInput`, `UpdateCartItemInput`, `ApplyCouponInput`, `RemoveCouponInput`, `RegisterCustomerInput`, `UpdateCustomerProfileInput`, `UpdateCustomerPasswordInput`, `CustomerAddressInput`, `UpdateMarketingConsentInput` (with `ConsentSubscriptionUpdateInput`), `SetCheckoutEmailInput`, `SetShippingAddressInput` (with `CheckoutAddressInput`), `SetShippingMethodInput`, `SetPaymentCardInput` and `PlaceOrderInput`. `productSearch` takes `ProductSearchRefinementInput` (`attributeId` and `values`) in `refine`. Limits that apply to arguments are in `README-GRAPHQL.md` ("Defaults and limits").

For the exact fields and argument defaults, read `src/graphql/generated/schema.graphql`, or use `/api/graphiql` to browse it.

## 6. Before you ship

- Keep `allowCookieSessions` off unless the browser itself calls `/api/graphql`.
- Build without `SFNEXT_GRAPHIQL=true`, and leave `allowGraphiql` off, unless you decided otherwise.
- `DEFAULT_CORS_ALLOWED_ORIGINS` lists only origins you control (remove `https://studio.apollographql.com` in production).
- Consider [persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) and a dedicated BFF-only deployment for native apps.
- Full checklist: `README-GRAPHQL.md#before-you-ship`.
