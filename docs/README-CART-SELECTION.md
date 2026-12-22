# Cart selection and departments

Configure `uiConfig.pages.cart` to enable these features:

- `bulkSelection`: let shoppers select and remove multiple cart lines.
- `departmentOrder`: provide root category IDs in display order. Omit it for a flat cart.
- `catalogDepartmentGrouping`: in Grocery, use visible catalog navigation departments in catalog order. While navigation loads, the cart remains usable as a flat list. When departments arrive, the cart groups the items while preserving selection and focus.
- `countMode`: use `lines` to count cart lines or `units` to count quantities.

Selection and department labels are supplied for en-US, en-GB and fr-FR. Add translations for other supported locales when enabling these features.

Bulk removal posts repeated `itemId` fields to `resourceRoutes.cartItemsRemove`. The action validates the IDs against the shopper's basket and sends one multi-item basket update with quantity zero. If the result is uncertain, it returns a conflict and the cart refreshes before another removal can be attempted.

Department grouping uses each product's primary-category ancestry. Unmapped products appear last. The cart loader must request the `primary_category` expansion when grouping is enabled.
