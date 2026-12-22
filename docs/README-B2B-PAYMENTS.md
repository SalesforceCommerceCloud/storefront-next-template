# B2B card checkout

The native checkout supports Salesforce Payments with Stripe **test-mode card payments** for both legacy checkout and Streamlined Place Order. Raw card fields stay in Stripe-hosted iframes. Live payments and saved wallets are not enabled.

## Configuration

Use the existing native commerce and authentication settings. The B2B project's `config.server.ts` declares an empty payment-method-set default:

```typescript
app: {
    commerce: {
        b2b: {
            paymentMethodSetDeveloperName: '',
        },
    },
},
```

Set your store's non-secret method-set key in the deployment environment:

```dotenv
PUBLIC__app__commerce__b2b__paymentMethodSetDeveloperName=<your-payment-method-set-key>
```

Payments require an explicit selection; an empty value does not discover or select a merchant account. `B2B_PAYMENT_METHOD_SET` takes precedence over the resolved configuration.

| Setting | Purpose |
| --- | --- |
| `PUBLIC__app__commerce__b2b__paymentMethodSetDeveloperName` | Deployment selection for the Salesforce Payments method set |
| `B2B_PAYMENT_METHOD_SET` | Optional non-secret server override; takes precedence over `paymentMethodSetDeveloperName` |
| `B2B_COMMERCE_SESSION_SECRET` | Server-only signing secret for commerce bindings and checkout-review tokens |

The method set must allow the storefront origin. Its public initialization data is loaded on the server; provider credentials are never browser configuration. Checkout must have saved contact information, delivery addresses/methods and completed calculations before payment.

Billing uses the same [country-specific address model](./README-B2B-CHECKOUT.md#country-specific-addresses) as shipping, including separate billing addresses. Billing countries include all active, visible org countries; shipping remains limited to the store's destinations. Empty or unsupported regions are omitted from payment requests; accepted payments still require fresh checkout verification.

## Native persistence

Salesforce Payments stores the native intent, and B2B Commerce stores the checkout, payment association and order. No additional payment database or adapter is required.

The server retains encrypted, HttpOnly resume data for the issued intent and the checkout's pre-existing order reference. This is a locator and verification context, not a saved payment outcome. Status comes from fresh provider/native reads; completed confirmation always performs a native order lookup. Resume data survives application process restarts when the signing secret remains stable.

The backend-for-frontend (BFF) selects the sequence from the store's `placeOrderV2Enabled` capability:

| Store checkout | Payment and order sequence |
| --- | --- |
| Legacy | Create intent → confirm card → verify payment → PostAuth → place order |
| Streamlined Place Order | Prepare order → prepare payment group → confirm card → verify payment → submit order |

The BFF revalidates the reviewed checkout before creating an intent and before submitting the order. Streamlined payment groups are bound to the native cart and retained in the encrypted resume cookie. An explicit status check first looks up the native order and continues only if it is not yet available. Native closed/pending carts cannot be paid again. Unknown responses are never automatically retried within a request.

The qualified legacy guest API has no established intent retrieval by cart. Retain the issued resume cookie; deleting or expiring shopper sessions is not a payment cancellation. Simultaneous initial preparations can create different provider intents. Losing the initial response and resume cookie also prevents intent reuse: status returns missing and a later explicit Pay creates another intent. Cross-process duplicate-payment prevention and recovery without resume credentials remain unsupported; an in-page double-click guard is not a distributed lock.

## Recovery

| Outcome | Shopper behavior |
| --- | --- |
| Checkout changed since review | Refresh checkout and review the new total before paying; no provider intent is created |
| Card declined | Correct card details and explicitly retry the retained intent |
| Interrupted provider confirmation | Check payment status before retrying |
| Provider accepted, finalize request lost | Reload retains the accepted intent; Check payment status completes native association/order without another provider confirmation |
| Payment accepted, order unconfirmed | Check status; do not submit another payment |
| Order accepted, summary pending | Read-only confirmation checks wait for the native summary |
| Completed order | Reload performs an authorized native lookup; its consumed cart is cleared without deleting a newer cart |

Guest order lookup uses native guest session credentials, retained contact verification and the signed visitor/cart binding. An order reference or email alone does not authorize access. Optional sign-in/account transitions and registered-buyer purchasing need separate qualification for the store.
