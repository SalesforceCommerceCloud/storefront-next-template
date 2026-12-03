# Grocery confirmation, order history and repeat purchases

Grocery displays the order's saved native quantities, options, currency and line/order amounts. Weighed lines and their totals remain labelled as estimates. Missing native money or quantities are shown as unavailable; they do not become zero, one, a current price or the browsing currency.

## Merchant configuration

Enable repeat controls with `app.pages.orderDetail.allowReorders`. The Grocery overlay enables this setting; disabling it hides detail-line, whole-order and last-order repeat controls. Guest repeats reuse the existing signed per-order verification and native lookup without OMS expansion; expired or invalid verification requires the normal lookup flow again. Guest lookup keeps its allowed-field redaction. It only shows fields the merchant permits in that native lookup flow.

Default guest disclosure includes native currency, order-discounted line money, option IDs/values and bonus-line markers so order history and repeat actions retain their meaning. Option free text stays excluded by default. Existing merchant allowlists remain authoritative; review these fields when enabling lookup with a customized allowlist.

| Native field | Use |
|---|---|
| `Product.unit` | Sales unit used to label the saved quantity; kg, g, lb and pieces retain their native semantics |
| `Product.minOrderQuantity`, `stepQuantity` | Current quantity rules checked when repeating a request |
| `Product.unitQuantity`, `unitMeasure` | Current nominal content where rendered on purchase/cart surfaces; order history and confirmation do not render calculated nominal piece weight |
| Original Commerce order line `quantity` (read without OMS expansion) | Requested amount used by Grocery repeat actions; enriched history quantities are display-only |
| Order line `optionItems` | Saved option IDs/values, displayed using saved text or IDs and revalidated on repeat |
| Order line extended prices and order `currency`, `orderTotal` | Historical estimate; current catalog pricing does not rewrite it |

Unit labels are hydrated from the current catalog, including lines beyond the last-order thumbnail limit. They are not historical snapshots. A merchant changing a product's sales unit after orders were placed can therefore change that label; this implementation does not invent a new snapshot property. Missing product metadata is reported without guessing units. Grocery headers count regular, non-bonus product lines rather than adding kg, lb and piece quantities.

## Repeat behavior

Line Buy Again adds the original requested amount, including when the SKU already exists in the basket. Whole-order repeat submits each regular, non-bonus line's saved request. A valid saved amount need not remain one of today's shortcut buttons. Native basket responses and current price/stock validation govern the result.

Unavailable products, changed native quantity rules and removed/malformed saved options are reported as skipped; saved options are never silently replaced with current defaults. Old promotional bonus awards are excluded and any new award is recalculated by the basket. Current native variants remain identified by the saved product ID. Partial and failed repeat actions report feedback instead of claiming a full repeat.

Order/product hydration uses the existing native Products API batch limit so large mixed orders retain quantity/estimate presentation in account and supported guest detail. Ownership remains enforced by the authenticated order API and guest verification; a denied order read does not write the basket.

## Acceptance boundary

Validate the Grocery storefront through selection, basket, checkout, placement, confirmation, account order history and supported guest order details, line repeat and whole repeat. Cover fractional kg/g/lb, whole pieces, fixed packs, options/variants, offers, empty/existing baskets, reload, changed stock/rules, denied ownership and keyboard/mobile behavior. Record actual source/artifact revisions and native request/response quantities and amounts. Validate each released version with current native responses.

The native minimum order quantity supplies the initial amount when no choice is made; an independent default field is not required. Native minimum and increment define valid quantities, and the Storefront selects quick buttons from that domain. A separate persisted finite-list field is not assumed. Repeat purchases retain any valid saved amount even when it differs from the current quick-button subset. Picking, weight amendments, later payment adjustments, notifications and actual-versus-estimated reporting are outside this feature change.
