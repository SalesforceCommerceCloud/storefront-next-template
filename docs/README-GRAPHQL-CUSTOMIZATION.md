# Customizing the GraphQL endpoint

> [!IMPORTANT]
> Requires `SFDC_EXT_GRAPHQL_SCHEMA`. Changes to the HTTP endpoints (`/api/graphql`, `/api/graphiql`) also require `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP`.

This guide is for developers who own a storefront generated from the template and want to change what its GraphQL endpoint exposes, allows, or costs.

Everything lives in `src/graphql` and is yours to edit. There's no package to fork. The engine that it runs on (schema composition, execution, loaders) comes from `@salesforce/storefront-next-runtime/graphql`. The typed-operation generator comes from `@salesforce/storefront-next-dev/graphql`.

To call the endpoint, see [README-GRAPHQL.md](./README-GRAPHQL.md). For headless and bearer-token clients, see [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md).

## Where do I change what?

| I want to... | Edit | Section |
|--------------|------|---------|
| Add a field, type, query or mutation | A new file in `schema/extensions/` plus `schema/extensions/index.server.ts` | [Add a field](#how-do-i-add-a-field) |
| Start from an SDL I already have, resolvers later | An extension with `typeDefs` only | [Start from your own SDL](#how-do-i-start-from-an-sdl-i-already-have) |
| Make a new `Product` field fetch the right SCAPI data | `@expand` on the field in your SDL | [Add a field](#how-do-i-add-a-field) |
| Remove or change a field clients may use | `schema.exceptions.json` (created by the build when it blocks), next to `schema.graphql` | [Breaking schema changes](#how-do-i-make-a-breaking-schema-change) |
| Call a backend that is not SCAPI | Your resolver | [Call a non-SCAPI backend](#how-do-i-call-a-non-scapi-backend-from-a-resolver) |
| Call a custom SCAPI API | `src/scapi/custom-clients.ts` (generated) | [Call a custom SCAPI API](#how-do-i-call-a-custom-scapi-api-from-a-resolver) |
| Change depth, alias, field or upstream-call limits | `DEFAULT_GRAPHQL_RULES` and `DEFAULT_OPERATION_MIDDLEWARE` in `config.server.ts` | [Limits and defaults](#how-do-i-change-the-limits-and-defaults) |
| Give some operations other depth, alias or field limits | `createLimitsRule` in `DEFAULT_GRAPHQL_RULES` | [Limits per operation](#how-do-i-set-limits-per-operation) |
| Change the request body size, the document token or length limit, the error caps or the deadline | `DEFAULT_MAX_REQUEST_BODY_BYTES`, `DEFAULT_MAX_PARSE_TOKENS`, `DEFAULT_MAX_SOURCE_LENGTH`, `DEFAULT_MAX_VALIDATION_ERRORS`, `DEFAULT_MAX_COERCION_ERRORS` and `DEFAULT_OPERATION_DEADLINE_MS` in `config.server.ts` | [Limits and defaults](#how-do-i-change-the-limits-and-defaults) |
| Allow another origin to send mutations or read responses | `DEFAULT_MUTATION_ALLOWED_ORIGINS` and `DEFAULT_CORS_ALLOWED_ORIGINS` in `config.server.ts` | [CORS and origins](#how-do-i-allow-another-origin) |
| Accept another request body type | `DEFAULT_ALLOWED_CONTENT_TYPES` in `config.server.ts` | [Request methods and content types](./README-GRAPHQL-SECURITY.md#request-methods-and-content-types) |
| Let another request or response header through | `DEFAULT_ALLOWED_REQUEST_HEADERS` and `DEFAULT_ALLOWED_RESPONSE_HEADERS` in `config.server.ts` | [Headers](#how-do-i-restrict-headers) |
| Log, authorize, time or lock operations | `middleware` in `getGraphqlEngine()` | [Add middleware](#how-do-i-add-middleware) |
| Reject operations by their shape | `rules` in `getGraphqlEngine()` | [Rules vs middleware](#rules-vs-middleware) |
| Run only a fixed set of operations over HTTP | `persistedOperations` in the `createGraphqlServer` call of `routes/api.graphql.ts` | [Lock the endpoint](#how-do-i-lock-the-bff-to-my-operations) |
| Return `c_` properties | `customAttributes(keys)` (built in) | [Custom attributes](#how-do-i-expose-custom-attributes) |
| Add a custom scalar | An extension, plus `scalars` in the Vite wrapper | [Custom scalars](#how-do-i-add-a-custom-scalar) |
| Add another batched loader | `context/loaders.server.ts` and `context/types.ts` | [Add a loader](#how-do-i-add-another-loader) |
| Replace how SCAPI clients or the session are built | `createClients`, `createSession` | [Override clients and session](#how-do-i-override-the-clients-or-the-session) |
| Add a Yoga plugin | the `plugins` array in the `createYoga` call of `createGraphqlServer` in `graphql.server.ts` (`/api/graphql` only), or in `createSharedYogaOptions` (also `/api/graphiql`); the template's own are in `plugins/` | [Yoga plugins](#how-do-i-add-a-yoga-plugin) |
| Have the compiler check my resolvers | `Resolvers<GraphqlContext>`, `RESOLVER_TYPE_IMPORTS` in `schema/resolver-mappers.ts` | [Type your resolvers](#how-do-i-type-my-resolvers) |
| Test an extension or middleware | A `*.test.ts` next to it | [Test your changes](#how-do-i-test-an-extension-or-middleware) |
| Connect Apollo, Hive, Mesh, SOFA (REST) or another GraphQL system | See the status table | [Other GraphQL systems](#how-do-i-connect-other-graphql-systems) |
| Remove the feature | `sfnext extensions remove`, and what it leaves | [Remove the feature](#how-do-i-remove-the-graphql-feature) |

File map of `src/graphql`:

| File or folder | Role |
|----------------|------|
| `config.server.ts` | Every storefront default: `DEFAULT_GRAPHQL_RULES`, `DEFAULT_OPERATION_MIDDLEWARE`, the two header allowlists and the two origin lists. Start here to change a setting |
| `engine.server.ts` | The engine, independent of any transport: `createGraphqlEngine(options)` (schema, rules, middleware, clients, session; the full option list) and `getGraphqlEngine()` (the shared instance that HTTP, GraphiQL and `execute` run on, where you pass options) |
| `graphql.server.ts` | The HTTP adapter: `createGraphqlServer(engine, { endpoint, persistedOperations })`; Yoga's own settings are in `createSharedYogaOptions` (every instance over the engine) and in its `createYoga` call (this instance only). `routes/api.graphql.ts` creates the shared instance over `getGraphqlEngine()` |
| `execute.server.ts` | `execute()` for in-process calls, and the executor behind it |
| `types.ts` | `GraphqlEngineOptions`, `GraphqlServerOptions` and the other types of the server and of in-process results |
| `schema/` | Everything the schema is made of: `schema.server.ts` (`createGraphqlSchema`), `types.ts` (`SchemaExtension` and the SCAPI types resolvers work on), `schema-module.server.ts` (the entry the code generator loads to print the schema), `resolver-mappers.ts` (see [Type your resolvers](#how-do-i-type-my-resolvers)) |
| `schema/extensions/` | The API itself. `index.server.ts` default-exports the one list of extensions, and holds the template's own: `catalog`, `cart`, `coupon`, `customer`, `consent`, `checkout`, `session-tokens`. Edit them like your own and add yours to the list |
| `context/` | One file per member of the resolver context, and `context.server.ts` puts them together per request (`authentication` is the request's `scapiAuthenticationContext`): `site-context.server.ts`, `session.server.ts` (`GraphqlSession` for cookie and bearer callers), `loaders.server.ts` (per-request product loader), `upstream.server.ts` (`createUpstream`: the view of one operation over its clients' `stats`; it backs `context.upstream`: `calls(scope)` since the operation began, `limit(max, scope)` through a guard that refuses the call over the limit). `types.ts` has `GraphqlContext` and `GraphqlServices` |
| `scapi/` | How GraphQL maps onto SCAPI: `errors.server.ts` (SCAPI-to-GraphQL error mapping and helpers for resolvers), `expansions.server.ts` (derives the SCAPI `expand` values from the selected fields and their `@expand` directives), `custom-attributes.server.ts` (selection of `c_` properties) |
| `rules/` | Validation rules, which judge the query text before anything runs: `limits.server.ts`, `mutations.server.ts`. `DEFAULT_GRAPHQL_RULES` is built from them |
| `middleware/` | Operation and field middleware, which wrap what runs: `limits.server.ts` (`createUpstreamCallLimit`, `createOperationDeadline`), `logging.server.ts` (`createOperationLogging`), `tracing.server.ts` (`createOperationTracing`). `types.ts` has the middleware types |
| `plugins/` | The Yoga plugins of the HTTP endpoint (they do not apply to `execute()`): `engine.server.ts` (rules, introspection rejection, parser token cap, abort, deadlines), `mutation-guard.server.ts`, `content-type-guard.server.ts`, `cors.server.ts`, `yoga-logging.server.ts` (Yoga's own log lines), `phase-timing.server.ts` (parse, validate and context durations) and `persisted-rejection.server.ts`. The guards and CORS share `origins.server.ts`, `content-type.server.ts` and `rejection.server.ts` |
| `generated/` | Output of the generator: `schema.graphql`, `in-process/`, `http/`, `persisted-operations.json`, `resolver-types.ts`, `effect-types.ts`. Do not edit |
| `__fixtures__/` | Test helpers; excluded from operation discovery |
| `*.test.ts` | One per module, next to it; copy their patterns |

Every exported type lives in the `types.ts` of its folder; the other modules export values only.

The HTTP and remote-executor extensions import these exports from `src/graphql`. Keep them when you edit the files:

| Export | File | Used by |
|--------|------|---------|
| `getGraphqlEngine` | `engine.server.ts` | HTTP |
| `createGraphqlServer`, `createSharedYogaOptions` | `graphql.server.ts` | HTTP, remote executor |
| `GraphqlEngine`, `GraphqlServerContext` | `types.ts` | HTTP, remote executor |
| `forwardedSessionContext` | `context/session.server.ts` | remote executor |
| `EXECUTOR_GUEST_SESSION_HEADER` | `execute/headers.server.ts` | remote executor |
| `GraphqlExecutorState` | `execute/types.ts` | remote executor |
| `GraphqlEffects` | `generated/effect-types.ts` | remote executor |

The route itself is `src/extensions/graphql-transport-http/routes/api.graphql.ts`. It sets `Cache-Control: no-store` on every response.

### SDK or template?

| Concern | Lives in | Configure through |
|---------|----------|-------------------|
| `createEngine`, `createInProcessExecutor`, `composeSchema` (`@salesforce/storefront-next-runtime/graphql`) | Runtime package | `createGraphqlEngine` options |
| `graphqlOperationsPlugin`, `generateGraphqlOperations`, `syncSchemaFile` (`@salesforce/storefront-next-dev/graphql`) | Dev package; `storefrontNext()` registers the plugin | `vite-plugins/graphql-operations.ts` (the `graphql` option of `storefrontNext()`) |
| Extensions, resolvers, rules, middleware, loaders, error mapping | Your project (`src/graphql`) | Edit the files |

The next build, `sfnext dev` run or `pnpm graphql:generate` refreshes the generated schema and operations.

## How do I customize the OAuth basket merge?

Edit `src/extensions/graphql-transport-http/lib/oauth/basket-merge.server.ts` in the generated BFF. `mergeOAuthBasket(context)` defaults to `mergeBasket(context)` from `src/lib/api/basket.server.ts`. It runs after guest verification and successful code redemption with the registered shopper context. Preserve Commerce authorization when replacing it, and return a basket with its ID or `undefined` when there is none. Errors yield authenticated tokens with `basket_merge_status: "failed"`. `currentBasket` resolves the bearer shopper through SCAPI; explicit basket IDs remain supported and are authorized by SCAPI.

## How do I add a field?

Write an extension, which is SDL plus resolvers, in its own file. Then add it to the list in `schema/extensions/index.server.ts`. The template's own extensions are also entries of that list. To drop that part of the API, remove the entry. The example adds a loyalty lookup from an external API, a basket item count from SCAPI, a "cheapest of" query on the product loader, and a computed `Product` field.

```ts
// src/graphql/schema/extensions/loyalty.server.ts
import { badInput, orNullIfBasketGone } from '@/graphql/scapi/errors.server';
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';

const LOYALTY_API = 'https://loyalty.example.com';

const resolvers: Resolvers<GraphqlContext> = {
    Query: {
        // Session: who is asking. Backend call: any fetch, tied to the request signal.
        loyaltyTier: async (_root, _args, { session, signal }) => {
            const customer = await session.customer();
            if (!customer) return null;
            const response = await fetch(`${LOYALTY_API}/tiers/${encodeURIComponent(customer.customerId)}`, {
                signal,
            });
            if (response.status === 404) return null;
            if (!response.ok) throw new Error(`Loyalty API answered ${response.status}`);
            return (await response.json()) as { name: string; pointsToNext: number | null };
        },
        // SCAPI: the typed clients, already authenticated for this request.
        basketItemCount: async (_root, { basketId }, { scapi, session }) => {
            const id = session.basketId(basketId);
            if (!id) return 0;
            const response = await orNullIfBasketGone(
                scapi.shopperBasketsV2.getBasket({ params: { path: { basketId: id } } })
            );
            return response?.data?.productItems?.reduce((sum, item) => sum + (item.quantity ?? 0), 0) ?? 0;
        },
        // Loaders: batched and cached per request.
        cheapestProduct: async (_root, { ids }, { loaders }) => {
            if (ids.length < 1 || ids.length > 24) badInput('ids must hold 1 to 24 ids');
            const products = await loaders.product.loadMany(ids.map((id) => ({ id, query: { expand: ['prices'] } })));
            return (
                products
                    .filter((product) => product !== null)
                    .sort((a, b) => (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY))[0] ??
                null
            );
        },
    },
    Product: {
        pointsEarned: (product) => Math.floor(product.price ?? 0),
    },
};

export const loyaltyExtension: SchemaExtension = {
    name: 'loyalty',
    typeDefs: /* GraphQL */ `
        type LoyaltyTier {
            name: String!
            pointsToNext: Int
        }

        extend type Query {
            loyaltyTier: LoyaltyTier
            basketItemCount(basketId: String): Int!
            cheapestProduct(ids: [ID!]!): Product
        }

        extend type Product {
            "Whole currency units of the price."
            pointsEarned: Int! @expand(product: ["prices"])
        }
    `,
    resolvers,
};
```

```ts
// src/graphql/schema/extensions/index.server.ts
import { loyaltyExtension } from './loyalty.server';
// ...the existing extension imports

const extensions: readonly SchemaExtension[] = [
    catalogExtension,
    // ...the other extensions
    loyaltyExtension,
];

export default extensions;
```

Run `pnpm dev`, `pnpm graphql:generate`, or a build. `generated/schema.graphql` gains the new fields, so `gql('...')` operations that select them are typed. `generated/resolver-types.ts` is regenerated in the same run. Until then, the resolver map doesn't type-check, because `Resolvers` doesn't know the new fields yet. Query the new fields:

```graphql
{ loyaltyTier { name pointsToNext } basketItemCount cheapestProduct(ids: ["a", "b"]) { id pointsEarned } }
```

An extension is `{ name?, typeDefs, resolvers? }`; you can leave out `resolvers` and add it later ([Start from your own SDL](#how-do-i-start-from-an-sdl-i-already-have)). Always set `name`. Errors cite it, and an unnamed extension is reported as `extension #N`, its position in the list. SDL can use `extend type Query`, `extend type Mutation`, and `extend type Product`. Extensions in `src/extensions/*/graphql` aren't discovered automatically. Import each extension into the list.

The list is a module of its own because the engine (`getGraphqlEngine()`) and the schema module (`schema/schema-module.server.ts`, loaded by the build and `sfnext dev` to print `generated/schema.graphql`) both build the schema from it, so the typed operations always match the running schema.

### Which context do resolvers get?

| Field | What it is |
|-------|------------|
| `transport` | `'http'` for a request to `/api/graphql`, `'in-process'` for `execute()` from a loader or action that runs here, `'executor'` for an operation that a storefront runs on this deployment through `/api/graphql-remote` |
| `scapi` | Typed SCAPI clients for this request, including your custom clients |
| `authentication` | Where the request's SCAPI credentials come from: the cookie session (`{ type: 'session' }`) or the bearer token the GraphQL guard accepted (`{ type: 'bearer', token, contextHeaders? }`) |
| `session` | `basketId(explicit?)`, `apply(effect, payload)`, `isRegistered()`, `customer()`, `signIn()` |
| `loaders` | `product.load`, `product.loadMany` (see [Loaders](#how-do-loaders-work)) |
| `upstream` | `calls(scope?)`: the upstream calls made since this operation began. `limit(max, scope?)`: caps them for the rest of the operation; the strictest limit wins. `scope` is `'request'` (default: every call of the request's clients) or `'operation'` (only the operation's own) (see [Cap upstream calls](#how-do-i-cap-upstream-calls-per-request)) |
| `siteContext` | `{ site, locale, currency }` of the request: the site-context objects and an upper-case ISO 4217 code. `scapi` is already bound to this site and locale; use `siteContext` for site-aware logic outside SCAPI, such as a per-site backend URL or a locale-specific CMS lookup |
| `logger` | Request-scoped logger |
| `request` | The incoming request without cookies or authorization headers and without a body |
| `signal` | Aborts on client disconnect or on `abort()`, which includes the abort of `createOperationDeadline` |
| `abort` | Ends the whole operation |

In a bearer session `session.basketId(explicit)` returns the id the client sent, when it matches `^[A-Za-z0-9_-]{1,64}$`; in a cookie session it returns the tracked basket and ignores `explicit`.

Resolvers are your code and are trusted. Don't authorize from a bearer token's claims without a SCAPI call, because the claims are decoded, not verified.

### How do I type my resolvers?

Type the resolver map as `Resolvers<GraphqlContext>`. The compiler then checks field and type names, argument types, the parent value, return values and the context against the composed schema:

```ts
import type { Resolvers } from '@/graphql/generated/resolver-types';
import type { GraphqlContext } from '@/graphql/context/types';

const resolvers: Resolvers<GraphqlContext> = {
    Query: {
        // `args` is { ids: string[] }; a typo in a field or argument name fails `pnpm typecheck`
        cheapestProduct: async (_root, { ids }, { loaders }) => { /* ... */ },
    },
};
```

`generated/resolver-types.ts` is written by `pnpm build`, `pnpm graphql:generate` and `sfnext dev` from the same schema as `schema.graphql`, so a new field in your SDL is typed after the next run. Commit it. `pnpm graphql:check` and the CI check "Build leaves the working tree clean" catch an outdated file. `vite-plugins/graphql-operations.ts` passes `file` and `RESOLVER_TYPE_IMPORTS` as the `resolverTypes` option:

| `resolverTypes` option | Use |
|------------------------|-----|
| `file` | The output file |
| `contextType` | `module#Export` of the context type; `@/graphql/context/types#GraphqlContext` |
| `mappers` | GraphQL object type to the type its resolvers work on, as `module#Export`. Without one, a resolver for `Basket` must return the GraphQL shape; with `Basket: '@/graphql/schema/types#ScapiBasket'` it receives and returns the SCAPI basket |
| `enumValues` | GraphQL enum to the type of its internal values, for enums whose resolver map translates (`{ EMAIL: 'email' }`) |

The template maps the types its extensions resolve from SCAPI data (basket, customer, product, search, checkout) in `RESOLVER_TYPE_IMPORTS`, with the aliases in `src/graphql/schema/types.ts`. For your own type that wraps a SCAPI response, add the alias and a line to `RESOLVER_TYPE_IMPORTS.mappers`. An entry for a type or enum that the schema doesn't define is ignored, so removing an extension leaves its entries harmless. Module paths are written into the generated file as given: use `@/` aliases.

What the compiler does not check:

- A field without a resolver. Every entry is optional, so a forgotten resolver is not a compile error. At run time a `Query` or `Mutation` field without one fails with `NOT_IMPLEMENTED`; a field below the root follows [the rule below](#how-do-i-start-from-an-sdl-i-already-have).
- Which extension a resolver belongs to. The map is typed against the whole schema; the startup check in [What fails at startup?](#what-fails-at-startup) covers ownership.
- A parent property the mapped SCAPI type allows through an index signature.

The resolver types need `@graphql-codegen/core`, `@graphql-codegen/typescript` and `@graphql-codegen/typescript-resolvers` as dev dependencies; the template has them. To stop generating, drop `resolverTypes` from the plugin call, delete `generated/resolver-types.ts`, and change the `Resolvers` annotations of the extensions (they import `generated/resolver-types`), for example to `IResolvers<unknown, GraphqlContext>` from `@graphql-tools/utils`.

### A `Product` field needs SCAPI data it does not have yet

Product fields are filled from one SCAPI product request. Which `expand` values that request uses is derived from the fields the operation selects and the `@expand` directive on each field. A new `Product` field that reads data behind an expansion must declare it, or the data is absent:

```graphql
extend type Product {
    pointsEarned: Int @expand(product: ["prices"])
}
```

The `product` argument applies when the field is reached from `product` or `products`. The `search` argument applies when the field is reached from `productSearch`. A field that's reachable from both names both (`price: Float @expand(product: ["variations", "prices"], search: ["variations", "prices"])`). With `{ product(id: "a") { id pointsEarned } }`, the SCAPI call carries `expand: ['none']` without the directive and `expand: ['prices']` with it. Fields of nested types work the same way.

The directive is a requirement only. It counts when the field is selected, including through aliases, fragments, `@skip`, and `@include`. The directive is read on object-type fields. On an interface field, it fails at startup, so declare it on the implementing object type. A selection through the interface then asks for what each implementation needs.

| Export | Use |
|--------|-----|
| `@expand(product, search)` | Declared in the base schema; names the expansions a field needs |
| `expansionRequirements(schema)` | The directives of a schema as `{ product, search }` maps keyed `Type.field`, cached per schema |
| `PRODUCT_EXPANSIONS`, `SEARCH_EXPANSIONS` | The allowed values |
| `planProduct(info, explicit)` | Derives the expansions for a resolver that returns `Product` |
| `walkSelection`, `normalizeExpansions` | The same for other roots (see `productSearch` in `schema/extensions/catalog.server.ts`); `normalizeExpansions` sorts alphabetically |

Product expansions: `none`, `availability`, `bundled_products`, `enrichment`, `images`, `links`, `options`, `page_meta_tags`, `prices`, `primary_category`, `promotions`, `recommendations`, `set_products`, `shipping_methods`, `slug`, `variations`. Search expansions: `none`, `availability`, `custom_properties`, `images`, `page_meta_tags`, `prices`, `promotions`, `represented_products`, `slug`, `variations`. The request lists them sorted alphabetically, so the same set always sends the same `expand`.

For `product` and `products`, a field selected only inside `@defer` stays out of the first request and is served by a second, wider one made at most once. `productSearch` defers only `ProductHit.orderable`; every other field's expansions, including `Variant.orderable` and `VariationAttributeValue.orderable`, go into the first request, so select those outside `@defer`.

A `Product` field you compute in a resolver, like `pointsEarned`, works the same way: selected only inside `@defer`, its resolver receives the product from the second request, so `price` is there.

A resolver that loads products itself (like `cheapestProduct` above) asks for what it needs with `query: { expand: [...] }`; `@expand` applies to the built-in `product`, `products` and `productSearch` roots.

### How do I report errors from a resolver?

Helpers in `scapi/errors.server.ts`:

| Helper | Use |
|--------|-----|
| `badInput(message)` | Throws a `BAD_USER_INPUT` error for invalid arguments |
| `orNullIfBasketGone(promise)` | Resolves `null` when SCAPI answers 404 or 403 for a basket that no longer exists |
| `isBasketGone(error)`, `asMissingBasket(...)` | The same test and conversion for your own flow |
| `mapScapiError(error)`, `scapiErrorCode(status)`, `isScapiClientError(error)` | Convert or classify an `ApiError` |
| `withScapiErrors`, `mapResolverErrors` | Wrappers that map thrown SCAPI errors |

You don't need to call the wrappers, because `mapResolverErrors` wraps every resolver of every extension. A SCAPI `ApiError` thrown from an extension resolver reaches the client as a coded error with a fixed message and `extensions.scapi.status`:

| SCAPI status | `extensions.code` |
|--------------|-------------------|
| 400 | `BAD_REQUEST` |
| 401 | `UNAUTHORIZED` |
| 403 | `FORBIDDEN` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT` |
| 422 | `UNPROCESSABLE` |
| 429 | `RATE_LIMITED` |
| other 4xx | `BAD_REQUEST` |

Any other thrown error is masked as `Unexpected error.`. To send your own code, throw a `GraphQLError` with `extensions: { code: '...' }`.

### What fails at startup?

A schema where no extension adds a `Query` field fails when the schema is built, because GraphQL requires at least one. Keep an extension that declares `extend type Query`. A `Mutation` type is optional.

Two sources implementing the same `Type.field` resolver fail when the schema is built:

```
Resolver conflict: Query.product is implemented by both "catalog" and "mine".
```

A source that resolves a field its own SDL neither defines nor extends fails too:

```
Resolver ownership: "mine" resolves Product.name, but its SDL neither defines nor extends it.
```

An extension resolves only the fields that its own SDL declares, with `type` or `extend type`. To change how another extension's field resolves, edit that extension (the template's own extensions are in `extensions/`). To resolve a field that has no resolver, repeat the field in your own `extend type Product { name: String }`. To add a field, declare it under a new name. The ownership check exempts these items:

- The implementation of a scalar, or the value map of an enum, that any extension defines (a `GraphQLScalarType` or a `{ coerceOutputValue, … }` object; `{ RED: 'red' }`).
- Keys that start with `__`, such as `__resolveType`.

An `@expand` also fails at startup, instead of resolving the field without data, if it names an expansion that SCAPI doesn't accept (a typo, or `none`), holds a malformed argument, or sits on an interface field:

```
Query.broken: @expand search has unknown expansion "promotion"
```

SDL is merged. Repeating a field with the same type in `extend type Product { ... }` is accepted. The same field with a different type fails with `Unable to merge GraphQL type "Product": Field "name" already defined with a different type`.

Declaring a type, enum, interface, input, union, scalar, or directive that the base schema or another extension already declares, without `extend`, fails instead of merging into it. This includes `type Mutation { ... }` next to the base schema's `Mutation`:

```
Redeclaration: There can be only one type named "Product". "catalog" and "mine" both declare it; use `extend` to add to it.
```

Declaring a built-in scalar (`Int`) or directive (`@skip`, `@include`, `@defer`, …) fails the same way. A redeclared directive would replace the built-in and break every query that uses it.

### How do I start from an SDL I already have?

Register the SDL as an extension without resolvers, then add resolvers field by field. Until a `Query` or `Mutation` field has a resolver, selecting it returns `NOT_IMPLEMENTED` (`Query.appointments is not implemented yet`) instead of `null` or a generic non-null error. Clients and tests then see what's missing.

1. Put the SDL in an extension of its own and add it to the list in `schema/extensions/index.server.ts`:

   ```ts
   // src/graphql/schema/extensions/appointments.server.ts
   import type { SchemaExtension } from '@/graphql/schema/types';

   export const appointmentsExtension: SchemaExtension = {
       name: 'appointments',
       typeDefs: /* GraphQL */ `
           extend type Query {
               appointments: [Appointment!]!
           }
           type Appointment {
               id: ID!
               startsAt: String!
           }
       `,
   };
   ```

   Declare root fields with `extend type Query` and `extend type Mutation`. The base schema defines both types without fields of their own. A schema needs at least one `Query` field ([What fails at startup?](#what-fails-at-startup)), and it has no `Mutation` type until an extension adds a mutation. `typeDefs` is a string.

   SDL that already lives in `.graphql` files can stay there. Import it with Vite's `?raw` suffix and pass it on unchanged. This works in the server, in tests, and when `pnpm graphql:generate` loads the schema module. `vite/client` (already in the template's `tsconfig.base.json`) types the import.

   ```ts
   // src/graphql/schema/extensions/appointments.server.ts
   import type { SchemaExtension } from '@/graphql/schema/types';
   import typeDefs from './appointments.graphql?raw';

   export const appointmentsExtension: SchemaExtension = { name: 'appointments', typeDefs };
   ```

   For several files, `import.meta.glob<string>('./*.graphql', { query: '?raw', import: 'default', eager: true })` returns a map of path to SDL string. Make one extension per file.
2. If your SDL replaces what a template extension (`cart`, `checkout`, ...) offers, remove or edit that extension. It's your code in the same list. Otherwise, both extensions contribute to the same types, and a field that's defined twice with different types, or resolved twice, fails at startup ([What fails at startup?](#what-fails-at-startup)).
3. Run `pnpm graphql:generate`. `schema.graphql` and `resolver-types.ts` now hold your schema, so `gql()` operations on it are typed.
4. Replacing or removing fields that clients use is a [breaking change](#how-do-i-make-a-breaking-schema-change). Approve it once.
5. Add resolvers per domain, typed as `Resolvers<GraphqlContext>`. The [example above](#how-do-i-add-a-field) shows the context that resolvers get. Every field that you resolve stops returning `NOT_IMPLEMENTED`.

Only `Query` and `Mutation` fields return `NOT_IMPLEMENTED`. Fields on other types resolve to the parent's property of that name. The result is `null` when the resolver of the root field returns an object without that property. A `Subscription` type isn't supported. It fails `pnpm graphql:generate` and `pnpm build`, and the server rejects it on the first GraphQL request.

To return `null` on purpose for a single nullable root field, give it a resolver (`Query: { legacyBanner: () => null }`). For a non-null field, return a valid value, such as `[]`. A field with a resolver isn't replaced.

To leave all unresolved root fields to GraphQL's default resolver instead (`null`, or the root value's property of that name), pass `{ unresolvedRootFields: 'default' }` as the third argument of `composeSchema` in `createGraphqlSchema` (`schema/schema.server.ts`).

## How do I make a breaking schema change?

`src/graphql/generated/schema.graphql` is the schema contract. The build rewrites it automatically for a change that breaks no client. For a breaking change, the build stops until you approve it. This check needs `@graphql-inspector/core`, a dev dependency of the template. Without it, the build writes the file unchecked.

1. Change the schema and build (or run `pnpm graphql:generate`). The build fails and names each breaking change. `pnpm graphql:generate` prints the breaking changes and exits non-zero. `pnpm dev` logs them, shows them in the browser overlay after a later change, and keeps generating operations from the last accepted schema. `schema.draft.graphql` holds the new schema, and `schema.exceptions.json` has one entry per breaking change with `"approved": false`.
2. Approve the entries that you accept with `pnpm exec sfnext graphql schema-approve --all`, or set `"approved": true` in `schema.exceptions.json` yourself. To approve one entry, use `--path Query.legacy`, which you can repeat. The `--reason "..."` option is optional. `pnpm dev` picks up the approval automatically, but you must run a build again. The contract takes the new schema, and both files are deleted, so an approval doesn't cover a later change. Both files are git-ignored at the default path. If the schema lives elsewhere, add them to `.gitignore`. Commit `schema.graphql`.

`schema-approve` exits non-zero when nothing is pending, when nothing is selected, or when a `--path` matches no entry. It reads `src/graphql/generated/` by default. Use `--schema` and `--project-directory` to point it elsewhere.

An entry covers exactly the change that it names. When you edit the schema again, the entries follow: new breaking changes get new entries, and entries for changes that no longer exist are dropped.

| Level | Examples | Default |
|-------|----------|---------|
| `BREAKING` | Removed or renamed field, removed type, a field that turns from `Int!` into `Int` or `String`, a new required argument | Stops the build until approved |
| `DANGEROUS` | New enum value, removed field that was already `@deprecated` | Accepted; `schema-diff` reports it and `--fail-on dangerous` fails on it |
| `NON_BREAKING` | New field, new type | Accepted |

To deprecate a field first and remove it later, mark the field `@deprecated`. Removing it afterward is `DANGEROUS`, not `BREAKING`. Removing a type is always `BREAKING`.

### How do I check a pull request?

The contract diff is in the PR, but the build can't see what the target branch accepted. Compare against the target branch in CI:

```bash
pnpm exec sfnext graphql schema-diff --base origin/main
```

| Flag | Default | Meaning |
|------|---------|---------|
| `--base` | required | Git ref that holds the accepted schema. It must exist locally: in CI, fetch it first (`git fetch --depth=1 origin main`). The command fails when the ref is unknown and skips with a hint when the ref has no schema file |
| `--schema` | `src/graphql/generated/schema.graphql` | Schema file, relative to the project |
| `--fail-on` | `breaking` | `breaking`, `dangerous` (both fail) or `none` (report only) |
| `--format` | `text` | `text`, `markdown` (for a job summary or PR comment) or `json` |

Both `schema-diff` and the build gate need `@graphql-inspector/core`. Without it, `schema-diff` fails and the build writes the schema unchecked.

To approve in the PR, run with `--fail-on none` when the PR carries your approval (a label, a required reviewer, or a CODEOWNERS rule). The command then only reports.

## How do I call a non-SCAPI backend from a resolver?

Use `fetch` and pass `context.signal`, as `loyaltyTier` does above, so the call is canceled with the request. The SCAPI clients refuse any request whose origin isn't the SCAPI origin, so you can't point them at another host.

Calls made through `scapi` count against the [upstream call limit](#how-do-i-cap-upstream-calls-per-request), whoever makes them. Calls to another backend don't count. Only the SCAPI calls of `scapi` do. Put your own bound on loops and fan-out. Read secrets from the environment on the server side only, because resolvers run only on the server.

## How do I call a custom SCAPI API from a resolver?

Register the API with `sfnext scapi add` (see [README-SCAPI.md](./README-SCAPI.md)). It generates `src/scapi/custom-clients.ts`, and the client appears on `context.scapi` under its key:

```ts
notify: async (_root, args: { message: string }, { scapi }) => {
    await scapi.notifications.notify({ body: { message: args.message } });
    return true;
},
```

The client key and operation names depend on what you generated. Check `src/scapi/custom-clients.ts` for yours. The preceding snippet shows the general shape and isn't tied to a client in your project. You also use the same file to override a built-in client with a richer schema.

## How do I change the limits and defaults?

`createGraphqlEngine` carries all defaults, and `getGraphqlEngine()` calls it without options. To change a default, edit the constant in `config.server.ts` (`DEFAULT_GRAPHQL_RULES`, `DEFAULT_OPERATION_MIDDLEWARE`) or pass the option in `getGraphqlEngine()`. These defaults apply when you don't pass the option:

| Option | Default |
|--------|---------|
| `rules` | `DEFAULT_GRAPHQL_RULES`: `createLimitsRule({ operation: { maxDepth: 20, maxAliasCount: 100, maxFieldCount: 1000, maxDeferCount: 4, maxStreamCount: 1 }, introspection: { maxDepth: 16, maxFieldCount: 250, maxRootCount: 1 } })` and `createMutationRules({ exclusive: ['Mutation.registerCustomer', 'Mutation.updateCustomerPassword'] })` |
| `middleware.operation` | `DEFAULT_OPERATION_MIDDLEWARE`: `createOperationTracing()`, `createUpstreamCallLimit(25)`, `createOperationDeadline(DEFAULT_OPERATION_DEADLINE_MS)` and `createOperationLogging()` |

Introspection and GraphiQL aren't options of this instance, because it doesn't serve either. They live on the separate `/api/graphiql` route ([How do I enable GraphiQL or introspection?](#how-do-i-enable-graphiql-or-introspection)).

The resolvers cap argument values, not an option. `ARGUMENT_LIMITS` in `src/graphql/scapi/argument-limits.server.ts` holds the caps for the catalog queries: page size, offset, id lists and lengths, `inventoryIds`, `expand`, `imgTypes`, `q`, `sort`, and refinements. A value over its cap is rejected with `BAD_USER_INPUT` before any SCAPI call, and the error doesn't repeat the value. To change a cap, edit the number there.

- The id, length, `inventoryIds`, `q`, `sort`, and refinement caps equal what SCAPI documents for the parameter in the [Shopper Products](https://developer.salesforce.com/docs/commerce/commerce-api/references/shopper-products) and [Shopper Search](https://developer.salesforce.com/docs/commerce/commerce-api/references/shopper-search) references. Raising one only moves the rejection to SCAPI.
- `productIds` and `expansions` are the BFF's own caps. The loader sends ids to SCAPI 24 at a time, so raising `productIds` means more upstream calls per query.
- `searchLimit.max` is 48, and SCAPI allows 200. Tune it for your catalog. It must stay at or above the storefront's page size (`search.products.hits.limit` in `config.server.ts`, 24 by default).
- `searchOffset` has no maximum, because SCAPI documents none, so clients can page to any result. To bound paging depth, add a `max` to `searchOffset`.

Apply the same checks (`checkMaxItems`, `checkMaxLength`, `checkRange`) in any resolver that you add that forwards a client-chosen value.

A list that you pass replaces its default. To extend the default, spread the constant: `rules: [...DEFAULT_GRAPHQL_RULES, myRule]`, `middleware: { operation: [...DEFAULT_OPERATION_MIDDLEWARE, myMiddleware] }`. `rules: []` and `middleware: { operation: [] }` remove the defaults. Each `middleware` key defaults on its own. If you pass only `field`, the default `operation` list stays.

The options of `createGraphqlEngine`:

| Option | Type | Default | Purpose |
|--------|------|---------|---------|
| `rules` | `readonly ValidationRule[]` | `DEFAULT_GRAPHQL_RULES` | Validation rules, for HTTP and in-process alike |
| `middleware` | `{ operation?, field? }` | `operation`: `DEFAULT_OPERATION_MIDDLEWARE`; `field`: none | Wrap each operation and each field resolver; field middleware adds per-resolver overhead, without it resolvers run untouched |
| `createClients` | function | the storefront's `createApiClients` | SCAPI clients of one operation. A custom one returns clients from `createApiClients(routerContext, { signal })`, created with the operation `signal`, whose `stats` the upstream call limit uses |
| `createSession` | function | cookie or bearer session | Per-request session |

`createGraphqlServer(engine, { endpoint, persistedOperations })` takes two more options, both HTTP-only: the route path that it serves, and `persistedOperations` (`{ id: documentText }`). `persistedOperations` is off by default. When you set it, only those operations run over HTTP.

Yoga's own settings aren't options. `graphql.server.ts` is yours, so change them in one of two places:

- `createSharedYogaOptions`, to apply to `/api/graphql` and the `/api/graphiql` explorer.
- The `createYoga` call in `createGraphqlServer`, to apply to `/api/graphql` only.

Examples are `extraParamNames`, `requestId`, and `parserAndValidationCache`. See [Yoga's server options](https://the-guild.dev/graphql/yoga-server/docs/features/graphql-server-options). `createSharedYogaOptions` fixes `schema`, `context`, `graphqlEndpoint` (`*` plus the route path), `landingPage: false`, `batching: false`, `maskedErrors: true`, `multipart: false`, and `logging` (Yoga's own lines go to the application's logger, see [How do I log operations?](#how-do-i-log-operations)). The schema has no upload type, and `DEFAULT_ALLOWED_CONTENT_TYPES` sets the accepted body types. Leave `fetchAPI` and `healthCheckEndpoint` alone. `fetchAPI` is the Request/Response implementation of the endpoint itself (the upstream `fetch` of the SCAPI clients is a separate, per-request implementation). The health check is unreachable behind the route.

Limits split by when they act. [README-GRAPHQL-SECURITY.md](./README-GRAPHQL-SECURITY.md) maps the whole pipeline.

- `rules` check a document statically during validation, before it runs. They apply per request and to in-process `execute()`. The build validates only against the schema.
- Operation `middleware` bounds a running operation.
- Three limits act before a document exists, so they are neither rules nor middleware:
  - `DEFAULT_MAX_REQUEST_BODY_BYTES` bounds the body (Yoga's `maxRequestBodySize`).
  - `DEFAULT_MAX_PARSE_TOKENS` bounds the tokens that the parser reads from one document (`maxLexicalTokens` of graphql-js).
  - `DEFAULT_MAX_SOURCE_LENGTH` bounds the characters of a document (`maxSourceLength`).

In-process `execute()` has no body and runs documents that were built at build time. The default deadline ends a query or mutation after `DEFAULT_OPERATION_DEADLINE_MS`: the request window that Managed Runtime sets in `MRT_REQUEST_TIMEOUT`, or 16 seconds where it isn't set. A mutation that it stops may already have changed state upstream. Without `createOperationDeadline`, a request runs until it finishes or aborts.

These limits live in `config.server.ts` and apply to `/api/graphql` and `/api/graphiql`:

- `DEFAULT_MAX_REQUEST_BODY_BYTES` is 10,000 bytes. A larger body returns 413, up front when its `Content-Length` says so, otherwise once the body passes the limit.
- `DEFAULT_MAX_PARSE_TOKENS` is 2,000. A document with more tokens fails with a syntax error before validation.
- `DEFAULT_MAX_SOURCE_LENGTH` is 10,000 characters. It bounds a `GET` document and a document that's padded with comments.
- `DEFAULT_MAX_VALIDATION_ERRORS` and `DEFAULT_MAX_COERCION_ERRORS` are 1 each. On `/api/graphql`, validation and variable coercion stop after the first error and add one "limit reached" error. This bounds the log entries, the response size, and the validation work that a deliberately broken request costs. A client shows the first error. To get more context in your logs, raise the numbers.

The dev-only `/api/graphiql` explorer applies no cap, so graphql-js's own limits (100 and 50) apply there. Both settings take the types of graphql-js's `ValidationOptions` and `ExecutionArgs`.

Rules run after parsing, so only these limits bound the parsing cost. Without them, a single request of a few MB can exhaust the memory of a server. Size the body limit above your largest operation plus its variables. Size the token and length limits above your largest operation. [Scale them together with the field limit](./README-GRAPHQL-SECURITY.md#how-the-numbers-fit-together).

Production setups that serve only your own clients should also [lock the BFF to persisted operations](#how-do-i-lock-the-bff-to-my-operations). Documents then come from the server's allowlist, and an arbitrary document is rejected. The limits above still apply to the documents that you list.

Before and after, with a higher upstream call cap, a shorter 5-second deadline for every operation and a lower depth limit:

```ts
// before
export function getGraphqlEngine() {
    instance ??= createGraphqlEngine();
    return instance;
}

// after
export function getGraphqlEngine() {
    instance ??= createGraphqlEngine({
        middleware: { operation: [createUpstreamCallLimit(40), createOperationLogging(), createOperationDeadline(5_000)] },
        rules: [createLimitsRule({ operation: { maxDepth: 12 } }), ...createMutationRules({ exclusive: [...] })],
    });
    return instance;
}
```

The rules and middleware factories:

| Factory | Signature | Notes |
|---------|-----------|-------|
| `createLimitsRule` | `({ operation?: { maxDepth?, maxAliasCount?, maxFieldCount?, maxDeferCount?, maxStreamCount? }, introspection?: { maxDepth?, maxFieldCount?, maxRootCount? } })` | Each limit is a number, or a function of the operation (see [Limits per operation](#how-do-i-set-limits-per-operation)). Only the limits you give are enforced. Fragments count where they are spread, so a fragment spread twice counts twice; a fragment that spreads itself is counted once. Without `introspection`, `__schema` and `__type` count under the `operation` limits like any other selection. [Incremental directive limits](./README-GRAPHQL-SECURITY.md#incremental-delivery) always apply across the entire operation, including introspection. With an introspection budget, nested depth and fields count only against `introspection` (depth counts from the root; the standard introspection query is 15 deep with 220 fields), and the root itself still counts once under `operation`. Aliases inside a root count only against `introspection.maxFieldCount`, not `operation.maxAliasCount`. An option other than `operation`, `introspection` or their limits throws a `RangeError`. `maxRootCount` caps the roots per operation: each root is answered in full, so aliasing it 100 times multiplies a 100 KB response. A violation is a GraphQL error without an `extensions.code`, such as `Operation depth 21 exceeds the limit of 20.` or `Operation has 2 introspection roots, the limit is 1.` |
| `createMutationRules` | `({ exclusive?, allowIncremental? })` | `exclusive`: `Mutation.<field>` coordinates that must be the only root field of their operation; root fields are collected through inline fragments and fragment spreads, and an alias does not hide the field. `allowIncremental` (default `false`) allows `@defer` and `@stream` in mutations; when it is off, a directive in a fragment the mutation spreads is rejected too. Queries aren't affected. Allowing incremental mutations leaves all configured directive limits in effect. Violations carry `BAD_USER_INPUT` |
| `createUpstreamCallLimit` | `(max, { scope? })` | Caps the upstream calls of one request at `max` (a non-negative integer, or a function of the operation event that returns one); `{ scope: 'operation' }` counts only the operation's own calls. The call over it fails with `TOO_MANY_UPSTREAM_CALLS`. See [Cap upstream calls](#how-do-i-cap-upstream-calls-per-request) |
| `createOperationDeadline` | `(ms)` | Aborts the operation after `ms` milliseconds (a positive integer, or a function of the operation event that returns one), measured from when execution starts. The request ends with `DEADLINE_EXCEEDED` (HTTP 504), even when a resolver ignores the signal. In `DEFAULT_OPERATION_MIDDLEWARE`, with `DEFAULT_OPERATION_DEADLINE_MS` |
| `createOperationLogging` | `({ level?, maxNameLength?, slowMs?, faultCodes? })` | One line per operation, such as `[GraphQL] query ProductPage`, with `type` and `name` (no `name` for an anonymous operation) as fields, `errors`, `errorCodes`, `upstreamCalls`, `transport`, `duration`: milliseconds with two decimals, with `execute` (the operation itself), `total` (the sum of all) and, over HTTP, `parse`, `validate` and `context`, which run before the operation (timed by the plugin in `plugins/phase-timing.server.ts`; in-process operations have only `execute` and `total`). The name is cut at `maxNameLength` characters (default 64; `DEFAULT_MAX_LOGGED_OPERATION_NAME_LENGTH` in `config.server.ts` sets it for the storefront) and limited to letters, digits and `_`. Variables and documents aren't logged. `level` is the logger method for a healthy operation (`'error'`, `'warn'`, `'info'`, `'debug'`); default `'info'`. An operation whose `duration.total` is `slowMs` or more (default 1500, `DEFAULT_SLOW_OPERATION_MS` in `config.server.ts`) or that ends with a fault (a code in `FAULT_CODES` in `fault-codes.server.ts` or in `faultCodes`, an unmapped exception, or an error without a code that arose while a field ran, such as a value that doesn't fit its scalar) logs at `warn`, or at `level` if that is more severe. Client errors such as `BAD_USER_INPUT` keep `level` |
| `createOperationTracing` | `({ maxNameLength?, faultCodes? })` | One span `sfnext.graphql.operation` per operation while tracing is on (see [Performance metrics](./README-PERFORMANCE-METRICS.md)); a no-op otherwise. Attributes: `graphql.operation.type`, `graphql.operation.name` (cut and sanitized like the log line), `sfnext.graphql.transport`, `sfnext.graphql.outcome` (`ok`, `error` for errors the client caused, `fault`), `sfnext.graphql.errors`, `sfnext.graphql.error_codes`, `sfnext.graphql.upstream_calls` and `sfnext.graphql.duration.<phase>_ms` (`execute` and `total`, over HTTP also `parse`, `validate` and `context`). The phases are attributes of this one span, not spans of their own. A fault (the same test as the log's `warn`) marks the span failed with a fixed message. Variables, documents and error messages never reach a span. Listed first in `DEFAULT_OPERATION_MIDDLEWARE` so the other middleware runs inside it. Managed Runtime may keep only the attributes on its allow-list |

To remove a limit, pass the list without its entry.

### How do I set limits per operation?

Pass a function instead of a number. It receives each operation of the document and the `ValidationContext`, and returns the limit of that operation, or `undefined` for none:

```ts
(operation: OperationDefinitionNode, context: ValidationContext) => number | undefined
```

The operations in the [query cookbook](./README-GRAPHQL.md#query-cookbook) are shallow: `Product` has depth 4, `Search` depth 4, `AddToCart` depth 3, and a `categories` query with `levels: 2` depth 4. Only `Category.categories` and a search refinement's `values` can be nested as deep as the client writes them. A refinement tree is the one that grows with the catalog.

A low general limit fits, with more depth for operations that read refinements. Decide the limit by what the operation selects at its root, not by its name, which the client chooses. `context.getFragment` resolves a root field that's selected through a fragment:

```ts
import { Kind, type SelectionSetNode, type ValidationContext } from 'graphql';

/** The names of the fields a selection set selects at its root, through inline fragments and fragment spreads. */
function rootFields(set: SelectionSetNode, context: ValidationContext, seen = new Set<string>()): Set<string> {
    const names = new Set<string>();
    for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
            names.add(selection.name.value);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            rootFields(selection.selectionSet, context, seen).forEach((name) => names.add(name));
        } else if (!seen.has(selection.name.value)) {
            seen.add(selection.name.value);
            const fragment = context.getFragment(selection.name.value);
            if (fragment) rootFields(fragment.selectionSet, context, seen).forEach((name) => names.add(name));
        }
    }
    return names;
}

createLimitsRule({
    operation: {
        maxDepth: (operation, context) => (rootFields(operation.selectionSet, context).has('productSearch') ? 8 : 5),
        // A mutation may not be batched with aliases: every alias is another write.
        maxAliasCount: (operation) => (operation.operation === 'mutation' ? 0 : 100),
    },
});
```

```graphql
# depth 4, limit 5: accepted
query Navigation($ids: [String!]!) {
  categories(ids: $ids, levels: 2) {
    id name
    categories { id name categories { id name } }
  }
}

# `productSearch` at the root, so the limit is 8: five nested `values` (depth 8) pass, six (depth 9) fail with "Operation depth 9 exceeds the limit of 8."
query Refinements($q: String) {
  productSearch(q: $q) {
    refinements { attributeId values { value values { value values { value values { value values { value values { value } } } } } } }
  }
}

# no `productSearch` at the root, so the limit is 5: six nested `categories` (depth 7) fail with "Operation depth 7 exceeds the limit of 5."
query Tree($ids: [String!]!) {
  categories(ids: $ids) { id categories { id categories { id categories { id categories { id categories { id } } } } } }
}

# rejected, "Operation has 2 aliases, the limit is 0.": a mutation batched with aliases
mutation AddTwo($a: AddToCartInput!, $b: AddToCartInput!) {
  first: addToCart(input: $a) { basketId }
  second: addToCart(input: $b) { basketId }
}
```

Rules:

- Every operation of the document is checked with its own limits, not only the operation that the request selects. An anonymous operation has no `operation.name`.
- A function can read only the operation and the document. It can't see the caller, the session, or the variables, because validation results are cached per document. A limit that depended on them would also apply to the next caller. For a limit by caller, use operation middleware. See [How do I check a document by who is asking?](#how-do-i-check-a-document-by-who-is-asking).
- The client chooses `operation.name?.value`. A name-based limit is a sizing tool, not access control, because anyone can name an operation `Navigation`. A name-based limit is reliable only together with [`persistedOperations`](#how-do-i-lock-the-bff-to-my-operations), which fixes the documents and so their names. Look up names in a `Map`, not in an object, and end the lookup with a fallback (`map.get(name) ?? 6`). An unnamed operation or an unknown name yields `undefined`, which means no limit. In an object, an operation named `constructor` returns `Object`, which isn't a number, so validation throws and the client gets a 500.
- A fixed limit that isn't a non-negative integer or `Infinity` (`NaN`, `-1`, `1.5`, a string) throws a `RangeError` from `createLimitsRule`. A mistyped `Number(process.env.MAX_DEPTH)` then fails at startup instead of allowing everything. To have no limit, omit it or pass `Infinity`.
- A function result that isn't a non-negative integer, `Infinity`, or `undefined` throws a `RangeError` during validation. Over HTTP, the client sees `Unexpected error.` (HTTP 500, `INTERNAL_SERVER_ERROR`). In-process `execute()` rejects with the `RangeError`.

### How do I allow another origin?

Two separate checks:

| Need | Where | Behavior |
|------|-------|----------|
| The storefront sits behind a proxy and mutations carry the public origin | `DEFAULT_MUTATION_ALLOWED_ORIGINS` in `config.server.ts` | It compares the `Origin` (or `Referer`) of a mutation with the origin of the request URL that the server sees. Behind a proxy, the two origins differ, so list your public origin, for example `['https://shop.example.com']`. The list takes exact origins and no wildcard. It's empty by default, and `DEFAULT_CORS_ALLOWED_ORIGINS` doesn't imply it. A failing mutation gets `MUTATION_ORIGIN_FORBIDDEN` (403). A body type outside `DEFAULT_ALLOWED_CONTENT_TYPES` gets `MUTATION_CONTENT_TYPE_UNSUPPORTED` (415). Bearer-authenticated requests skip the origin check |
| A browser app on another origin calls the endpoint | `DEFAULT_CORS_ALLOWED_ORIGINS` in `config.server.ts`, for example `['https://app.example.com']` | Echoes the matching origin with `Vary: Origin`. Allows `GET`, `POST`, `OPTIONS`, and the headers `content-type`, `accept`, `authorization`, and the `sfdc_*` context headers. The server doesn't allow credentials, so the client authenticates with a bearer token |

```ts
export const DEFAULT_CORS_ALLOWED_ORIGINS: readonly string[] = ['https://app.example.com'];
```

The list takes exact origins, and `*` throws. With the list empty (the default), no CORS headers are sent.

### How do I restrict headers?

`createSharedYogaOptions` sets Yoga's `allowedHeaders` to two exported lists in `config.server.ts`. The lists hold the headers that the endpoint needs itself. Add the names that your project needs, for example `'accept-language'` and `'user-agent'` to `DEFAULT_ALLOWED_REQUEST_HEADERS`.

| List | Behavior |
|------|----------|
| `request` | Every request header that isn't listed is removed before authentication and resolvers see it, including `cookie`. Default: `accept`, `authorization`, `content-length`, `content-type`, `origin`, `referer`, `x-request-id`, `sfdc_usid`, `sfdc_dw_dnt`, and `sfdc_shopper_context` |
| `response` | Every response header that isn't listed is removed. Default: `content-length`, `content-type`, `vary`, `x-request-id`, and the `access-control-*` headers |

Names are case-insensitive.

### How do I add a Yoga plugin?

Append the plugin to the `plugins` array of the `createYoga` call in `createGraphqlServer`. The built-in plugins come before it. This reaches `/api/graphql` only. To reach the `/api/graphiql` explorer as well, add the plugin to the plugins of `createSharedYogaOptions`.

```ts
plugins: [..., { onResponse: ({ response }) => response.headers.set('x-served-by', 'storefront') }],
```

Plugins apply to HTTP only. In-process `execute()` goes through the engine and the context, so rules and middleware apply to both HTTP and in-process calls, but plugins don't.

### How do I enable GraphiQL or introspection?

Use `/api/graphiql`. The dev server always registers it. A build registers it only with `SFNEXT_GRAPHIQL=true`. It answers only while `security.graphql.allowGraphiql` is true. The default is true only when `NODE_ENV` is `development`. `/api/graphql` serves neither GraphiQL nor introspection in any environment, and no option changes that.

The explorer is `lib/graphiql.server.ts`, a second Yoga over the engine of `getGraphqlEngine()`. Your rules, middleware, and schema extensions apply to it as well. It differs by allowing introspection and ignoring `persistedOperations`. A validation rule enforces introspection on HTTP. In-process execution is unaffected. See [GraphiQL](./README-GRAPHQL.md#graphiql) for the gates and the cookie and header behavior.

## How do I add middleware?

Pass functions in `middleware.operation` and `middleware.field` of `getGraphqlEngine()`. Operation and field middleware share one shape, `(event, next)`. Call `next()` to continue, wrap it to observe, skip it to answer yourself, throw to fail. The first entry of a list is the outermost.

| Level | `event` | `next()` returns |
|-------|---------|------------------|
| `operation` | `{ operation, document, variables, context }` | The operation result (`Promise`) |
| `field` | `{ operation, coordinate, path, depth, sequence, startedAt, args, source, info, context }` | The resolver's value, unchanged (sync stays sync) |

| Field event | Meaning |
|-------------|---------|
| `coordinate` | `Type.field`, for example `Mutation.removeCustomerAddress` |
| `path` | The response path, list indexes included |
| `depth` | Field nesting depth: 1 for a root field; list indexes do not count |
| `sequence` | Order of this resolver call within the request, from 1; every field counts, not only root fields |
| `startedAt` | `performance.now()` when this resolver call started; `startedAt - operation.startedAt` is its offset |
| `args` | The field's coerced arguments, as the resolver receives them |
| `source` | The parent value the resolver receives; `undefined` for a root field |
| `info` | The `GraphQLResolveInfo` of the call: field node, return type, fragments, `variableValues` |

`args`, `source`, `info.variableValues` and the `variables` of an operation event can carry personal data such as emails, addresses, and passwords. Don't log or forward them as they are. Pick the fields that you need, or redact them.

`event.operation` is one live handle per operation:

| Property | Meaning |
|----------|---------|
| `name`, `type` | Operation name and type |
| `startedAt` | `performance.now()` at the start. A field event's own `startedAt` is its resolver start |
| `done` | Promise that resolves (it doesn't reject) once the operation is finished: at once for a plain result, after the last part for `@defer` and `@stream`, and on error or abort |
| `errors` | Every error that execution produced so far (`GraphQLError[]`): the initial part, `@defer` and `@stream` parts, thrown `GraphQLError`s, and an abort or deadline. The errors are unmasked and meant for the server. Log them, and don't send them to the client. A middleware that rewrites the result doesn't change them, and a request's own abort isn't recorded. You don't need field middleware. The list is complete once `done` settles. Log or report after `await operation.done` |
| `fieldCount` | Live counter of resolver calls, read when accessed |
| `signal`, `abort(reason?)` | The operation's signal, and a way to end the operation |

Don't run an operation from inside a resolver or middleware of another operation.

```ts
import { GraphQLError } from 'graphql';
import type { GraphqlFieldMiddleware, GraphqlOperationMiddleware } from '@/graphql/middleware/types';

// Logging
const logOperation: GraphqlOperationMiddleware = async (event, next) => {
    try {
        return await next();
    } finally {
        console.log(event.operation.name, `${(performance.now() - event.operation.startedAt).toFixed(0)}ms`);
    }
};

// Total time including deferred parts
const logTotal: GraphqlOperationMiddleware = (event, next) => {
    void event.operation.done.then(() =>
        console.log(event.operation.name, `${(performance.now() - event.operation.startedAt).toFixed(0)}ms total`)
    );
    return next();
};

// Error reporting: all errors, deferred and streamed parts included
const report: GraphqlOperationMiddleware = (event, next) => {
    void event.operation.done.then(() => {
        for (const error of event.operation.errors) {
            const name = event.operation.name ?? '(anonymous)';
            event.context.logger.error(`${name}: ${error.message}`, { path: error.path });
        }
    });
    return next();
};

// Resolver budget: ends the whole operation
const budget: GraphqlFieldMiddleware = ({ operation }, next) => {
    if (operation.fieldCount > 500) {
        operation.abort(new GraphQLError('Too many resolvers.', { extensions: { code: 'BUDGET_EXCEEDED' } }));
    }
    return next();
};

// Field authorization
const authorize: GraphqlFieldMiddleware = async ({ coordinate, context }, next) => {
    if (coordinate === 'Mutation.removeCustomerAddress' && !(await context.session.isRegistered())) {
        throw new GraphQLError('Sign in first.', { extensions: { code: 'UNAUTHENTICATED' } });
    }
    return next();
};

createGraphqlEngine({ middleware: { operation: [logOperation], field: [budget, authorize] } });
```

The `operation` list replaces `DEFAULT_OPERATION_MIDDLEWARE`, including its upstream call limit and logging. To keep them, spread the constant.

A thrown `GraphQLError` in operation middleware is the response: `{ errors: [error] }`. Nothing executes, and over HTTP its `extensions.code` is kept. In-process, `execute()` throws the error under the default `errorPolicy: 'throw'` and returns it under `'return'`. `extensions.http.status` sets the HTTP status, as `createOperationDeadline` does with 504.

Any other error that's thrown or rejected in operation middleware isn't a result. The engine rethrows it unchanged. In-process, `execute()` rejects with that error. Over HTTP, the client gets status 500 with the masked `Unexpected error.` (`INTERNAL_SERVER_ERROR`). To give the client a response, throw a `GraphQLError`.

Validation runs first. An operation that a rule rejects doesn't reach operation or field middleware, so `createOperationLogging` writes no line for it. The origin and content-type guards and the persisted-operation rejections write a `[GraphQL] request rejected` audit warning instead: `category`, `action`, `target`, `outcome: 'denied'`, `timestamp`, `actor` (a role: `session` or `bearer`, or `client` when the request is refused before authentication) and the rejection `code` (plus `status` for the guards). The correlation ID and client IP come from the request logger; nothing the client sent is logged.

### What happens when I throw or abort?

| | Throw in field middleware | `operation.abort(reason)` |
|---|---|---|
| Scope | That field | The whole operation |
| Response | The field is `null` and an error is added; `null` bubbles to the nearest nullable parent | The error without `data` |
| Siblings | Keep running and their data is kept | Resolvers already started or synchronous still run, but their results are discarded |
| `signal` and SCAPI calls | Unaffected | `signal` aborts and in-flight SCAPI calls are cancelled; work that ignores `signal` runs on |
| Client error | The thrown error | `reason`. Its `extensions.code` reaches the client if it's a `GraphQLError`. Otherwise, it's masked |

The page request's own abort or the deadline still rejects the call. It isn't turned into a result.

`operation.abort` with `@defer` or `@stream`:

- Before the initial part is sent, the response is the error alone, as above.
- In a deferred fragment after the initial part went out, the client keeps the initial part (`hasNext: true`), then the stream ends with the error (SSE: a final `next` event holding `errors`).

Limits:

- A field middleware's `next()` ends when the resolver returns, not when its sub-tree is done.
- `operation.errors` is current right after `next()` for the initial part and grows as later parts arrive. Read it after `await operation.done` for the final list.
- For `@defer` and `@stream`, an operation middleware's `next()` resolves with the initial result; later parts are still pending.

### Authorization and locking

The framework ships no mutation policy beyond the same-origin check and the `createMutationRules` defaults (exclusive session-changing mutations, no `@defer` or `@stream`). Add yours with middleware:

- Authorization: operation middleware can refuse a request before anything runs (`event.operation.type`, `event.context.session`, `event.context.authentication`). Field middleware decides per `coordinate`.
- Locking: operation middleware can serialize concurrent mutations for one caller, for example per basket id. Chain `next()` on a promise that's kept per key, and release it on `event.operation.done` (see the lock tests in `graphql.server.test.ts`). `done` also covers `@defer` and `@stream` parts and a dropped connection, so the lock doesn't outlive the operation. The lock holds per process only. Storefront instances run in parallel, so a lock across instances needs a shared store of your own.

### Rules vs middleware

| | `rules` | `middleware` |
|---|---------|--------------|
| Decided from | The query text alone: a function of (schema, document) | Variables, identity or what already happened |
| Runs | Before anything executes, once | Per request, or per resolver |
| Violations | All are collected | Ordered; the first throw or abort wins |
| Side effects | None | Allowed |

The deciding question is where the decision comes from. If the query text alone settles it, write a rule. If it needs variables, the caller's identity, or something that already happened, write a middleware.

Keep static structural limits (depth, aliases, field count) as rules. A middleware limit such as "at most 500 fields" trips only when the 501st resolver is about to run. By then, 500 resolvers have run, and for a mutation their writes have already happened. A rule rejects the query before anything executes. Middleware can bound only what exists at runtime: how many items a list returns, and what this caller can do.

### How do I write a rule?

A rule is a graphql-js `ValidationRule`: `(context) => visitor`. `context` is a `ValidationContext`, which holds the schema, the document, and graphql-js helpers over them (fragments, type info). It has no variables, request, session, or `GraphqlContext`. A rule therefore runs identically for HTTP and in-process operations and can't treat callers differently.

Report a violation with `context.reportError(new GraphQLError(...))`. Violations of all rules are collected. Over HTTP, the response lists them all. In-process `execute()` returns them all under `errorPolicy: 'return'` and throws the first under the default `'throw'`. Give an error `extensions: { code: 'BAD_USER_INPUT' }`, as the shipped mutation rules do, so clients can tell it from a syntax error.

```ts
import { GraphQLError, type ValidationRule } from 'graphql';

/** At most `max` root selections per operation; a fragment spread counts as one. */
export const maxRootSelections = (max: number): ValidationRule => (context) => ({
    OperationDefinition(node) {
        if (node.selectionSet.selections.length > max) {
            context.reportError(
                new GraphQLError(`At most ${max} root selections per operation.`, {
                    nodes: node,
                    extensions: { code: 'BAD_USER_INPUT' },
                })
            );
        }
    },
});

createGraphqlEngine({ rules: [...DEFAULT_GRAPHQL_RULES, maxRootSelections(10)] });
```

The rule runs for every operation in the document. Check `node.operation` to limit it to mutations or queries. Test it with `validate(schema, parse(query), [rule])` from `graphql`.

### How do I check a document by who is asking?

A rule can't see the caller, so a check on the document that depends on the caller is an operation middleware. It runs after validation and before the first resolver, so a rejected mutation has written nothing. `event.document` is the parsed document, `event.operation.name` selects the operation in it, and `event.context` carries `transport`, `authentication`, and `session`:

```ts
import { GraphQLError, getOperationAST } from 'graphql';
import type { GraphqlOperationMiddleware } from '@/graphql/middleware/types';

/** Bearer clients select at most `max` root selections per operation (a fragment spread counts as one); loaders and cookie sessions are not limited. */
export const maxRootFieldsForBearer =
    (max: number): GraphqlOperationMiddleware =>
    (event, next) => {
        const root = getOperationAST(event.document, event.operation.name)?.selectionSet.selections.length ?? 0;
        if (event.context.authentication.type === 'bearer' && root > max) {
            throw new GraphQLError(`At most ${max} root selections per operation.`, {
                extensions: { code: 'BAD_USER_INPUT' },
            });
        }
        return next();
    };

createGraphqlEngine({ middleware: { operation: [...DEFAULT_OPERATION_MIDDLEWARE, maxRootFieldsForBearer(10)] } });
```

The thrown `GraphQLError` becomes the result, with its `extensions.code` kept. Unlike a rule, the check runs per operation at request time, so it doesn't report together with the rules' violations. It also costs one pass over the document for every request.

### How do I log operations?

`createOperationLogging()` is in `DEFAULT_OPERATION_MIDDLEWARE`, in every environment. To stop logging, pass `middleware.operation` without it. Healthy operations log at `info`, which the logger's production default (`warn`) hides; slow and server-failing ones log at `warn` and show. To keep healthy lines out even when `info` is enabled, list `createOperationLogging({ level: 'debug' })` instead.

It logs through the `context.logger` method of its `level` (default `info`) with `errors` and `upstreamCalls`, the upstream calls counted for the operation. The message contains the operation type and name; the durations are in the `duration` metadata. Variables and the document aren't logged. The log and the span derive their facts from one `summarizeOperation` (`middleware/operation-summary.server.ts`), and `context.logger` is the GraphQL logger (`logger.server.ts`, `getGraphqlLogger` outside a resolver): it puts `[GraphQL]` in front of every message, so log the bare message and the layout changes in one place. Add the codes of your own faults to `FAULT_CODES` in `fault-codes.server.ts`, or pass `faultCodes` to `createOperationLogging` and `createOperationTracing`; an unlisted code counts as the client's.

Yoga's own lines, such as a masked resolver error, go to the request's logger with its bindings and the `requestId`, as `[GraphQL] ...` lines at `warn` or `error`; Yoga's per-request `info` line is left out. For other fields or sinks, write your own operation middleware as in `logOperation` earlier in this guide.

## How do I lock the BFF to my operations?

Pass `persistedOperations` as `{ [id]: documentText }` in the `createGraphqlServer` call of `routes/api.graphql.ts`. Over HTTP, only those documents run. Any other request is answered with `errors` and no `data`, with a code such as `PERSISTED_QUERY_NOT_IN_LIST`. In-process `execute()` isn't affected.

- A rejection is HTTP 200, not an error status. Monitor the codes `PERSISTED_QUERY_NOT_IN_LIST`, `PERSISTED_QUERY_ID_REQUIRED`, and `CANNOT_SEND_PQ_ID_AND_BODY` in the response body.
- GraphiQL isn't affected. `/api/graphiql` ignores `persistedOperations`. Introspection stays rejected on `/api/graphql`.
- An empty `persistedOperations` rejects every HTTP request.

The generator writes every operation of your app to `generated/persisted-operations.json` as `{ id, name, document }` entries. Each operation is exported from two trees under `generated/` with the same names, so the import path picks the transport:

| Export | `generated/in-process/<Name>` | `generated/http/<Name>` |
|--------|---------|---------|
| `<Name>Query` / `<Name>Mutation`, `<Name>QueryVariables` / `<Name>MutationVariables` | Initial data and variable types | Result and variable types as a client receives them |
| `<Name>QueryDeferred` | Separate fragment promises and streams for incremental queries | – |
| `<Name>Document` | An `InProcessDocument` for `execute()` | A `TypedDocumentNode` |
| `<Name>Fetch` | – | The `{ query }` fragment of a request body; variables and operation name are added by the caller |
| `<Name>Id` | – | SHA-256 hex of the printed document |
| `<Name>Persisted` | – | `{ extensions: { persistedQuery: { version: 1, sha256Hash } } }` |

An operation that the loader can't deliver has an HTTP module only.

The manifest isn't wired in automatically. Persisted mode allows only the listed operations, so wiring in the manifest would lock out the operations that you add yourself. Combine them explicitly:

```ts
import manifest from './generated/persisted-operations.json';

persistedOperations: {
    ...Object.fromEntries(manifest.map((o) => [o.id, o.document])),
    ...own,
},
```

The manifest ships as an empty array until the app has operations.

`persistedOperations` accepts the Apollo shape only (`sha256Hash`, version 1), which is what `<Name>Persisted` sends.

### How do I accept another id format?

Pass your own `usePersistedOperations` plugin (`@graphql-yoga/plugin-persisted-operations`) with a custom `extractPersistedOperationId` to the `plugins` array of the `createYoga` call, and don't set `persistedOperations`. You can't combine the two. The built-in plugin runs first and answers any request whose id it doesn't read as Apollo with `PersistedQueryKeyNotFound`. This extractor reads Apollo, `documentId` (including Hive's `app~version~hash`), and Relay `doc_id`:

```ts
import { usePersistedOperations } from '@graphql-yoga/plugin-persisted-operations';
import manifest from './generated/persisted-operations.json';

const operations = Object.fromEntries(manifest.map((o) => [o.id, o.document]));
const asId = (value: unknown) => (typeof value === 'string' ? value : null);
type IdParams = {
    extensions?: { persistedQuery?: { version?: unknown; sha256Hash?: unknown } };
    documentId?: unknown;
    doc_id?: unknown;
};

plugins: [
    usePersistedOperations({
        getPersistedOperation: (id) => (Object.hasOwn(operations, id) ? operations[id] : null),
        allowArbitraryOperations: false,
        extractPersistedOperationId: (params: IdParams, request) => {
            const apollo = params.extensions?.persistedQuery;
            const documentId =
                request.method === 'GET' ? new URL(request.url).searchParams.get('documentId') : asId(params.documentId);
            return (
                (apollo?.version === 1 ? asId(apollo.sha256Hash) : null) ??
                documentId?.split('~').at(-1) ??
                asId(params.doc_id) ??
                null
            );
        },
    }),
],
```

| Format | Request |
|--------|---------|
| Apollo | `curl -X POST "$HOST/api/graphql" -H 'content-type: application/json' -d '{"extensions":{"persistedQuery":{"version":1,"sha256Hash":"<id>"}}}'` |
| `documentId`, POST | `curl -X POST "$HOST/api/graphql" -H 'content-type: application/json' -d '{"documentId":"<id>"}'` |
| `documentId`, GET | `curl "$HOST/api/graphql?documentId=<id>"` |
| Hive | `curl -X POST "$HOST/api/graphql" -H 'content-type: application/json' -d '{"documentId":"<app>~<version>~<id>"}'` |
| Relay | `curl -X POST "$HOST/api/graphql" -H 'content-type: application/json' -d '{"doc_id":"<id>"}'` |

Add `variables` and `operationName` next to the id as usual. A document text sent beside an id is rejected, an unknown id gets `PersistedQueryNotFound`, and a persisted mutation still passes the mutation checks.

- The manifest `id` is the SHA-256 hex of the printed document. `hive app:create` takes a flat `{ hash: document }` map, which is `Object.fromEntries(manifest.map((o) => [o.id, o.document]))` written to a file.
- The extractor above looks up only the last `~` segment of a Hive id. The app name and version are not checked; any prefix with a known hash runs. Compare them in the extractor if that matters.
- Plugin-based persisted operations are your code: they are not covered by the template's `persistedOperations` option and its options do not apply.
- Runnable reference for operations written with `gql` flowing through the manifest generator: `vite-plugins/graphql-operations.integration.test.ts`.

## How do I expose custom attributes?

`Product.customAttributes` and `ProductHit.customAttributes` return SCAPI `c_` properties as a `JSON` object. Name the keys that you need. Without `keys`, you get every `c_` property, or `null` if there are none. The field doesn't return other properties.

```graphql
{ productSearch(q: "shirt") { hits { productId customAttributes(keys: ["c_material"]) } } }
```

| Rule | Detail |
|------|--------|
| Selecting it on `ProductHit` | Adds the `custom_properties` search expansion |
| Which properties come back | Only own, enumerable keys starting with `c_`; selection lives in `scapi/custom-attributes.server.ts` |
| Business Manager | A property is returned only if it's enabled for SCAPI there |
| Typing | The value is `JSON`, which the generator types as `unknown`. Narrow it in your code |

To give a custom attribute a typed field instead, add an extension field with an `@expand` directive (for example, a `Product.materialLabel: String` that reads `c_material` from the product, with `@expand` naming the expansion that returns it).

## How do loaders work?

Resolvers load products through a per-request loader, `context.loaders.product`:

| Method | Behavior |
|--------|----------|
| `load({ id, query? })` | One product |
| `loadMany([{ id, query? }, ...])` | Many products. A missing product resolves to `null` |

How lookups are sent:

- Lookups in one request are grouped by their normalized query (`expand`, `allImages`, and so on), deduplicated, and sent to `getProducts` in chunks of 24 sorted ids. A single id uses `getProduct`.
- The loader's SCAPI calls count against the [upstream call limit](#how-do-i-cap-upstream-calls-per-request) like any other.

Allowed `query` parameters: `allImages`, `currency`, `expand`, `imgTypes`, `inventoryIds`, `perPricebook`. Anything else is dropped. These limits apply (`ARGUMENT_LIMITS`):

- `expand` entries must match `/^[A-Za-z_]{1,32}$/`, with at most 20 entries.
- `inventoryIds` holds at most 5 entries.
- `imgTypes` is at most 50 characters.
- An id is at most 100 characters.

### How do I add another loader?

There's no registry. A loader is code in two files:

1. In `context/types.ts`, extend the `GraphqlLoaders` interface, and return the new member from `createLoaders` in `context/loaders.server.ts`. Use `product` there as the model for batching and normalization.
2. `GraphqlServices` in `context/types.ts` already holds `loaders: GraphqlLoaders`. The new member reaches every resolver as `context.loaders.<name>` with no other wiring.

The upstream call limit covers a loader that calls SCAPI through `scapi` with no extra code.

## How do I cap upstream calls per request?

`DEFAULT_OPERATION_MIDDLEWARE` caps a request at 25 upstream calls. To change the cap, register `createUpstreamCallLimit(max)` in `middleware.operation` in place of the default entry.

- **What counts:** Every call that the request's SCAPI clients send to the network, from where the operation began. That includes calls from resolvers, loaders, and extensions, the SLAS sign-in of a mutation, and, for an in-process `execute()`, the loader's own calls.
- **What happens at the limit:** The call over the limit fails before it leaves the process, with `TOO_MANY_UPSTREAM_CALLS`.
- **Deduplication:** Identical concurrent reads that the request-scoped dedupe collapses count once, because one network call is sent. Calls that the limit refuses aren't counted.
- **Without the middleware:** Calls are counted but not limited.
- **HTTP:** A request is one operation.
- **In-process:** Two `execute()` calls of one loader that run at the same time count each other's calls. A call that starts later counts from where it began.
- **What's refused:** The limit refuses only the calls of the operation's own clients. The loader's own calls count but aren't refused, except an identical read that the dedupe collapsed into a refused one, which shares its refusal.

To cap each operation alone, pass `{ scope: 'operation' }`: only the calls of the operation's own clients count, whatever the rest of the request does.

```ts
createGraphqlEngine({ middleware: { operation: [createUpstreamCallLimit(40), createOperationLogging()] } });
```

Pass a function to choose the cap per operation from its event: `createUpstreamCallLimit(({ context }) => (context.transport === 'http' ? 25 : 100))`. `createOperationDeadline` takes a function the same way. A fixed value is checked when you create the middleware. A function's result is checked when the operation runs, and an invalid value fails that operation. Over HTTP, the client sees a masked error. In-process `execute()` rejects with the `RangeError`.

The limit holds for the whole operation, including `@defer` and `@stream` parts, over HTTP and in-process alike. Resolvers read the count so far as `context.upstream.calls(scope)`, and `createOperationLogging()` logs it. Your own middleware can call `context.upstream.limit(max, scope)`. The strictest limit wins, per scope.

The count is `clients.stats` (`src/lib/api-clients.stats.server.ts`): `stats.calls()` is the number of calls sent (`stats.request.calls()` those of the whole request), and `stats.guard(check)` registers a function that runs before each call with the count so far and refuses it by throwing. `createApiClients` places the count in the clients' fetch pipeline below the dedupe and above the runtime's own fetch, so the runtime's fetch still sends the call. `context.upstream` is the view of one operation over the count, and `createUpstreamCallLimit` is a guard that throws `TOO_MANY_UPSTREAM_CALLS`. A client that you create yourself for another backend isn't counted.

## How do I add a custom scalar?

Declare it in the extension's SDL and put its `GraphQLScalarType` under its name in `resolvers`:

```ts
import { GraphQLScalarType, Kind } from 'graphql';

const DateTime = new GraphQLScalarType<Date, string>({
    name: 'DateTime',
    coerceOutputValue: (value) => (value as Date).toISOString(),
    coerceInputValue: (value) => new Date(value as string),
    coerceInputLiteral: (ast) => (ast.kind === Kind.STRING ? new Date(ast.value) : null),
});

export const datesExtension: SchemaExtension = {
    name: 'dates',
    typeDefs: 'scalar DateTime extend type Query { now: DateTime! }',
    resolvers: { DateTime, Query: { now: () => new Date() } },
};
```

The type generator must know the TypeScript type of every scalar, and it throws `has no TypeScript type; add it to the scalar map.` for a scalar that it doesn't know. The scalar map is the `scalars` option of `graphqlOperationsPlugin`. It's added to the defaults (`String`, `ID`, `Int`, `Float`, `Boolean`, `JSON: 'unknown'`), so list only your own scalars, in `vite-plugins/graphql-operations.ts`:

```ts
scalars: { DateTime: 'string' },
```

The entry for `DateTime` is the type of the serialized value that operations receive. An entry with the name of a default replaces that default. The option is on `GraphqlOperationsOptions`.

A scalar whose `serialize` returns a string or number has one type, and the entry is correct for loaders and for HTTP. A scalar that returns an object doesn't. For example, `DateTime` of [graphql-scalars](https://github.com/graphql-hive/graphql-scalars) returns a `Date`, which loaders receive as is and the HTTP endpoint sends as an ISO string, but the generated types have one entry per scalar. Use `DateTimeISO` or `Date` from the same package for dates (both serialize to a string) and map them to `'string'`.

## How do I override the clients or the session?

`createClients` and `createSession` replace how a request gets its SCAPI clients and its session:

```ts
createClients: (routerContext, signal) => ApiClients
createSession: (routerContext, signal) => GraphqlSession
```

The defaults are the storefront's `createApiClients` bound to the request signal, and the cookie or bearer session. You can't choose which credentials the clients send. `createApiClients` reads the request's `scapiAuthenticationContext`, which only the GraphQL guard and the headless session API set.

A custom `createClients` returns clients from `createApiClients(routerContext, { signal })`. Their `stats` count and limit the upstream calls of that operation, and a result without `stats` fails every operation with a `TypeError`. Pass the operation `signal`. Clients created without it are the request's own, so an operation's limit would also refuse the rest of the page request's calls.

Override these options mostly for tests (see the next section) or when a deployment needs to wrap every SCAPI call. To replace the session, implement `GraphqlSession` completely. The default encodes the bearer-token rules from [README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md), so copy from `context/session.server.ts` rather than starting empty.

## How do I test an extension or middleware?

Build an instance with fakes for the clients and the session, and call it through `fetch` with a real `RouterContextProvider`. The helpers are in `__fixtures__`:

| Helper | From | Use |
|--------|------|-----|
| `createRouterContext()` | `__fixtures__/harness` | A `RouterContextProvider` with the app config set |
| `ENDPOINT`, `JSON_HEADERS` | `__fixtures__/harness` | Test URL and JSON content type |
| `asApiClients(clients)` | `__fixtures__/harness` | Gives a hand-made clients object the `stats` that `createApiClients` clients have |
| `createTestGraphql`, `post`, `query`, `codeOf`, `sseParts` | `__fixtures__/harness` | Build an instance, post a body, read the error code, parse SSE |
| `withInjectedYogaOptions` | `__fixtures__/yoga-options` | Required to pass `plugins` or `cors` to `createTestGraphql`. Install it once at the top of the test file with `vi.mock('graphql-yoga', ...)`. Its `cors` stands in for the server's, so it doesn't exercise `DEFAULT_CORS_ALLOWED_ORIGINS` |
| `fakeSession({ mode, basketId, tokens, customer, registered })` | `__fixtures__/session` | A `GraphqlSession` of mocks |

```ts
import { expect, test, vi } from 'vitest';
import { asApiClients, createRouterContext, ENDPOINT, JSON_HEADERS, serveEngine } from '@/graphql/__fixtures__/harness';
import { fakeSession } from '@/graphql/__fixtures__/session';

test('counts the basket items', async () => {
    const getBasket = vi.fn(async () => ({ data: { productItems: [{ quantity: 2 }, { quantity: 3 }] } }));
    const gql = serveEngine({
        createClients: () => asApiClients({ shopperBasketsV2: { getBasket } }),
        createSession: () => fakeSession({ basketId: 'b1' }),
    });

    const response = await gql.fetch(
        ENDPOINT,
        { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ query: '{ basketItemCount }' }) },
        { routerContext: createRouterContext() }
    );

    expect(await response.json()).toEqual({ data: { basketItemCount: 5 } });
});
```

For a non-SCAPI backend, stub `fetch` with `vi.stubGlobal('fetch', ...)` and assert that `init.signal` is an `AbortSignal`. To test middleware, pass it in `middleware` of the same call. To test a schema without running it, use `printSchema(createGraphqlSchema([myExtension]))` for SDL and conflict checks (see `schema/extensions/index.server.test.ts`). For locks, see the `tails` map test in `graphql.server.test.ts`.

## How do I connect other GraphQL systems?

The BFF is a plain GraphQL-over-HTTP server (Yoga) with a printable schema: a source schema that your gateway composes. It isn't a gateway itself ([principle](./README-GRAPHQL.md#how-does-the-bff-work-with-gateways-and-federation)). This section lists what was verified, not what the BFF does for you. The rows marked "Verified" were run against the engine under graphql 17.1.0, with `@graphql-hive/yoga` 0.50.2 and `sofa-api` 0.18.10, the versions pinned in the SDK's `storefront-next-runtime` dependencies (your project doesn't install them). Newer versions can behave differently. Tests cover bearer pass-through (`middlewares/graphql-guard.server.test.ts` and `lib/api-clients.server.test.ts`) and the mutation origin check (`plugins/mutation-guard.server.test.ts`).

| System or goal | Status |
|----------------|--------|
| Any GraphQL client over HTTP | Works, with bearer tokens ([README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md)) |
| Schema registry (Hive and others) | Verified: the printed schema and the introspection result both rebuild the schema they came from, and printing is repeatable. Publish `generated/schema.graphql` from CI. No registry client is installed |
| Hive usage reporting (`@graphql-hive/yoga`) | Verified: add it to the `plugins` array of the `createYoga` call, see [Hive](#hive). Without Yoga, `@graphql-hive/core` reports from an engine operation middleware (also verified) |
| Hive Gateway in front, proxy mode | Verified: queries, variables, mutations and header forwarding through `propagateHeaders`; see [Gateways](#gateways-hive-gateway-mesh-apollo-router) |
| Mesh with a GraphQL source | Verified: queries, variables and schema introspection |
| Schema stitching (`@graphql-tools/stitch`) | Verified: root fields merge with a second schema, and a type merges across both through `@merge` and `@key` |
| Federation subgraph | Verified with an extension you add yourself; see [Federation](#federation) |
| REST API and OpenAPI document from the schema (SOFA) | Verified: queries as `GET`, mutations as `POST`, variables, headers, errors, middleware; see [REST](#rest-sofa) |
| Apollo Explorer (Apollo Studio) | Verified: works as a client of `/api/graphql` |
| Apollo Router, Hive Gateway in supergraph mode, Mesh Fusion | Not tested |
| `@defer` and `@stream` through any of the above | Not tested, except SOFA: one JSON body per request, see [REST](#rest-sofa) |
| Add fields backed by another service | Works: resolvers call that service with `fetch` |
| Persisted-operation ids from another tool | A plugin in the `createYoga` call accepts Hive, GraphQL over HTTP and Relay shapes ([above](#how-do-i-accept-another-id-format)) |

### Hive

- Add the usage plugin to the `plugins` array of the `createYoga` call. `@graphql-hive/yoga` 0.50.2 logs through `yoga.logger`, which Yoga 6 doesn't have, so the first line that it logs throws unless you pass your own logger (for example `new Logger({ level: false })` from `@graphql-hive/logger`).
- `@graphql-hive/yoga` 0.50.2 declares graphql up to 16 as its peer and works under graphql 17.1.0.
- Persisted documents: [another id format](#how-do-i-accept-another-id-format) covers Hive's `documentId`.

### Gateways (Hive Gateway, Mesh, Apollo Router)

- Run the gateway as a separate process. The Hive Gateway packages bring their own Yoga, so they don't belong in the storefront's dependencies.
- Use bearer mode. Cookie sessions don't pass through a gateway.
- The gateway forwards no client headers by default. Configure it to forward the `Authorization`, `sfdc_usid`, `sfdc_dw_dnt`, and `sfdc_shopper_context` headers (Hive Gateway: `propagateHeaders.fromClientToSubgraphs`).
- A mutation through a gateway needs the bearer token. Without a token and without an `Origin`, the BFF answers `MUTATION_ORIGIN_FORBIDDEN`.
- `/api/graphql` rejects introspection in every environment. Give the gateway the SDL file (`generated/schema.graphql`) instead.
- `generated/schema.graphql` declares `@defer` and `@stream`. Any tool that executes a schema built from it in-process must use graphql's `experimentalExecuteIncrementally` instead of `execute`.

### Federation

The BFF doesn't expose a subgraph by default, and composing subgraphs is the gateway's job ([principle](./README-GRAPHQL.md#how-does-the-bff-work-with-gateways-and-federation)). To make the BFF a subgraph, add an extension that declares `_service { sdl }`, `_entities(representations: [_Any!]!)`, the `_Any` scalar, an `_Entity` union, and a `__resolveReference`-style resolver for each entity you federate. This extension makes `Product` an entity, resolved through `loaders.product`:

```ts
import { GraphQLScalarType, valueFromASTUntyped } from 'graphql';
import type { GraphqlContext } from '@/graphql/context/types';
import type { SchemaExtension } from '@/graphql/schema/types';

/** The subgraph's own SDL, served to the gateway: the entities with their `@key`, and the root fields that reach them. */
const SUBGRAPH_SDL = /* GraphQL */ `
    extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
    type Query {
        product(id: ID!): Product
    }
    type Product @key(fields: "id") {
        id: ID!
        name: String
    }
`;

export const federationExtension: SchemaExtension = {
    name: 'federation-subgraph',
    typeDefs: /* GraphQL */ `
        scalar _Any
        type _Service {
            sdl: String!
        }
        union _Entity = Product
        extend type Query {
            _service: _Service!
            _entities(representations: [_Any!]!): [_Entity]!
        }
    `,
    resolvers: {
        _Any: new GraphQLScalarType({
            name: '_Any',
            coerceOutputValue: (value) => value,
            coerceInputValue: (value) => value,
            coerceInputLiteral: (ast) => valueFromASTUntyped(ast),
        }),
        _Entity: { __resolveType: (entity: { __typename: string }) => entity.__typename },
        Query: {
            _service: () => ({ sdl: SUBGRAPH_SDL }),
            _entities: (
                _root: unknown,
                { representations }: { representations: { __typename: string; id: string }[] },
                { loaders }: GraphqlContext
            ) =>
                Promise.all(
                    representations.map(async ({ __typename, id }) => {
                        const product = await loaders.product.load({ id });
                        return product && { ...product, __typename };
                    })
                ),
        },
    },
};
```

- Key `Product` and `Category` by `id`. Don't key `Customer` or `Basket` by a client-supplied id. They resolve from the session, and an id-only reference would skip that check.
- `_entities` takes a list of representations from the caller. Cap its length in your resolver.
- The router's composition tooling (`@apollo/composition`) doesn't support graphql 17. Run composition in the gateway or in CI, not in the storefront.
- With introspection off on `/api/graphql`, `_service { sdl }` stays reachable. Treat the SDL as public.

### REST (SOFA)

[SOFA](https://the-guild.dev/graphql/sofa-api) (`sofa-api`) turns the schema into REST routes and an OpenAPI document at `<basePath>/openapi.json`: a query is a `GET` (arguments in the path or query string), a mutation is a `POST` (arguments in the JSON body), and the response is the field's value. Verified with `sofa-api` 0.18.10, which declares graphql up to 16 as its peer and works under 17.1.0. Add `sofa-api` to the template's dependencies, and add a route (`route('/api/rest/*', 'routes/api.rest.ts')` in `routes.ts`; in the minimal vertical, `extensionRoutes().then((routes) => [...routes, route('/api/rest/*', 'routes/api.rest.ts')])`):

```ts
import { createSofa, createSofaRouter } from 'sofa-api';
import type { Route } from './+types/api.rest';
import { getGraphqlEngine } from '@/graphql/engine.server';

const gql = getGraphqlEngine();

type Part = {
    data?: Record<string, unknown>;
    errors?: unknown[];
    pending?: { id: string; path: (string | number)[] }[];
    incremental?: { id: string; subPath?: (string | number)[]; data?: object; items?: unknown[]; errors?: unknown[] }[];
    completed?: { id: string; errors?: unknown[] }[];
};

/** Runs an operation through the engine and merges the parts of a @defer or @stream result into one result. */
async function run(args: Parameters<typeof gql.engine.execute>[0]) {
    const errors = gql.engine.validate(args.document);
    if (errors.length) return { errors };
    const result = await gql.engine.execute(args);
    if (!(Symbol.asyncIterator in result)) return result;
    const merged: Part = {};
    const paths = new Map<string, (string | number)[]>();
    for await (const part of result as AsyncIterable<Part>) {
        if (part.data) merged.data = part.data;
        const failed = [...(part.errors ?? []), ...(part.incremental ?? []).flatMap((i) => i.errors ?? []), ...(part.completed ?? []).flatMap((c) => c.errors ?? [])];
        if (failed.length) merged.errors = [...(merged.errors ?? []), ...failed];
        for (const { id, path } of part.pending ?? []) paths.set(id, path);
        for (const { id, subPath = [], data, items } of part.incremental ?? []) {
            const target = [...(paths.get(id) ?? []), ...subPath].reduce<any>((value, key) => value[key], merged.data);
            if (items) target.push(...items);
            else Object.assign(target, data);
        }
    }
    return merged;
}

const router = createSofaRouter(
    createSofa({
        basePath: '/api/rest',
        schema: gql.engine.schema,
        context: ({ request, routerContext }: any) => gql.createContext(routerContext, request, 'http'),
        execute: run as never,
    })
);

// Bearer clients only, see below.
const handle = ({ request, context }: Route.LoaderArgs | Route.ActionArgs) =>
    request.headers.get('authorization')
        ? router.fetch(request, { routerContext: context })
        : new Response(null, { status: 401 });
export const loader = handle;
export const action = handle;
```

- **Validation is yours.** SOFA and `engine.execute` validate nothing, so the depth, alias and field limits and the exclusive-mutation rules (`DEFAULT_GRAPHQL_RULES`) do not run unless `execute` calls `engine.validate` first, as `run` does. Operation and field middleware (the upstream-call limit, logging) run as usual.
- **No origin check.** The mutation guard is a Yoga plugin, so it does not run on this route. Accept bearer tokens only, as the example does ([README-GRAPHQL-AUTH.md](./README-GRAPHQL-AUTH.md)).
- **No streaming.** SOFA answers one JSON body per request and never adds `@defer` or `@stream` itself. An incremental result handed to it unmerged fails with `500`; `run` waits for every part and merges them, which costs the latency a stream saves. Clients that need incremental delivery call `/api/graphql`.
- **`depthLimit`** (default `1`) counts how often a type repeats in the selection SOFA generates, not the nesting depth.
- **Not covered:** SOFA's subscription webhooks, and the OAuth guest-to-registered basket merge; use the OAuth token endpoint for that flow.

### Integration seams

- `schema/extensions/index.server.ts`: the list of SDL and resolvers merged into the schema. It's a list that you edit, not an option.
- `middleware` and `rules`: apply to HTTP and in-process alike.
- `createClients` and `createSession`: change how a request reaches SCAPI and who the shopper is.
- `generated/schema.graphql` and `generated/persisted-operations.json`: build-time inputs for other tooling.
- `engine` and `createContext` of `getGraphqlEngine()`: the engine the in-process executor and the HTTP server use.

### Not available

- No automatic discovery of extensions under `src/extensions/*`.
- No documented way to change the Yoga landing page, batching, or error masking besides editing `graphql.server.ts` and `plugins/engine.server.ts`.

## How do I remove the GraphQL feature?

Three extension keys own GraphQL. Remove the independent session API separately with `sfnext extensions remove -e SFDC_EXT_AUTH_SESSIONS`.

| Key | Owns |
|---|---|
| `SFDC_EXT_GRAPHQL_SCHEMA` | All of `src/graphql/` (engine, Yoga server, `execute` and its remote client, schema, resolvers, guards), the code generator and its scripts and dependencies, and all the guides: `README-GRAPHQL.md`, `-AUTH`, `-CUSTOMIZATION`, `-DEPLOYMENT`, `-EXECUTE`, `-SECURITY`, and `-GETTINGSTARTED` |
| `SFDC_EXT_GRAPHQL_TRANSPORT_HTTP` | `/api/graphql`, `/api/graphiql`, the HTTP operation modules, and the persisted-operations manifest |
| `SFDC_EXT_GRAPHQL_TRANSPORT_REMOTE` | The executor endpoint `/api/graphql-remote` that lets another project run `execute` on this one |

The two transports depend on the schema extension. At generation, leave the keys off. In an existing project, `sfnext extensions remove -e <key>` removes one transport and keeps the BFF engine, and `-e SFDC_EXT_GRAPHQL_SCHEMA` removes the schema together with both transports. The command also removes the matching `package.json` entries, the ignore and workspace entries, and the `@sfdc-extension-*` blocks in `root.tsx`, `config.server.ts`, `vite.config.ts`, `vitest.config.ts`, and `security-headers.server.ts`. The guides are the schema extension's `files` in `src/extensions/config.json`, so removing a transport keeps them. The rules for the rest are in `instructions/uninstall-graphql-*.mjs`, and `--strict` fails on a rule that matches nothing.

Removing the schema extension also removes `execute`, the remote client, and the code generator. The whole GraphQL feature goes.

There's no `sfnext extensions install` path back. The extensions have no installation instructions, and `install` copies only their folders and guides, not the engine, the dependencies, or the wiring outside them. To get the BFF back, generate a project with the keys on, or restore the removed files from version control.

Afterward, run `pnpm typecheck`, `pnpm lint`, and `pnpm test`. You must also check every `gql('...')` call and every test in your own code that uses the engine or the endpoints.

The removal leaves these general-purpose hooks in the core. Nothing uses them without the BFF, and they cost nothing at runtime. Delete them if you want the code gone:

| Where | What |
|-------|------|
| `src/lib/api-clients.server.ts` | `BEARER_CONTEXT_HEADERS`, the `contextHeaders` member of `ScapiAuthentication` with its forwarding in the bearer branch, the `signal` option of `createApiClients`, and the `stats` member with the `count` fetch layer. Their tests and fixtures in `src/lib/api-clients.server.test.ts`, `src/lib/api-clients.authorization.integration.test.ts` and the `BEARER_CONTEXT_HEADERS` mock entry in `src/middlewares/auth.server.test.ts` go with them |
| `src/lib/api-clients.stats.server.ts` | The module, with its test and integration test |
| `src/middlewares/auth.server.ts` | The `signal` option of `loginRegisteredUser` |

The bearer credential source (`scapiAuthenticationContext`, the `authentication` parameter of `publishRequestAuth`), `authRequestPolicyContext`, `maintenanceResponseContext` and `ErrorCode.SERVICE_UNAVAILABLE` are part of the auth and maintenance middlewares. Keep them.
