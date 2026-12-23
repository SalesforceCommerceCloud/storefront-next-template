# Incremental GraphQL delivery in a storefront loader

If you already use `fetchProductById`, start with [the same product lookup using SCAPI and GraphQL](./README-GRAPHQL-GETTINGSTARTED.md#from-scapi-to-graphql-in-a-loader). That walkthrough introduces `gql` and `execute` with an ordinary loader.

Here the shopper should see the product name while pricing and availability load. **Await `execute` once and return the fragment promises to React Router.** The product itself stays plain.

[Product page example](#build-a-product-page) · [Result shape](#what-execute-returns) · [Response paths](#find-a-deferred-value) · [Errors](#handle-errors-and-completion) · [Migration](#migrate-an-existing-loader) · [SDK internals](#how-the-sdk-assembles-the-result)

## Build a product page

Keep `id` and `name` in the initial selection. Move `price` and `currency` into one fragment because the page displays them together. Give `inventory` its own fragment so the page can show availability as soon as it arrives.

| Part of the page | With the original query | With two labeled `@defer` fragments |
|---|---|---|
| Name | `data.product.name` | `data.product.name` |
| Price | `data.product.price` and `data.product.currency` | `deferred.product.pricing` resolves to `{ price, currency }` |
| Availability | `data.product.inventory` | `deferred.product.availability` resolves to `{ inventory }` |

GraphQL sends the initial result and later patches to the storefront server. React Router streams the promises returned by the loader to the page. This works with [local or remote execution](./README-GRAPHQL-EXECUTE.md).

```tsx
// routes/product.$id.tsx
import { Suspense } from 'react';
import { Await } from 'react-router';
import { execute } from '@/graphql/execute.server';
import { gql } from '@/graphql/generated/in-process/gql';
import type { Route } from './+types/product.$id';

export async function loader({ request, context, params }: Route.LoaderArgs) {
    const { data, deferred } = await execute(
        { request, context },
        {
            query: gql(`
                query ProductDetails($id: ID!) {
                    product(id: $id) {
                        id
                        name
                        ... @defer(label: "pricing") {
                            price
                            currency
                        }
                        ... @defer(label: "availability") {
                            inventory { orderable }
                        }
                    }
                }
            `),
            variables: { id: params.id },
        }
    );

    if (!data.product || !deferred.product) throw new Response('Not found', { status: 404 });
    return { product: data.product, deferred: deferred.product };
}

export default function ProductPage({ loaderData }: Route.ComponentProps) {
    const { product, deferred } = loaderData;
    return (
        <>
            <h1>{product.name}</h1>
            <Suspense fallback={<p>Loading price…</p>}>
                <Await resolve={deferred.pricing} errorElement={<p>Price unavailable.</p>}>
                    {({ price, currency }) => (
                        <p>{price == null || !currency ? 'Price unavailable.' : `${price} ${currency}`}</p>
                    )}
                </Await>
            </Suspense>
            <Suspense fallback={<p>Checking availability…</p>}>
                <Await resolve={deferred.availability} errorElement={<p>Availability unknown.</p>}>
                    {({ inventory }) => {
                        if (inventory?.orderable == null) return <p>Availability unknown.</p>;
                        return <p>{inventory.orderable ? 'Available to order' : 'Unavailable to order'}</p>;
                    }}
                </Await>
            </Suspense>
        </>
    );
}
```

The loader returns `deferred: deferred.product`. That choice shortens `deferred.product.pricing` in the loader to `loaderData.deferred.pricing` in the component. Returning `{ data, deferred }` instead would preserve the full paths. In either case, pass the original promises to `<Await>`.

The pricing boundary renders both fields together. The availability boundary can finish first or fail independently. A successful response with `inventory: null` reaches the render callback, while a rejected promise triggers `errorElement`. The SCAPI planner can fetch both fragments in one follow-up request, so the number of labels does not determine the number of network requests.

## What `execute` returns

For an existing product, the result of `execute` in the example above has this shape before the loader chooses its route props.

```ts
type ProductResult = {
    data: {
        product: { id: string; name: string | null };
    };
    deferred: {
        product: {
            pricing: Promise<{ price: number | null; currency: string | null }>;
            availability: Promise<{ inventory: { orderable: boolean | null } | null }>;
        };
    };
    completed: Promise<readonly GraphQLError[]>;
};
```

- **`data`** is a snapshot of the initial fields. Later results never change it.
- **`deferred`** follows the response paths. Each active `@defer` label gives you one promise for the fields in that fragment. Active `@stream` lists also live here.
- **`completed`** resolves with collected errors when delivery ends. Awaiting it in a loader delays rendering and leaves the two trees separate.

If the product lookup returns `null`, both `data.product` and `deferred.product` are `null`. The loader above checks both before returning the route props.

## Find a deferred value

Follow the **response path** to the object, then use the **fragment label** to find its promise. A single operation can select multiple root fields. Its operation name never becomes a path segment.

| Query selection | Initial data | Deferred value |
|---|---|---|
| Product with the two fragments above | `data.product` contains `id` and `name` | `deferred.product.pricing` and `deferred.product.availability` |
| Alias `primary: product` | `data.primary` | `deferred.primary.pricing` |
| Pricing on every item in `products` | `data.products[i]` | `deferred.products[i].pricing` |
| A root fragment labeled `featured` | Other eager root fields | `deferred.featured` |
| `hits @stream(initialCount: 4)` inside `productSearch` | Other search fields | `deferred.productSearch.hits` |

A plain operation returns `deferred: {}`. Only branches with incremental selections need containers in `deferred`. A skipped parent is absent. A null parent or list item stays null at the same path, so list indices line up.

### Choose stable labels

Use a unique label for each directive in the operation. One directive applied to many list items reuses its label at each index. A label that would overwrite a stream or another deferred branch at its path fails generation.

The runtime and generator name unlabeled fragments `__defer_0`, `__defer_1`, and so on in document order, skipping explicit labels already in use. Reordering the query can change these names. Use explicit labels for properties that components depend on.

### Handle conditional pricing

To let the caller decide when pricing arrives, add `$later: Boolean!` to the operation variables, supply `later` in the loader’s `variables`, and use this pricing fragment.

```graphql
... @defer(label: "pricing", if: $later) {
    price
    currency
}
```

When `later` is true, the fragment has a promise. When false, the fields appear directly on the product. The generator marks the promise and the initial fields optional. In the page above, replace the pricing boundary with this expression. The null check preserves a price of zero.

```tsx
{deferred.pricing ? (
    <Suspense fallback={<p>Loading price…</p>}>
        <Await resolve={deferred.pricing} errorElement={<p>Price unavailable.</p>}>
            {({ price, currency }) => (
                <p>{price == null || !currency ? 'Price unavailable.' : `${price} ${currency}`}</p>
            )}
        </Await>
    </Suspense>
) : (
    <p>{product.price == null || !product.currency ? 'Price unavailable.' : `${product.price} ${product.currency}`}</p>
)}
```

`@skip` and `@include` can omit the whole fragment or individual payload keys. If all fragments on an existing product are disabled, `deferred.product` can be empty. Check the specific label. A leaf selected eagerly and in a deferred fragment remains available in `data`.

### Follow nested fragments

Two fragments on the same object have sibling labels, even if one is written inside the other. The outer promise can resolve before the inner one.

When a fragment introduces a new object, the path to that object's deferred children becomes available asynchronously. For example, add this fragment to the product selection.

```graphql
... @defer(label: "details") {
    primaryCategory {
        id
        ... @defer(label: "heading") { name }
    }
}
```

After the product null check, the loader can return `deferred.product.details` and `deferred.product.primaryCategory` separately. These expressions show the values available at each step.

```ts
const { primaryCategory } = await deferred.product.details; // { id } or null
const categoryFragments = await deferred.product.primaryCategory; // { heading: Promise<...> } or null
const heading = await categoryFragments?.heading; // { name } or undefined
```

Use these awaits only where you need the resolved values. To keep the page streaming, pass the promises through the loader unchanged.

### Render a streamed list

A stream uses the list field's response key. For `hits @stream(initialCount: 4)`, render `deferred.productSearch.hits.items` and pass `next` to `<Await>`. Each subsequent chunk has its own `items` and `next`. The last `next` resolves to `null`, including when the initial chunk already contains every item. See the [recursive list component](./README-GRAPHQL.md#streaming-defer-and-stream-to-the-page).

| Combination | What to read |
|---|---|
| Streamed items with incremental children | Each non-null item carries its own `{ data, deferred }` pair. |
| Stream inside a deferred fragment | The stream's field path in `deferred` holds a promise for the stream. The fragment payload excludes the stream. |
| `@stream(if: false)` | An ordinary list in the current selection. Its items can still have deferred children. |

## Handle errors and completion

| Event | Default `errorPolicy: 'throw'` | `errorPolicy: 'return'` |
|---|---|---|
| Initial GraphQL error | `execute` rejects. | Inspect `errors`. A failed root can make both trees null. |
| Later GraphQL error | The affected fragment promise or stream's `next` rejects. Handle it with `errorElement`. | Inspect `completed`. A failed field can be null or undefined. |
| Delivery ends | `completed` resolves with errors that had no promise left to reject. | `completed` resolves with GraphQL errors from all parts. |

An abort or transport failure can reject the initial call or outstanding promises under either policy. Once returned, `completed` never rejects. An empty error list alone does not establish that delivery succeeded. Keep raw GraphQL errors on the server. See the [error contract and generator limits](./README-GRAPHQL.md#what-execute-returns-for-defer-and-stream).

## Migrate an existing loader

1. Upgrade the runtime and generator together. Give related fields a shared fragment label and separate fields that should render independently.
2. Run `pnpm graphql:generate` after editing the query. Refresh any persisted operations that use the changed query text.
3. Destructure `deferred` alongside `data` and update each consumer.

| Previous access | New access |
|---|---|
| Separate `data.product.price` and `data.product.currency` promises | One `deferred.product.pricing` promise resolving to `{ price, currency }` |
| `data.product.inventory` promise | `deferred.product.availability` resolving to `{ inventory }` |
| `data.productSearch.hits` stream | `deferred.productSearch.hits` stream |

Use `ProductDetailsQuery` for the initial data and `ProductDetailsQueryDeferred` for the asynchronous tree. To derive them from the document, use `InProcessResultOf<typeof ProductDetailsDocument>` and `InProcessDeferredOf<typeof ProductDetailsDocument>` from `@salesforce/storefront-next-runtime/graphql`. The HTTP client types and wire format keep their existing semantics.

## How the SDK assembles the result

### Local and remote execution


Both `src/graphql/execute/local.server.ts` and `src/graphql/execute/remote.server.ts` pass an engine to `createInProcessExecutor` from `@salesforce/storefront-next-runtime/graphql`. Here “in-process” describes the interface the loader uses. The engine can run elsewhere.

- The local engine runs the operation and returns either a single result or an `initialResult` and an async iterator called `subsequentResults`.
- The remote engine reconstructs the same interface from the [executor protocol](./README-GRAPHQL-EXECUTE.md). The BFF sends GraphQL data and delivery metadata. Promises stay in the storefront process.
- Yoga serves the separate HTTP GraphQL endpoint. The loader adapter consumes the engine interface directly.

The implementation lives in `packages/storefront-next-runtime/src/graphql/in-process.ts` in the SDK repository. Start with `createInProcessExecutor` for the execution lifecycle and `createTree` for the field-level conversion.

### Initial result and pending fragments

The initial result identifies two pending fragments at the same path. The delivery IDs identify patches on the wire. The labels identify promises in the loader.

```json
{
  "data": { "product": { "id": "p1", "name": "Shoes" } },
  "pending": [
    { "id": "0", "path": ["product"], "label": "pricing" },
    { "id": "1", "path": ["product"], "label": "availability" }
  ],
  "hasNext": true
}
```

1. **Find the response keys.** Before execution, `labelDefers` supplies unique labels for any unlabeled fragments. The adapter uses `collectDeferredFragments` to map the query’s labels to response keys. Here `pricing` selects `price` and `currency`, and `availability` selects `inventory`.
2. **Locate the parent.** `tree.start` copies the initial data and indexes objects by path. `announce` registers both delivery IDs against the product. A fragment repeated across list items can have the same label at several paths, each with its own ID.
3. **Track delivery privately.** `arm` creates internal placeholders for missing fields. Existing keys, including `null`, keep their values. Field ownership lets the assembler handle shared leaves and transfer them to another pending fragment after a failure.
4. **Build the public result.** `projectDelivery` follows the selected operation, aliases, fragment spreads and conditions. It copies eager keys into the initial view and groups each fragment’s fields into one promise in the parallel view. The loader can now return both trees. Each promise resolves once its selected fields are available. The initial snapshot stays unchanged.

### Subsequent patches

Suppose availability arrives first. The page shows “Available to order” while the price fallback remains visible.

```json
{
  "incremental": [{ "id": "1", "data": { "inventory": { "orderable": true } } }],
  "completed": [{ "id": "1" }],
  "hasNext": true
}
```

A background loop feeds each part to `tree.apply`. The ID identifies the delivery. An optional `subPath` extends its path. `merge` stages incoming values so nested streams can be shaped before promises resolve. This patch resolves `deferred.product.availability` with `{ inventory: { orderable: true } }` and retires ID `1`.

```json
{
  "incremental": [{ "id": "0", "data": { "price": 89.95, "currency": "EUR" } }],
  "completed": [{ "id": "0" }],
  "hasNext": false
}
```

The pricing patch resolves `deferred.product.pricing` with both fields and the page shows “89.95 EUR”. The order can reverse without any loader changes.

### Two meanings of `completed`

| Where it appears | Type | Meaning |
|---|---|---|
| GraphQL response part | Array of entries with delivery IDs | Retires the listed IDs. Other deliveries can still be pending. |
| Loader result from `execute` | Promise for the operation | Resolves once consumption ends with the errors collected under the selected policy. |

### Keep generated types aligned

The generator’s `describeOperation` in `packages/storefront-next-dev/src/graphql/operation-shape.ts` tracks selections by response key and fragment scope. `deliveryShapes` projects those into the initial and deferred types. `generate-in-process.ts` emits the document with the deferred tree as its third type parameter for incremental operations. The executor infers both result trees from this document.

When changing delivery behaviour, compare the generated types with runtime results for both values of each condition. Check `generate-in-process.test.ts` and `generate-operations.test.ts` in the dev package, `in-process.test.ts` and `remote-engine.test.ts` in the runtime package, and the template’s `graphql.server.test.ts` against the generated fixtures.
