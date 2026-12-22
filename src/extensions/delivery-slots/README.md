# Delivery Slots Extension

Surfaces Salesforce Scheduler delivery and collect windows as a shipping-step selector. Shoppers choose a home-delivery or collect-at-boutique time window; availability is checked against ServiceTerritory coverage postal codes.

## Modes

| Mode | Cart | Checkout |
|---|---|---|
| `store` | "Pick a Time Slot" button → boutique list → slot calendar | `CheckoutStoreSlotCard` replaces ShippingOptions |
| `address` | Hidden | Gateway radio → `DeliverySlotMethodExpansion` inline picker |

Configure via `app.deliverySlots.mode` (default `address`).

After a successful delivery booking with a basket ID, the delivery postcode and basket ID are stored in JavaScript-readable, `SameSite=Strict` session cookies alongside the slot. The postcode is restored only for the same basket and store; these cookies are cleared when the booking is cleared or replaced by a collection booking.

## Core Scheduler data requirements

Each Salesforce Core org used as the scheduler backend must have the following data provisioned.
Run `storefront-datasets/luxury-core/scripts/1-seed-work-types.apex` to provision idempotently,
then `verify-luxury-core.apex` to verify.

### WorkTypeGroups

| Group | Purpose |
|---|---|
| `Boutique Delivery Slots` | Home-delivery time windows; WorkTypes linked here drive the Deliver tab |
| `Boutique Collect Slots` | Collect-at-boutique windows; drives the Collect tab |

### WorkTypes (Boutique Delivery Slots)

| ExternalId__c | Name | Start | End | MaxDeliveries | SN_ShippingMethodId__c |
|---|---|---|---|---|---|
| `deliver-morning` | Free Morning | 08:00 | 11:00 | 10 | `home-delivery-standard-usd` |
| `deliver-afternoon` | Standard Afternoon | 12:00 | 15:00 | 10 | `home-delivery-standard-usd` |
| `deliver-evening` | Premium Evening | 17:00 | 20:00 | 10 | `home-delivery-premium-usd` |
| `deliver-gateway` | Home Delivery Gateway | null | null | null | `home-delivery-slots-usd` |

> **Gateway anchor:** `Home Delivery Gateway` has no slot times and `SN_MaxDeliveries__c = null`. The BFF filters it from availability (`null → 0, 0 > 0 = false`). It exists only so `resolveWorkTypeGroupIdByShippingMethodId('home-delivery-slots-usd')` can find the `Boutique Delivery Slots` group before a slot is confirmed.

### WorkTypes (Boutique Collect Slots)

| ExternalId__c | Name | Start | End | MaxDeliveries | SN_ShippingMethodId__c |
|---|---|---|---|---|---|
| `collect-morning` | Collect Morning | 10:00 | 13:00 | 10 | `collect-in-store-usd` |
| `collect-afternoon` | Collect Afternoon | 14:00 | 17:00 | 10 | `collect-in-store-usd` |
| `collect-evening` | Collect Evening | 17:00 | 20:00 | 10 | `collect-in-store-usd` |

### ServiceTerritoryWorkType (required per boutique territory)

Every boutique ServiceTerritory must have `ServiceTerritoryWorkType` records linking all 6 slot WorkTypes (3 deliver + 3 collect). Missing assignments cause slots to resolve from blank-coverage fallback territories, showing incorrect "Free" prices.

Territories: `ln-boutique-london`, `ln-boutique-paris`, `ln-boutique-geneva`, `ln-boutique-newyork`, `ln-boutique-tokyo`

Each must have all 6 ExternalId__c values: `deliver-morning`, `deliver-afternoon`, `deliver-evening`, `collect-morning`, `collect-afternoon`, `collect-evening`.

### Coverage postal codes

Each territory's `SN_CoveragePostalCodes__c` controls which shopper addresses the Deliver tab accepts. Collect has no address restriction (shopper travels to boutique).

| Territory | Coverage |
|---|---|
| `ln-boutique-london` | W1K, W1S, W1J, W1G, SW1A, SW1X, EC1A, EC2V |
| `ln-boutique-newyork` | 10001, 10010, 10016–10020, 10022, 10036, 10065 |
| `ln-boutique-paris` | 75001–75008 |
| `ln-boutique-tokyo` | 104-0061, 104-0045, 104-0031, 105-0004 |
| `ln-boutique-geneva` | 1200–1209, 1213, 1218, 1225, 1227, 1228 |
