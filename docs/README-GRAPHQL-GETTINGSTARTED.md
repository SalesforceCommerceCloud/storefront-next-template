# GraphQL BFF: Getting Started

> [!IMPORTANT]
> Requires `SFDC_EXT_GRAPHQL_SCHEMA`. GraphiQL and public GraphQL requests require `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`. Token examples use `SFDC_EXT_AUTH_SESSIONS`.

> [!IMPORTANT]
> GraphQL is available as a developer preview. GraphQL isn’t generally available unless or until Salesforce announces its general availability in documentation or in press releases or public statements. All commands, parameters, and other features are subject to change or deprecation at any time, with or without notice. Don’t implement functionality in production with these commands or tools.

Working on a storefront route? [Enable the schema extension](#1-enable-it), then [compare a SCAPI loader with a GraphQL loader](#from-scapi-to-graphql-in-a-loader). For an HTTP client, continue to [GraphiQL](#2-graphiql) after setup.

## Introduction

GraphQL is a query language for APIs. A client sends one request to a single endpoint and specifies exactly which fields it wants. The server returns JSON in that shape. The response includes the fields you select. The number of upstream calls depends on how the resolvers fetch them. The server publishes a typed schema, so tools such as [GraphiQL](https://github.com/graphql/graphiql) and [Apollo Explorer](https://studio.apollographql.com/sandbox/explorer) can autocomplete and validate queries. Reads are **queries**; writes are **mutations**.

Here, the GraphQL layer is a Backend for Frontend (BFF). It sits between the storefront (or any other client, such as a native app) and SCAPI. One GraphQL operation can fetch and combine data that would otherwise take several SCAPI calls. The implementation is provided **with the source code** in your project, so you can read and change the schema, resolvers, rules, and middleware. Because you own that code, use **non-intrusive techniques** to customize it. For example, use GraphQL fragments for your operations, and add your own SDL and resolvers (`extend type`) in an extension instead of editing the existing ones. Fewer edits to the provided files means easier upgrades. The BFF is a developer preview: the code is **not yet delivered as part of a release**, so you must create the storefront from the `main` branch (example in section 1).

> **Use GraphQL wisely.** Aggregation is the main performance lever, and it can backfire. An operation that pulls everything is only as fast as its slowest SCAPI call, and every extra field can add an upstream call. Aggregate what the page needs to render first, and use incremental delivery for the rest:
>
> - **`@defer`** marks a fragment as non-critical (for example, inventory, pricing, promotions, and ratings and reviews). The server sends the main result first and the deferred parts as they resolve, so the page doesn't wait for the slowest field. For a product, the catalog resolver can fetch deferred expansions in a shared follow-up request. Fields also selected eagerly remain in the initial response.
> - Streaming works over `/api/graphql` and in process. `@defer` and `@stream` are the only supported streaming methods. Subscriptions and WebSockets aren't supported. By default, `@defer` and `@stream` aren't allowed in mutations.
> - For React applications, combine incremental delivery with the page's Suspense and loading-state patterns (`README-SUSPENSE.md`) so deferred data streams into the UI.

Four extensions provide the BFF. Shopper sessions work independently of the three GraphQL extensions.

| Extension | What it provides |
|---|---|
| `SFDC_EXT_GRAPHQL_SCHEMA` | The engine: schema, resolvers, rules, middleware, and in-process `execute`, called from loaders and actions (`src/graphql/`). Both transports depend on it |
| `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` | `/api/graphql` and the optional `/api/graphiql` explorer |
| `SFDC_EXT_AUTH_SESSIONS` | Headless shopper sessions at `/api/v1/sessions` and its subroutes |
| `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` | `/api/graphql-remote`, which lets a storefront in another project run `execute` here |

A storefront that calls `execute` only from its own loaders and actions needs just the schema extension. You can remove a transport later and keep the schema and `execute`.

As a developer preview, the extensions aren't **enabled by default** for storefront templates. Select them when you create the storefront (`sfnext create-storefront`). The installer enables your selection.

Deeper references (all under `src/extensions/graphql-schema/docs/`): `README-GRAPHQL.md`, `README-GRAPHQL-AUTH.md`, `README-GRAPHQL-CUSTOMIZATION.md`, `README-GRAPHQL-INCREMENTAL-DELIVERY.md`, `README-GRAPHQL-DEPLOYMENT.md`, `README-GRAPHQL-EXECUTE.md`, `README-GRAPHQL-SECURITY.md`.

## 1. Enable it

The four extensions are off by default for storefront templates (`defaultOn: false`, `enabled: false`).

To configure a project, follow these steps.

1. **Add the extensions at creation time.** In the extensions prompt of `sfnext create-storefront`, select **GraphQL schema and engine (developer preview)**. To serve GraphQL over HTTP, also select **GraphQL HTTP transport (developer preview)**. To issue and refresh shopper tokens, select **Headless shopper sessions (developer preview)**. To let another project run `execute` here, select **GraphQL remote executor (developer preview)**. `create-storefront` adds the schema extension when you select a transport. A project created without them has no GraphQL code at all.

   **Because the BFF is a developer preview, its code isn't yet part of a release.** Therefore, `create-storefront` must generate from the `main` branch, not from the default release. Pass the branch with `-b` (`--template-branch`):

   ```bash
   pnpm dlx @salesforce/storefront-next-dev create-storefront -b main
   ```
2. **Check the build configuration.** In `src/extensions/config.json`, set `"enabled": false` for any installed extension to omit from this build. The build fails when an enabled transport depends on a disabled schema extension. The dev server restarts automatically.

When enabled, the extensions provide:

| Endpoint | Extension | Purpose |
|---|---|---|
| `/api/graphql` | HTTP transport | The GraphQL endpoint (`POST` for queries and mutations, `GET` for queries) |
| `/api/graphiql` | HTTP transport | GraphiQL explorer (dev tool, see below) |
| `/api/v1/sessions/*` | Headless shopper sessions | Headless session API: SLAS tokens as JSON |
| `/api/graphql-remote` | Remote executor | Lets a storefront in another project run `execute` on this deployment |
| `execute` (in process) | Schema | Call the BFF from Storefront Next loaders and actions with no HTTP hop |

Then run `pnpm dev`. The endpoints are at `http://localhost:5173`. After you add your own operations, run `pnpm graphql:generate`, or save the file while `pnpm dev` runs.

## From SCAPI to GraphQL in a loader

Suppose a product page needs a name, a price with its currency, and whether the shopper can order the product. Start by loading everything together. The two examples below are alternative loaders for the same `product.$id.tsx` route. Both return `{ product }`, so the component can keep reading `loaderData.product.name`.

This walkthrough requires only `SFDC_EXT_GRAPHQL_SCHEMA`. You can run the query in the loader without setting up GraphiQL, CORS or a separate BFF.

### Start with the SCAPI lookup

The template's product route uses `fetchProductById` from `src/lib/api/products.server.ts`. It calls `shopperProducts.getProduct` for you. Here is a smaller example that requests just the two expansions this page needs.

```ts
import { fetchProductById } from '@/lib/api/products.server';
import type { Route } from './+types/product.$id';

export async function loader({ context, params }: Route.LoaderArgs) {
    const product = await fetchProductById(context, params.id, {
        expand: ['prices', 'availability'],
    });
    if (!product) throw new Response('Not found', { status: 404 });
    return { product };
}
```

With SCAPI, you choose the expansions and the component reads the fields it needs from the product response. This example focuses on the successful lookup. In the template, the helper throws a normalized error for a SCAPI 404 and the route handles it.

### Select the same fields with `gql`

Replace the loader above with this one. The catalog resolver still calls SCAPI. It uses the selected fields to choose the expansions.

```ts
import { execute } from '@/graphql/execute.server';
import { gql } from '@/graphql/generated/in-process/gql';
import type { Route } from './+types/product.$id';

export async function loader({ request, context, params }: Route.LoaderArgs) {
    const { data } = await execute(
        { request, context },
        {
            query: gql(`
                query ProductOverview($id: ID!) {
                    product(id: $id) {
                        id
                        name
                        price
                        currency
                        inventory { orderable }
                    }
                }
            `),
            variables: { id: params.id },
        }
    );

    if (!data.product) throw new Response('Not found', { status: 404 });
    return { product: data.product };
}
```

1. **Write the operation with `gql`.** Give it a unique name such as `ProductOverview`. The build validates the query against the schema and replaces the `gql` call with a typed document. Writing the query makes no network request.
2. **Run it with `execute`.** Pass the loader's `request` and `context`. The query declares `$id: ID!`, a required product ID. Supply its value in `variables` so the same document works for every product.
3. **Read the selected fields.** The root field `product` gives you `data.product`. A missing product returns `null`. Only the selected fields appear in the generated product type. If a component also needs `brand`, add it to the selection.

| What the page needs | SCAPI loader | GraphQL loader |
|---|---|---|
| Product ID | Second argument of `fetchProductById` | `variables: { id: params.id }` |
| Price and currency | `prices` expansion | `price` and `currency` |
| Orderability | `availability` expansion | `inventory { orderable }` |
| Product passed to the page | SCAPI product | Selected fields from `data.product` |

### Try it and decide what can wait

Save the route while `pnpm dev` is running or run `pnpm graphql:generate`. Open the route with a product ID from your catalog. The page can read `product.price`, `product.currency` and `product.inventory?.orderable` immediately after either loader returns.

If the page needs all of those values before it renders, keep this query. If the name can render first, [defer pricing and availability independently](./README-GRAPHQL-INCREMENTAL-DELIVERY.md#build-a-product-page). The next example keeps the same product lookup and changes when the page receives each group of fields.

## 2. GraphiQL

[GraphiQL](https://github.com/graphql/graphiql) is the standard in-browser IDE for GraphQL. It lets you write and run queries and mutations against the BFF, browse the schema in a documentation pane, get autocomplete and inline validation, and set HTTP headers (for example an `authorization` bearer token). It's the quickest way to explore the API and try an operation before you use it in code.

> **GraphiQL is a development tool. Don't enable it on production sites.** It allows schema introspection, ignores the persisted-operations allowlist, accepts cookie sessions, and skips the security headers on its page. That's why it's off by default outside the dev server (see the two gates below).

GraphiQL is at `/api/graphiql`. `/api/graphql` doesn't serve it.

**Both gates must be open:**

| Gate | Rule |
|---|---|
| Build | The dev server always registers the route. A production build registers it only when built with `SFNEXT_GRAPHIQL=true` |
| Runtime | `security.graphql.allowGraphiql` must be true. Default: true only when `NODE_ENV` is exactly `development`. Otherwise the route answers `404` |

With `pnpm dev`, GraphiQL works without extra setup. For any other build or deployment, set both gates deliberately:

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
- Always accepts cookie sessions, regardless of the `allowCookieSessions` setting.

**Authenticate in GraphiQL** by using either method:

1. **Cookie (storefront with the HTTP transport on):** load any storefront page once so the browser holds a session cookie, then open `http://localhost:5173/api/graphiql` and run `{ __typename }`. The site cookie from your page visit selects the site. The BFF itself doesn't create a cookie session.
2. **Bearer (always works, required on a BFF-only deployment):** Get a token (section 4), then add this in GraphiQL's **Headers** pane:

   ```json
   { "authorization": "Bearer <accessToken>" }
   ```

## 3. CORS (for example Apollo Explorer)

By default, `/api/graphql` sends **no CORS headers**, so a browser app on another origin is blocked at the preflight. Allow an origin in `config.server.ts`:

```ts
export const DEFAULT_CORS_ALLOWED_ORIGINS: readonly string[] = [
    'https://studio.apollographql.com', // Apollo Sandbox / Explorer
    'https://app.example.com',          // your own browser app
];
```

Rules:

- Use exact origins only: no `*` (it throws an error) and no trailing slash. An empty list (the default) sends no CORS headers.
- A matching origin is echoed back with `Vary: Origin`.
- Allowed methods: `GET`, `POST`, `OPTIONS`. Allowed headers: `content-type`, `accept`, `authorization` and the `sfdc_*` context headers. Other headers aren't allowed, in particular **`X-Site-Id`**. From a browser, use `?site=` and `&lng=` in the URL instead.
- **The server doesn't allow credentials.** Cross-origin clients must authenticate with a bearer token; cookies aren't supported.
- Mutations from a browser must come from the BFF's own origin, or they return `403 MUTATION_ORIGIN_FORBIDDEN`. The BFF compares the request's `Origin` header (or the `Referer`'s origin when `Origin` is absent) with the origin of the request URL it sees. A missing or `null` origin is refused. Behind a proxy that changes the origin that the server sees, add your public origin to `DEFAULT_MUTATION_ALLOWED_ORIGINS` (exact origins, no wildcards). This setting is separate from CORS and isn't implied by it. Requests with a bearer token skip the check.

### Apollo Explorer, step by step

1. Add `https://studio.apollographql.com` to `DEFAULT_CORS_ALLOWED_ORIGINS` and restart.
2. Get a token **outside the browser** (section 4). Explorer can't fetch one itself: the session API refuses any request carrying `Origin` or `Sec-Fetch-*` headers (`403 NOT_AUTHORIZED`), and that includes preflights.

   On a Mac, this command creates a guest SLAS token and copies `Bearer <token>` to the clipboard, ready to paste as the value of the `authorization` header:

   ```bash
   echo "Bearer $(curl -s -X POST 'https://<your-host>/api/v1/sessions?site=global&lng=en-GB' | jq -r .accessToken)" | pbcopy
   ```

   Replace the URL with your server's URL, for example `http://localhost:5173/api/v1/sessions`, and replace the `site` and `lng` values with the ones you use. Use the same `?site=` and `&lng=` on the Explorer endpoint. The command requires `jq`. `pbcopy` is available only on macOS; on Linux, use `xclip -selection clipboard`.
3. In Explorer, set the endpoint to `https://<your-host>/api/graphql` (add `?site=<id>&lng=<locale>` for any site other than the default).
4. In Explorer's **Headers**, add `authorization: Bearer <accessToken>`. Tokens last about 30 minutes (`expiresIn`). On `401 token_expired`, refresh the token (section 4) and paste the new one.
5. **Schema:** `/api/graphql` rejects introspection, so Explorer can't load the schema from the endpoint. Use the committed `schema.graphql` (upload it as the schema in Explorer's settings), or use `/api/graphiql` when you need live introspection.
6. Basket operations take a `basketId`: bearer requests don't track the basket, so pass the `basketId` that `addToCart` returned.

If the preflight still fails, check the `Access-Control-Allow-*` headers in the browser network tab. Headers that aren't listed above are refused.

## 4. Authentication today

There is no OAuth 2.0 authorization flow yet. Today, a caller is one of three types:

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

- The session API is **cookie-free** and **refuses browsers** (`403` when `Origin`/`Sec-Fetch-*` is present, `415` for non-JSON `Content-Type`). Call it from a server, script, or native client.
- The request selects the site, not the token: send the same `?site=` and `?lng=` on every call of a session.

Set `PUBLIC__app__commerce__api__clientId` for SLAS. For a private client, also set `COMMERCE_API_SLAS_SECRET` on the server. Leave it unset for a public client.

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
3. Run one refresh at a time. There's no server-side session store or refresh lock.
4. Retry safe reads with the new token. Do not blindly replay writes.
5. A `401` on refresh means the session is dead: start a guest session or sign in again. For `429` or `5xx`, keep the session and retry with backoff.

### Storing tokens

Tokens are live SLAS credentials, not bound to this storefront. Keep them in secure storage (Keychain or Keystore), don't log them or put them in URLs, use HTTPS only, and clear them on logout.

### Not covered

This guide doesn't cover social or federated login (which needs a browser redirect flow) or browser clients on the session API. OAuth 2.0 support is planned and will replace this manual token handling for third-party clients.

## 5. Default schema reference

The default schema is generated into `src/graphql/generated/schema.graphql` (don't edit it; run `pnpm graphql:generate` to regenerate it). Extensions can add types and fields with `extend type`. This section lists what the schema ships with.

Conventions: `!` is non-null, `[X!]!` is a non-null list. A `null` object field usually means SCAPI returned nothing for it. Money fields are `Float` in the basket or site currency. Inputs that take `basketId` use it **for bearer clients only**; cookie sessions use their own basket and ignore it.

### Root operations

| Type | Field | Purpose |
|---|---|---|
| `Query` | `product(id)`, `products(ids)` | One or several products. Args: `inventoryIds`, `expand`, `allImages`, `imgTypes`, `perPricebook` |
| | `productRecommendations(id)` | Recommendations for a product |
| | `productSearch(q, refine, sort, limit, offset, …)` | Product search with refinements and sorting |
| | `category(id, levels)`, `categories(ids, levels)` | Categories and their sub-categories down to `levels` |
| | `basket(basketId)` | The session's basket, or `null` |
| | `customer` | The signed-in customer, `null` for a guest |
| | `consentSubscriptions` | Marketing consent subscriptions and per-channel status |
| | `shippingMethods(basketId)` | Shipping methods applicable to the basket |
| `Mutation` | `addToCart`, `updateCartItem` | Add a product, or set a line's quantity (0 removes it) |
| | `applyCoupon`, `removeCoupon` | Apply a coupon code, or remove a coupon line |
| | `transferBasket` | Move the guest basket to the signed-in customer, then reprice it |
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
| `SessionTokens` | SLAS tokens: `accessToken`, `refreshToken`, `idToken`, `expiresIn`, `refreshTokenExpiresIn`, `usid`, `customerId`. Store them securely and don't log them |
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
| `CheckoutPaymentInstrument` | A payment: method, `amount`, `maskedNumber` (the full number isn't stored) and `cardType` |
| `CheckoutBasket` | The basket during checkout: email, totals, billing address, shipments and payment instruments |
| `CheckoutOrder` | The placed order: `orderNo`, `orderToken` (proof of ownership for a guest's order lookup), `status`, totals, addresses, shipments and payments |

### Inputs

Each mutation takes one input object, named after it: `AddToCartInput`, `UpdateCartItemInput`, `ApplyCouponInput`, `RemoveCouponInput`, `RegisterCustomerInput`, `UpdateCustomerProfileInput`, `UpdateCustomerPasswordInput`, `CustomerAddressInput`, `UpdateMarketingConsentInput` (with `ConsentSubscriptionUpdateInput`), `SetCheckoutEmailInput`, `SetShippingAddressInput` (with `CheckoutAddressInput`), `SetShippingMethodInput`, `SetPaymentCardInput` and `PlaceOrderInput`. `productSearch` takes `ProductSearchRefinementInput` (`attributeId` and `values`) in `refine`. Limits that apply to arguments are in `README-GRAPHQL.md` ("Defaults and limits").

For the exact fields and argument defaults, read `src/graphql/generated/schema.graphql`, or use `/api/graphiql` to browse it.

## 6. Before you ship

- Keep `allowCookieSessions` off unless the browser itself calls `/api/graphql`.
- Build without `SFNEXT_GRAPHIQL=true`, and leave `allowGraphiql` off, unless you have a deliberate reason to enable them.
- Make sure `DEFAULT_CORS_ALLOWED_ORIGINS` lists only origins that you control (remove `https://studio.apollographql.com` in production).
- Consider [persisted operations](./README-GRAPHQL-CUSTOMIZATION.md#how-do-i-lock-the-bff-to-my-operations) and a dedicated BFF-only deployment for native apps.
- Full checklist: `README-GRAPHQL.md#before-you-ship`.
