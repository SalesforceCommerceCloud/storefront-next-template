# B2B checkout

## Configuration

B2B defaults live in the B2B project's `config.server.ts`. Existing `PUBLIC__app__commerce__b2b__*` paths configure Connect API, authentication, catalog images and payment selection. Credentials remain server-only.

The B2B configuration sets `runtime.integrations: []`, so the SDK starts without SCAPI credentials. SLAS-only login features and search suggestions remain disabled after environment overrides. See [card checkout](./README-B2B-PAYMENTS.md) for payment configuration.

## Native storefront

### Country-specific addresses

Checkout loads your org's active, visible country and region choices from `/connect/i18n/statecountry`. Configure accepted codes in Salesforce State and Country/Territory Picklists and shipping destinations in the store's Ship-To Countries settings.

| Setting | Source |
| --- | --- |
| Shipping countries | Store `shippingCountries`, intersected with active, visible org countries |
| Billing countries | All active, visible org countries |
| State/province choices | The selected country's active, visible org regions |
| Required fields | Pinned Google libaddressinput country requirements, applied by both the form and server |

Changing country clears the previous region. Countries with no enabled regions hide the field and omit it from native and payment requests; checkout never substitutes free-text regions. City and postal code are required only where the country dataset requires them. Unavailable metadata blocks address saves and new payments until a successful status read; it isn't treated as an empty region list.

The compact requirements dataset is in `lib/address/required-fields.json`. It contains provenance and attribution to Google libaddressinput address metadata under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with requirements reduced to the fields this checkout supports. The dataset runs on the server; the browser receives only each enabled country's resolved fields and choices. These checks don't replace native shipping, tax or provider validation. Address country doesn't change the existing cart's currency.

The normal B2B storefront provides guest and registered-buyer cart and checkout entry. Guest-enabled stores permit purchasing without sign-in. **Continue to checkout** starts or resumes a native session in one gesture; checkout GETs rehydrate existing resources. Completed checkout carts remain editable when shoppers return to shopping: native item changes preserve cart/checkout identity and saved contact/delivery data while refreshing calculations. The backend can split deliveries and recalculate method selections. Each native delivery group has independent address and method controls; selections come from completed native reads. Guest contact name, email and phone are saved through checkout `contactInfo`. Registered-buyer email comes from `/myprofile`; saving a phone number updates that profile separately. Delivery edits require a recipient, a supported shipping country and an authorized group. Native cart lines and group membership are joined to checkout totals on the server.

Saves show progress and confirmation beside the submitted contact, address or delivery-method form. Write acceptance, saved details and checkout calculations are separate outcomes. Accepted or uncertain saves receive at most ten automatic read-only status checks; matching completed readback confirms the save. If checks pause, use the section's **Check status** control. A mismatch preserves your draft for review; validation errors allow correction. Mutations are never automatically replayed. Pending calculations show estimated totals; unavailable confirmation shows last confirmed amounts. Shipping and other charges remain combined when the backend supplies no reliable breakdown; uncalculated amounts remain unknown.

Cart changes display the backend's settled quantities and totals, including changes accepted from another tab. PDP controls, cart lines and the header count share the latest cart read across shopping navigation. Returning to a tab does not trigger a read; explicit cart actions and page loads reconcile backend state. Pending changes disable further edits while bounded read-only checks run. If checks pause or fail, use the status control to read again; an ambiguous write requires review before another submission.

If another change is still processing before an add can be submitted, an error toast says **basket was unavailable for adding item(s)**. No add is sent. Status checks re-enable **Add to cart** after settlement, and the shopper retries explicitly. Accepted or uncertain writes never show this retry-safe toast.

Confirmed mutation rejections are separate from cart health. A settled, error-free authorized readback keeps other products and cart edits available; rejected-add feedback belongs to the product attempt and does not follow navigation to another product. Failed reads, cart errors and uncertain writes still require status review. The observed missing-best-price rejection shows **This item cannot be added because its price is unavailable.** Other processing errors use generic rejection feedback.

PDP **Add to cart** waits for the existing server-loaded buyer price. Missing or invalid prices keep Add disabled with an explanation; an explicit zero price remains valid. This uses the same pricing promise as the displayed price and makes no extra pricing request. Price availability is scoped to the buyer/guest and returned currency, and does not guarantee backend purchase eligibility. Selling-model-specific pricing is not currently selected by this purchase flow.

Retained cart/checkout identifiers use a signed HttpOnly cookie. Set `B2B_COMMERCE_SESSION_SECRET` to a stable random signing secret; `B2B_CLIENT_SECRET` is the fallback. This binding does not provide distributed finalization coordination or durable payment attempts.

The adapter targets the v63 Connect contract. Buyer-specific responses and supported shipping countries need store-specific qualification. Provider payment, order placement and authoritative confirmation are not enabled yet.

## Shared presentation

`CheckoutContactFields` and `CheckoutAddressFields` in `components/checkout/field-layouts.tsx` accept labeled control slots. `CheckoutDeliveryOption` accepts a radio control, its ID, a name, optional description and formatted price. The retail and native B2B flows use these same layouts; callers own form values, validation, translations, selection and submission. Add optional verification, address suggestions or saved-address behavior through the caller rather than the shared views.

## Guest authority

Native guest cart credentials are held in a separate signed HttpOnly cookie and survive browsing-token renewal. Visitor changes and guest-to-buyer identity changes cannot reuse the retained purchase binding. Optional sign-in does not yet reconcile a guest cart into the buyer's cart.

Guest cart and checkout capabilities must be explicitly enabled. Set `commerce.b2b.siteId` to the Experience Cloud site ID if its public bootstrap does not expose exactly one site ID. Delivery calculations can return incomplete `202` responses; only completed, validated reads supply new checkout fields. Payment, order placement and guest order confirmation remain unavailable until their integrations are qualified.
